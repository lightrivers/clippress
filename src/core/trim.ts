import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { TrimSnap } from '../shared/types'
import { parseIsoDateTime, sameInstant, SHANGHAI, UTC } from './dates'
import { buildTrimCommand } from './ffmpeg-cmd'
import { listKeyframes, snapToKeyframe, type Keyframe } from './keyframes'
import { probeMedia, type MediaProbe } from './probe'
import { runCapture, runFfmpegProgress, type ProgressRunOptions } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

/** 默认输出目录：原片同级的 `_裁剪` 子目录。 */
export const TRIM_SUBDIR = '_裁剪'
/** 默认文件名后缀。 */
export const TRIM_SUFFIX = '_裁剪'

const MP4_EXTS = new Set(['.mp4', '.mov', '.m4v'])

function normalizePathKey(filePath: string): string {
  return path.normalize(filePath).toLowerCase()
}

function removeQuiet(filePath: string | null | undefined): void {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
  } catch {
    /* ignore */
  }
}

/** 原片同级的 `_裁剪` 目录绝对路径。 */
export function trimOutDirFor(src: string): string {
  return path.join(path.dirname(path.resolve(src)), TRIM_SUBDIR)
}

/**
 * 主视频轨的 ffprobe 流索引：通常就是 `v:0`（返回 undefined，按 `v:0` 探测）；
 * 只有封面 attached_pic 排在主轨之前时才需要显式索引，避免把封面当主轨。
 */
export function mainVideoStreamIndex(probe: MediaProbe): number | undefined {
  const firstVideo = probe.streams.find((s) => s.codec_type === 'video')
  const mainIndex = probe.video?.index
  if (mainIndex == null || firstVideo?.index == null) return undefined
  return mainIndex !== firstVideo.index ? mainIndex : undefined
}

/**
 * 输出重名去重：`<原名>_裁剪.mp4` → `<原名>_裁剪_2.mp4` → `_3`……
 * `forbidden` 用来兜底「绝不覆盖原片」：即便候选路径正好等于源文件，也继续往后编号。
 */
export function uniqueTrimPath(
  candidate: string,
  reserved?: Set<string>,
  forbidden?: string
): string {
  const bag = reserved ?? new Set<string>()
  const ext = path.extname(candidate)
  const base = candidate.slice(0, candidate.length - ext.length)
  const forbiddenKey = forbidden ? normalizePathKey(forbidden) : ''
  let current = candidate
  let index = 2
  while (
    fs.existsSync(current) ||
    bag.has(normalizePathKey(current)) ||
    (forbiddenKey !== '' && normalizePathKey(current) === forbiddenKey)
  ) {
    current = `${base}_${index}${ext}`
    index += 1
    if (index > 9999) throw new Error('同名裁剪输出过多，请清理 _裁剪 目录后重试')
  }
  bag.add(normalizePathKey(current))
  return current
}

/**
 * 默认输出路径：`<原片目录>/_裁剪/<原名>_裁剪<扩展名>`，重名自动 `_2`、`_3`。
 * 传 `outDir` 可改目录（界面后续选择输出位置）；扩展名与原片一致。
 */
export function buildTrimOutputPath(options: {
  src: string
  outDir?: string | null
  reserved?: Set<string>
}): string {
  const src = path.resolve(options.src)
  const outDir = options.outDir ? path.resolve(options.outDir) : trimOutDirFor(src)
  const ext = path.extname(src)
  const stem = path.basename(src, ext)
  const candidate = path.join(outDir, `${stem}${TRIM_SUFFIX}${ext}`)
  return uniqueTrimPath(candidate, options.reserved, src)
}

export interface TrimRangeInput {
  startSec: number
  endSec: number
  snap: TrimSnap
  keyframes: Keyframe[]
  /** 源时长；未知传 0（不做尾部裁剪） */
  durationSec: number
}

export interface TrimRange {
  requestedStartSec: number
  /** 吸附后的入点 */
  startSec: number
  endSec: number
  /** `-t` 用的输出时长 = endSec - startSec */
  durationSec: number
  /** 入点是否被吸附（含被夹到 0） */
  snapped: boolean
  /** 吸附到的关键帧原始时间；起点为文件头时可能是负值 */
  keyframeSec: number | null
}

/**
 * 把用户的入点/出点换算成可执行的裁剪区间：
 * - 入点按 snap 吸附到关键帧（`prev` 向前、`next` 向后），负的关键帧视为文件头 0；
 * - 出点不吸附（流拷贝天然切到出点前的最后一个包），超出源时长时夹到时长；
 * - 时长按「出点 − 吸附后的入点」算，保证成品末尾落在用户选的出点上。
 */
export function resolveTrimRange(input: TrimRangeInput): TrimRange {
  const { keyframes, snap } = input
  if (!Number.isFinite(input.startSec) || !Number.isFinite(input.endSec)) {
    throw new Error('入点/出点必须是数字')
  }
  if (input.startSec < 0) throw new Error('入点不能小于 0')
  let endSec = input.endSec
  if (input.durationSec > 0 && endSec > input.durationSec) endSec = input.durationSec
  if (!(endSec > 0)) throw new Error('出点必须大于 0')
  if (!(endSec > input.startSec)) throw new Error('出点必须大于入点')

  let startSec = input.startSec
  let keyframeSec: number | null = null
  if (snap === 'next') {
    const kf = snapToKeyframe(keyframes, input.startSec, 'next')
    if (!kf) {
      throw new Error('入点之后没有可用的关键帧（可能已在最后一个 GOP 内），请改用「向前吸附」')
    }
    startSec = kf.timeSec
    keyframeSec = kf.timeSec
    if (startSec >= endSec) {
      throw new Error('吸附后的入点已超过出点，请把出点调后或改用「向前吸附」')
    }
  } else {
    const kf = snapToKeyframe(keyframes, input.startSec, 'prev')
    // 首个关键帧可能在 0 之前（部分相机从负时间戳起录），文件头 0 本身就是合法起点
    startSec = kf ? Math.max(0, kf.timeSec) : 0
    keyframeSec = kf ? kf.timeSec : null
  }
  startSec = Number(startSec.toFixed(6))
  endSec = Number(endSec.toFixed(6))
  const durationSec = Number((endSec - startSec).toFixed(6))
  if (!(durationSec > 0)) throw new Error('吸附后的区间为空，请调整入点/出点')
  return {
    requestedStartSec: input.startSec,
    startSec,
    endSec,
    durationSec,
    snapped: Math.abs(startSec - input.startSec) > 1e-6,
    keyframeSec
  }
}

/** 成品时间轴：容器起点与首个视频包的 pts。用来验收「首包 pts ≥ 0」。 */
export interface OutputTiming {
  containerStartSec: number | null
  firstVideoPtsSec: number | null
}

export async function probeOutputTiming(
  filePath: string,
  tools: ToolPaths = DEFAULT_TOOLS
): Promise<OutputTiming> {
  const cp = await runCapture([
    tools.ffprobe,
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'packet=pts_time:format=start_time',
    '-read_intervals',
    '%+#1',
    '-of',
    'json',
    filePath
  ])
  if (cp.code !== 0) {
    throw new Error(`成品时间轴探测失败：${(cp.stderr || '').trim().slice(-400)}`)
  }
  let data: {
    packets?: Array<{ pts_time?: string }>
    format?: { start_time?: string }
  }
  try {
    data = JSON.parse(cp.stdout || '{}')
  } catch {
    throw new Error('ffprobe 返回了无法解析的 JSON')
  }
  const num = (value: unknown): number | null => {
    if (value == null || value === 'N/A') return null
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return {
    containerStartSec: num(data.format?.start_time),
    firstVideoPtsSec: num(data.packets?.[0]?.pts_time)
  }
}

/**
 * 成品时长允许的误差。
 *
 * 为什么不是「±2 帧」：`-avoid_negative_ts make_zero` 会把最小 DTS 平移到 0，源带 B 帧时
 * 视频首包的 PTS 会因此后移一个重排延迟（实测 59.94fps/x265 源约 0.11s），`-t` 按 DTS 裁，
 * 末尾也就多出同样的量级。容差按「0.15s + 8 帧重排」给，上限 0.6s：
 * 真出问题时（切错 GOP 会差几秒）依然能拦住，同时又不会误杀正常的流拷贝结果。
 */
export function durationToleranceSec(fps: number): number {
  const reorder = fps > 0 ? 8 / fps : 0.1
  return Math.min(0.6, Math.max(0.15, 0.15 + reorder))
}

export interface TrimOutputCheck {
  ok: boolean
  reason: string
  probe: MediaProbe | null
  timing: OutputTiming | null
}

/**
 * 裁剪成品校验（纯 ffprobe + 纯函数判断）：
 * 编码/位深/分辨率/帧率与原片一致、没有 data 流与封面、hvc1、首包 pts ≥ 0、
 * 时长误差在容差内、日期标签仍在。任何一条不满足都会拒绝落地。
 */
export async function validateTrimOutput(options: {
  outPath: string
  sourceProbe: MediaProbe
  expectedDurationSec: number
  preserveMetadata?: boolean
  tools?: ToolPaths
}): Promise<TrimOutputCheck> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const src = options.sourceProbe
  let out: MediaProbe
  try {
    out = await probeMedia(options.outPath, tools)
  } catch (err) {
    return {
      ok: false,
      reason: `成品探测失败：${(err as Error).message}`,
      probe: null,
      timing: null
    }
  }
  const fail = (reason: string): TrimOutputCheck => ({ ok: false, reason, probe: out, timing: null })
  if (!out.video) return fail('成品没有视频流')
  if (out.streams.filter((s) => s.codec_type === 'video').length !== 1) {
    return fail('成品含多个视频流（封面附图应已剥离）')
  }
  if (out.dataStreamCount) return fail(`成品仍含 ${out.dataStreamCount} 个 data 流（应已剥离）`)
  if (out.videoCodec !== src.videoCodec) {
    return fail(`成品编码与源片不一致：${out.videoCodec} ≠ ${src.videoCodec}`)
  }
  if (out.pixFmt !== src.pixFmt) {
    return fail(`成品位深/像素格式与源片不一致：${out.pixFmt} ≠ ${src.pixFmt}`)
  }
  if (out.width !== src.width || out.height !== src.height) {
    return fail(`成品分辨率与源片不一致：${out.width}×${out.height}`)
  }
  if (src.fpsValue > 0 && Math.abs(out.fpsValue - src.fpsValue) > 0.01) {
    return fail(`成品帧率与源片不一致：${out.fpsValue} ≠ ${src.fpsValue}`)
  }
  if (out.audios.length !== src.audios.length) {
    return fail(`成品音轨数不符：${out.audios.length} ≠ ${src.audios.length}`)
  }
  const ext = path.extname(options.outPath).toLowerCase()
  if (out.isHevc && MP4_EXTS.has(ext) && out.codecTag.toLowerCase() !== 'hvc1') {
    return fail(`HEVC 成品缺少 hvc1 标签：${out.codecTag || '无'}`)
  }
  let timing: OutputTiming
  try {
    timing = await probeOutputTiming(options.outPath, tools)
  } catch (err) {
    return {
      ok: false,
      reason: (err as Error).message,
      probe: out,
      timing: null
    }
  }
  const negative = (value: number | null): boolean => value != null && value < -0.001
  if (negative(timing.containerStartSec) || negative(timing.firstVideoPtsSec)) {
    return {
      ok: false,
      reason: `成品首包 pts 为负（容器 ${timing.containerStartSec}，视频 ${timing.firstVideoPtsSec}）`,
      probe: out,
      timing
    }
  }
  if (timing.firstVideoPtsSec != null && timing.firstVideoPtsSec > 1) {
    return {
      ok: false,
      reason: `成品首包 pts 偏移过大：${timing.firstVideoPtsSec.toFixed(3)}s`,
      probe: out,
      timing
    }
  }
  if (!(out.duration > 0)) return { ...fail('成品时长无效'), timing }
  const tolerance = durationToleranceSec(src.fpsValue)
  if (Math.abs(out.duration - options.expectedDurationSec) > tolerance) {
    return {
      ok: false,
      reason: `成品时长 ${out.duration.toFixed(3)}s 与预期 ${options.expectedDurationSec.toFixed(
        3
      )}s 相差超过 ${tolerance.toFixed(2)}s`,
      probe: out,
      timing
    }
  }
  if (options.preserveMetadata !== false) {
    const srcUtc = parseIsoDateTime(src.formatTags.creation_time, UTC)
    const outUtc = parseIsoDateTime(out.formatTags.creation_time, UTC)
    if (srcUtc != null && !sameInstant(srcUtc, outUtc, 2)) {
      return { ...fail('成品 creation_time 未保留'), timing }
    }
    const srcApple = parseIsoDateTime(src.formatTags['com.apple.quicktime.creationdate'], SHANGHAI)
    const outApple = parseIsoDateTime(out.formatTags['com.apple.quicktime.creationdate'], SHANGHAI)
    if (srcApple != null && !sameInstant(srcApple, outApple, 2)) {
      return { ...fail('成品 Apple 拍摄日期未保留'), timing }
    }
  }
  return { ok: true, reason: '', probe: out, timing }
}

/**
 * 裁剪后的拍摄日期恢复挂接点（模式 A）。
 * 一期只约定接口与主进程调用点，界面后续接入；默认关闭（`restoreDate` 默认 false）。
 * 实现见 `modeADateRestore()`：读成品日期 → 需要时无损重封装补写三层日期 → 同步系统时间。
 */
export interface TrimDateRestore {
  /** 读成品的内部/文件名日期，返回应写入的目标时间（epoch ms）；null 表示不需要/无法恢复 */
  resolve: (outPath: string) => Promise<number | null>
  /** 把目标时间写回成品容器（必要时无损重封装）并同步文件时间 */
  apply: (outPath: string, dateMs: number) => Promise<{ ok: boolean; error: string }>
}

export interface TrimDateRestoreOutcome {
  attempted: boolean
  ok: boolean
  dateMs: number | null
  error: string
}

export interface TrimResult {
  ok: boolean
  src: string
  outPath: string
  error: string
  requestedStartSec: number
  startSec: number
  endSec: number
  durationSec: number
  snapped: boolean
  keyframeSec: number | null
  keyframeCount: number
  beforeSize: number
  afterSize: number
  outputDurationSec: number
  firstPtsSec: number | null
  elapsed: number
  dateRestore: TrimDateRestoreOutcome
  command: string[]
}

export interface TrimFileOptions {
  src: string
  startSec: number
  endSec: number
  snap: TrimSnap
  /** 自定义输出目录；省略时用原片同级的 `_裁剪` */
  outDir?: string | null
  /** 已经算好的输出路径（主进程为界面提前定名用）；省略时内部按命名规则生成 */
  dst?: string
  /** 默认 true：保留容器/流元数据（creation_time、Apple 拍摄日期等） */
  preserveMetadata?: boolean
  /** 复用界面已经探测过的关键帧，省一次整片扫描 */
  keyframes?: Keyframe[]
  tools?: ToolPaths
  signal?: AbortSignal
  onProgress?: (percent: number) => void
  onProc?: ProgressRunOptions['onProc']
  reserved?: Set<string>
  /** 日期恢复钩子（模式 A）；只有 restoreDate === true 时才会真正调用 */
  dateRestore?: TrimDateRestore | null
  restoreDate?: boolean
}

function emptyRangeResult(options: TrimFileOptions): Pick<
  TrimResult,
  'requestedStartSec' | 'startSec' | 'endSec' | 'durationSec' | 'snapped' | 'keyframeSec' | 'keyframeCount'
> {
  return {
    requestedStartSec: options.startSec,
    startSec: options.startSec,
    endSec: options.endSec,
    durationSec: Math.max(0, options.endSec - options.startSec),
    snapped: false,
    keyframeSec: null,
    keyframeCount: 0
  }
}

/**
 * 关键帧对齐的无损裁剪：探测关键帧 → 吸附入点 → `-c copy` 输出到临时文件 → 校验 → 原子改名。
 * 任何一步失败/停止都会删掉临时文件；原片只读，绝不覆盖。
 */
export async function trimFile(options: TrimFileOptions): Promise<TrimResult> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const src = path.resolve(options.src)
  const started = performance.now()
  const rangeDefaults = emptyRangeResult(options)
  const fail = (
    error: string,
    patch: Partial<TrimResult> = {}
  ): TrimResult => ({
    ok: false,
    src,
    outPath: '',
    error,
    ...rangeDefaults,
    beforeSize: 0,
    afterSize: 0,
    outputDurationSec: 0,
    firstPtsSec: null,
    elapsed: (performance.now() - started) / 1000,
    dateRestore: { attempted: false, ok: false, dateMs: null, error: '' },
    command: [],
    ...patch
  })

  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return fail(`文件不存在：${src}`)

  let beforeSize = 0
  let temp: string | null = null
  let command: string[] = []
  try {
    beforeSize = fs.statSync(src).size
    const sourceProbe = await probeMedia(src, tools)
    if (!sourceProbe.video) return fail('源文件没有视频流', { beforeSize })

    // 主视频轨可能不是第一个视频流（封面 attached_pic 排在前），这时按流索引只探主轨
    const streamIndex = mainVideoStreamIndex(sourceProbe)
    const keyframes = options.keyframes ?? (await listKeyframes(src, tools, { streamIndex }))
    if (!keyframes.length) return fail('没有探测到关键帧，无法做关键帧对齐的无损裁剪', { beforeSize })

    let range
    try {
      range = resolveTrimRange({
        startSec: options.startSec,
        endSec: options.endSec,
        snap: options.snap,
        keyframes,
        durationSec: sourceProbe.duration
      })
    } catch (err) {
      return fail((err as Error).message, { beforeSize, keyframeCount: keyframes.length })
    }
    const base = {
      beforeSize,
      keyframeCount: keyframes.length,
      requestedStartSec: range.requestedStartSec,
      startSec: range.startSec,
      endSec: range.endSec,
      durationSec: range.durationSec,
      snapped: range.snapped,
      keyframeSec: range.keyframeSec
    }

    const outPath = options.dst
      ? path.resolve(options.dst)
      : buildTrimOutputPath({ src, outDir: options.outDir, reserved: options.reserved })
    if (normalizePathKey(outPath) === normalizePathKey(src)) {
      return fail('输出路径与原片相同，已拒绝覆盖源文件', base)
    }
    if (fs.existsSync(outPath)) {
      return fail(`目标文件已存在，已拒绝覆盖：${outPath}`, { ...base, outPath })
    }
    const outDir = path.dirname(outPath)
    await fsp.mkdir(outDir, { recursive: true })

    const ext = path.extname(outPath)
    temp = path.join(outDir, `.${path.basename(outPath, ext)}.trim.tmp${ext}`)
    removeQuiet(temp)

    command = buildTrimCommand({
      src,
      tempOut: temp,
      probe: sourceProbe,
      startSec: range.startSec,
      endSec: range.endSec,
      preserveMetadata: options.preserveMetadata !== false,
      tools
    })

    const run = await runFfmpegProgress(command, {
      // 进度按成品时长算（-t 的值），不能用源片总时长
      duration: range.durationSec,
      onProgress: options.onProgress,
      signal: options.signal,
      onProc: options.onProc
    })
    if (run.stopped) {
      removeQuiet(temp)
      return fail('已停止', { ...base, outPath, command })
    }
    if (run.code !== 0) {
      removeQuiet(temp)
      return fail(`ffmpeg 失败（${run.code}）：${run.stderr.trim().slice(-800)}`, {
        ...base,
        outPath,
        command
      })
    }
    if (!fs.existsSync(temp) || fs.statSync(temp).size === 0) {
      removeQuiet(temp)
      return fail('ffmpeg 未生成有效文件', { ...base, outPath, command })
    }

    const check = await validateTrimOutput({
      outPath: temp,
      sourceProbe,
      expectedDurationSec: range.durationSec,
      preserveMetadata: options.preserveMetadata !== false,
      tools
    })
    if (!check.ok) {
      removeQuiet(temp)
      return fail(`安全校验未通过：${check.reason}`, { ...base, outPath, command })
    }

    await fsp.rename(temp, outPath)
    temp = null

    let dateRestore: TrimDateRestoreOutcome = {
      attempted: false,
      ok: false,
      dateMs: null,
      error: ''
    }
    if (options.restoreDate && options.dateRestore) {
      dateRestore = { attempted: true, ok: false, dateMs: null, error: '' }
      try {
        const dateMs = await options.dateRestore.resolve(outPath)
        if (dateMs == null) {
          dateRestore.error = '成品没有可恢复的拍摄日期'
        } else {
          dateRestore.dateMs = dateMs
          const applied = await options.dateRestore.apply(outPath, dateMs)
          dateRestore.ok = applied.ok
          dateRestore.error = applied.error
        }
      } catch (err) {
        // 日期恢复是可选步骤，失败不影响裁剪成品
        dateRestore.error = (err as Error).message
      }
    }

    const afterSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0
    const outputProbe = check.probe
    return {
      ok: true,
      src,
      outPath,
      error: '',
      ...base,
      afterSize,
      outputDurationSec: outputProbe?.duration ?? 0,
      firstPtsSec: check.timing?.firstVideoPtsSec ?? null,
      elapsed: (performance.now() - started) / 1000,
      dateRestore,
      command
    }
  } catch (err) {
    removeQuiet(temp)
    return fail((err as Error).message, { beforeSize, command })
  }
}
