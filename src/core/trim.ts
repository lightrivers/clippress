import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { TrimSnap } from '../shared/types'
import { parseIsoDateTime, sameInstant, SHANGHAI, UTC } from './dates'
import {
  buildCoverExtractArgs,
  buildEmbedCoverArgs,
  buildTrimCommand,
  clampFrameTimeSec,
  isCoverContainer
} from './ffmpeg-cmd'
import { listKeyframes, snapToKeyframe, type Keyframe } from './keyframes'
import { probeMedia, type MediaProbe, type ProbeStream } from './probe'
import { runCapture, runFfmpegProgress, type ProgressRunOptions } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

/** 默认输出目录：原片同级的 `_裁剪` 子目录。 */
export const TRIM_SUBDIR = '_裁剪'
/** 默认文件名后缀。 */
export const TRIM_SUFFIX = '_裁剪'
/** 「仅设封面并另存」的默认文件名后缀。 */
export const COVER_SUFFIX = '_封面'

const MP4_EXTS = new Set(['.mp4', '.mov', '.m4v'])

/** Windows / 跨平台非法文件名字符（含控制字符）。 */
const ILLEGAL_NAME_RE = /[\\/:*?"<>|\x00-\x1f]/g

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
 * 把用户输入的文件名清理成安全的主干名（不含扩展名）：
 * 1. 去首尾空白；空串直接返回 `''`（调用方回退到默认命名）；
 * 2. 末尾已经带了同名扩展名（`test.mp4` + `.mp4`）时剥掉，避免 `test.mp4.mp4`；
 * 3. 非法字符 `\/:*?"<>|` 与控制字符换成 `_`；
 * 4. 去掉末尾的点与空格（Windows 下以点/空格结尾的文件名会创建失败）。
 * 清理后为空同样返回 `''`，让调用方回退默认名。
 */
export function sanitizeCustomBaseName(raw: string | undefined, extWithDot: string): string {
  let name = String(raw ?? '').trim()
  if (!name) return ''
  const ext = String(extWithDot ?? '').trim().toLowerCase()
  if (ext && name.toLowerCase().endsWith(ext)) {
    name = name.slice(0, name.length - ext.length).trim()
  }
  name = name.replace(ILLEGAL_NAME_RE, '_')
  name = name.replace(/[.\s]+$/, '').trim()
  return name
}

/** 导出帧的时间标签：`00m41s`；超过 1 小时给 `1h02m05s`。非法 / 负数按 0 处理。 */
export function formatFrameTimeTag(sec: number): string {
  const total = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const two = (n: number): string => (n < 10 ? `0${n}` : String(n))
  return hours > 0 ? `${hours}h${two(minutes)}m${two(seconds)}s` : `${two(minutes)}m${two(seconds)}s`
}

/**
 * 默认输出路径：`<原片目录>/_裁剪/<原名>_裁剪<扩展名>`，重名自动 `_2`、`_3`。
 * 传 `outDir` 可改目录（界面后续选择输出位置）；扩展名与原片一致。
 * 传 `customBaseName` 时用 `<customBaseName><扩展名>`（清理后为空则回退默认名）。
 */
export function buildTrimOutputPath(options: {
  src: string
  outDir?: string | null
  reserved?: Set<string>
  customBaseName?: string
}): string {
  const src = path.resolve(options.src)
  const outDir = options.outDir ? path.resolve(options.outDir) : trimOutDirFor(src)
  const ext = path.extname(src)
  const stem = path.basename(src, ext)
  const custom = sanitizeCustomBaseName(options.customBaseName, ext)
  const candidate = path.join(outDir, `${custom || `${stem}${TRIM_SUFFIX}`}${ext}`)
  return uniqueTrimPath(candidate, options.reserved, src)
}

/** 「仅设封面并另存」的输出路径：`<原名>_封面<扩展名>`，同样防重名、绝不覆盖原片。 */
export function buildCoverOutputPath(options: {
  src: string
  outDir?: string | null
  reserved?: Set<string>
  customBaseName?: string
}): string {
  const src = path.resolve(options.src)
  const outDir = options.outDir ? path.resolve(options.outDir) : trimOutDirFor(src)
  const ext = path.extname(src)
  const stem = path.basename(src, ext)
  const custom = sanitizeCustomBaseName(options.customBaseName, ext)
  const candidate = path.join(outDir, `${custom || `${stem}${COVER_SUFFIX}`}${ext}`)
  return uniqueTrimPath(candidate, options.reserved, src)
}

/**
 * 导出帧的输出路径：`<原名|自定义名>_<时间标签>.<jpg|png>`，
 * 同秒重复导出靠 `uniqueTrimPath` 递增 `_2`、`_3` 区分。
 */
export function buildFrameOutputPath(options: {
  src: string
  outDir?: string | null
  reserved?: Set<string>
  customBaseName?: string
  timeSec: number
  format: 'jpg' | 'png'
}): string {
  const src = path.resolve(options.src)
  const outDir = options.outDir ? path.resolve(options.outDir) : trimOutDirFor(src)
  const ext = path.extname(src)
  const stem = path.basename(src, ext)
  const custom = sanitizeCustomBaseName(options.customBaseName, ext)
  const tag = formatFrameTimeTag(options.timeSec)
  const format = options.format === 'png' ? 'png' : 'jpg'
  const candidate = path.join(outDir, `${custom || stem}_${tag}.${format}`)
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

/** 这条视频流是不是封面附图（attached_pic）。 */
export function isAttachedPicStream(stream: ProbeStream): boolean {
  return Boolean((stream.disposition ?? {}).attached_pic)
}

/**
 * 封面成品的结构校验（设封面 / 裁剪带封面时共用）：
 * 主视频流（非 attached_pic）必须恰好 1 条、封面附图恰好 1 条、data 流必须为 0。
 */
export function validateCoverOutput(probe: MediaProbe): { ok: boolean; reason: string } {
  const videos = probe.streams.filter((s) => s.codec_type === 'video')
  const mainVideos = videos.filter((s) => !isAttachedPicStream(s))
  if (mainVideos.length !== 1) {
    return { ok: false, reason: `成品主视频流数量异常：${mainVideos.length}（应为 1）` }
  }
  if (probe.attachedPicCount !== 1) {
    return { ok: false, reason: `成品封面附图数量异常：${probe.attachedPicCount}（应为 1）` }
  }
  if (probe.dataStreamCount) {
    return { ok: false, reason: `成品仍含 ${probe.dataStreamCount} 个 data 流（应已剥离）` }
  }
  return { ok: true, reason: '' }
}

/**
 * 裁剪成品校验（纯 ffprobe + 纯函数判断）：
 * 编码/位深/分辨率/帧率与原片一致、没有 data 流与封面、hvc1、首包 pts ≥ 0、
 * 时长误差在容差内、日期标签仍在。任何一条不满足都会拒绝落地。
 *
 * `expectAttachedPic: true` 是带封面成品（`-c copy` + attached_pic）的放行口径：
 * 主视频流仍必须恰好 1 条、封面附图必须恰好 1 条、data 流仍必须为 0；
 * 不传时保持原来的「绝不能有第二个视频流 / 封面」校验完全不变。
 */
export async function validateTrimOutput(options: {
  outPath: string
  sourceProbe: MediaProbe
  expectedDurationSec: number
  preserveMetadata?: boolean
  expectAttachedPic?: boolean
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
  if (options.expectAttachedPic) {
    const cover = validateCoverOutput(out)
    if (!cover.ok) return fail(cover.reason)
  } else {
    if (out.streams.filter((s) => s.codec_type === 'video').length !== 1) {
      return fail('成品含多个视频流（封面附图应已剥离）')
    }
    if (out.attachedPicCount) {
      return fail(`成品仍含 ${out.attachedPicCount} 个封面附图（应已剥离）`)
    }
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
      // 带封面的成品只能在不写 mdta 的前提下封装（写了 use_metadata_tags 的话 ffmpeg 会把
      // attached_pic 整个丢掉），所以 Apple 的 mdta 日期标签装不回去；只要 creation_time
      // 仍是同一瞬间，拍摄日期就没有丢，按放行处理。
      const utcStillSame = srcUtc != null && sameInstant(srcUtc, outUtc, 2)
      const coverDegraded = options.expectAttachedPic === true && outApple == null && utcStillSame
      if (!coverDegraded) {
        return { ...fail('成品 Apple 拍摄日期未保留'), timing }
      }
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
  /**
   * 只同步系统文件时间（不碰容器、绝不重封装）。带封面的成品落盘后用它补文件时间，
   * 避免二次重封装把 attached_pic 弄丢。`creationMs` 省略时与 `dateMs` 相同。
   */
  syncSystemTime?: (
    outPath: string,
    dateMs: number,
    creationMs?: number
  ) => Promise<{ ok: boolean; error: string }>
}

export interface TrimDateRestoreOutcome {
  attempted: boolean
  ok: boolean
  dateMs: number | null
  error: string
}

function randomTag(): string {
  return Math.random().toString(36).slice(2, 10)
}

/** 在主视频轨上抽一张 JPG 封面（长边 ≤1920）；失败会抛中文错误。 */
export async function extractCoverJpg(options: {
  sourcePath: string
  outJpgPath: string
  timeSec: number
  durationSec?: number
  tools?: ToolPaths
}): Promise<string[]> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const sec = clampFrameTimeSec(options.timeSec, options.durationSec ?? 0)
  const cmd = buildCoverExtractArgs({
    inputPath: options.sourcePath,
    outPath: options.outJpgPath,
    timeSec: sec,
    tools
  })
  const cp = await runCapture(cmd)
  if (cp.code !== 0) {
    throw new Error(`抽封面帧失败：${(cp.stderr || '').trim().slice(-500) || `ffmpeg ${cp.code}`}`)
  }
  if (!fs.existsSync(options.outJpgPath) || fs.statSync(options.outJpgPath).size === 0) {
    throw new Error('抽封面帧没有生成有效图片')
  }
  return cmd
}

export interface EmbedCoverOptions {
  /** 载体视频（流拷贝，不重编码） */
  videoPath: string
  /** 最终带封面的文件路径；内部先写临时文件再原子改名 */
  outPath: string
  /** 已有的封面 JPG；给了就不再自己抽（调用方负责清理） */
  coverJpgPath?: string
  /** 从哪个视频的哪一秒抽封面（默认载体视频 + coverTimeSec） */
  sourceForCover?: string
  coverTimeSec?: number
  durationSec?: number
  /** 主视频轨是否 HEVC：true 时写 `-tag:v:0 hvc1` */
  isHevc?: boolean
  /** 原片拍摄时间（epoch ms）：给就显式补写 creation_time / Apple 日期标准标签 */
  dateMs?: number | null
  tools?: ToolPaths
}

/**
 * 无损写入封面（attached_pic）的两步法：
 * 1. 需要时先从 sourceForCover 抽一张封面 JPG 到临时文件；
 * 2. `-c copy` 把封面作为第二条视频流封装进载体视频，先写 `.cover.tmp<ext>`，成功后原子改名。
 *
 * 不管成功失败，`finally` 都会清理自己造的临时封面 JPG 与未完成的临时视频。
 */
export async function embedCoverToVideo(options: EmbedCoverOptions): Promise<string[]> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const videoPath = path.resolve(options.videoPath)
  const outPath = path.resolve(options.outPath)
  const ext = path.extname(outPath)
  if (!isCoverContainer(outPath)) {
    throw new Error('当前容器格式暂不支持内嵌封面，仅支持 MP4 / MOV / M4V')
  }
  const outDir = path.dirname(outPath)
  await fsp.mkdir(outDir, { recursive: true })
  const tempVideo = path.join(outDir, `.clippress-cover-${randomTag()}.tmp${ext}`)
  let ownCover: string | null = null
  try {
    let coverJpg = options.coverJpgPath ? path.resolve(options.coverJpgPath) : ''
    if (!coverJpg) {
      if (options.coverTimeSec == null || !Number.isFinite(options.coverTimeSec)) {
        throw new Error('没有可用的封面帧时间点')
      }
      ownCover = path.join(outDir, `.clippress-cover-${randomTag()}.tmp.jpg`)
      await extractCoverJpg({
        sourcePath: options.sourceForCover ?? videoPath,
        outJpgPath: ownCover,
        timeSec: options.coverTimeSec,
        durationSec: options.durationSec,
        tools
      })
      coverJpg = ownCover
    }
    const cmd = buildEmbedCoverArgs({
      videoPath,
      coverJpgPath: coverJpg,
      outPath: tempVideo,
      isHevc: options.isHevc === true,
      dateMs: options.dateMs ?? null,
      tools
    })
    const cp = await runCapture(cmd, 600_000)
    if (cp.code !== 0) {
      throw new Error(`写入封面失败：${(cp.stderr || '').trim().slice(-500) || `ffmpeg ${cp.code}`}`)
    }
    if (!fs.existsSync(tempVideo) || fs.statSync(tempVideo).size === 0) {
      throw new Error('写入封面没有生成有效文件')
    }
    await fsp.rename(tempVideo, outPath)
    return cmd
  } finally {
    removeQuiet(tempVideo)
    removeQuiet(ownCover)
  }
}

/**
 * 把带旧封面 / 数据流的视频先做一次「只留主画面 + 音轨」的无损副本，
 * 保证后续 `-map 0:v:0` 拿到的一定是主画面（不会把旧封面当主轨再打上 attached_pic）。
 */
export async function copyEssenceForCover(
  sourcePath: string,
  outPath: string,
  probe: MediaProbe,
  tools: ToolPaths
): Promise<void> {
  // `probe.video.index` 是 ffprobe 的**绝对流索引**（视频/音频混排），所以用 `0:<index>`，
  // 不能用 `0:v:<index>`（那数的是第几条视频流，中间夹音轨时会映射错）。
  const mainIndex = probe.video?.index ?? 0
  const ext = path.extname(outPath).toLowerCase()
  const cmd = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-i',
    sourcePath,
    '-map',
    `0:${mainIndex}`,
    '-map',
    '0:a?',
    '-c',
    'copy',
    '-map_metadata',
    '0'
  ]
  if (probe.isHevc) cmd.push('-tag:v:0', 'hvc1')
  if (MP4_EXTS.has(ext)) cmd.push('-write_tmcd', '0', '-movflags', '+faststart+use_metadata_tags')
  cmd.push(outPath)
  const cp = await runCapture(cmd, 600_000)
  if (cp.code !== 0) {
    throw new Error(`封面预处理失败：${(cp.stderr || '').trim().slice(-500) || `ffmpeg ${cp.code}`}`)
  }
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    throw new Error('封面预处理没有生成有效文件')
  }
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
  /** 自定义输出文件名（不含扩展名）；留空用 `<原名>_裁剪` */
  customBaseName?: string
  /**
   * 封面帧时间点（相对**原片**时间轴，秒）。有有效值时：
   * 裁剪完成后从原片这一帧抽一张 JPG，无损封装成成品的 attached_pic 封面。
   */
  coverTimeSec?: number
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

/** 原片的拍摄时间：Apple 日期优先（本地 +08:00），其次 creation_time（UTC）；都没有返回 null。 */
export function probeShootDateMs(probe: MediaProbe): number | null {
  return (
    parseIsoDateTime(probe.formatTags['com.apple.quicktime.creationdate'], SHANGHAI) ??
    parseIsoDateTime(probe.formatTags.creation_time, UTC)
  )
}

/** 日期恢复（模式 A）的可选步骤：失败只记录原因，绝不影响已经校验通过的成品。 */
async function applyTrimDateRestore(
  options: TrimFileOptions,
  target: string
): Promise<TrimDateRestoreOutcome> {
  const outcome: TrimDateRestoreOutcome = { attempted: true, ok: false, dateMs: null, error: '' }
  const restore = options.dateRestore
  if (!restore) return { ...outcome, attempted: false }
  try {
    const dateMs = await restore.resolve(target)
    if (dateMs == null) {
      outcome.error = '成品没有可恢复的拍摄日期'
      return outcome
    }
    outcome.dateMs = dateMs
    const applied = await restore.apply(target, dateMs)
    outcome.ok = applied.ok
    outcome.error = applied.error
  } catch (err) {
    outcome.error = (err as Error).message
  }
  return outcome
}

/**
 * 关键帧对齐的无损裁剪：探测关键帧 → 吸附入点 → `-c copy` 输出到临时文件 → 校验 → 原子改名。
 * 任何一步失败/停止都会删掉临时文件；原片只读，绝不覆盖。
 */export async function trimFile(options: TrimFileOptions): Promise<TrimResult> {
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
      : buildTrimOutputPath({
          src,
          outDir: options.outDir,
          reserved: options.reserved,
          customBaseName: options.customBaseName
        })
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

    let check = await validateTrimOutput({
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

    let dateRestore: TrimDateRestoreOutcome = {
      attempted: false,
      ok: false,
      dateMs: null,
      error: ''
    }
    const wantsCover =
      typeof options.coverTimeSec === 'number' && Number.isFinite(options.coverTimeSec)

    if (wantsCover) {
      const coverTmp = path.join(outDir, `.${path.basename(outPath, ext)}.cover.tmp${ext}`)
      removeQuiet(coverTmp)
      try {
        // 顺序很重要：日期恢复在极端情况下会用 `-c copy` 重封装补写容器日期，
        // 而重封装只映射主画面 + 音轨，会丢掉 attached_pic。所以先在**裁剪件**上
        // 把日期恢复做完，再把封面封装进去（封装用 -map_metadata 0 保住日期标签）。
        if (options.restoreDate && options.dateRestore) {
          dateRestore = await applyTrimDateRestore(options, temp)
        }
        await embedCoverToVideo({
          videoPath: temp,
          outPath: coverTmp,
          sourceForCover: src,
          coverTimeSec: options.coverTimeSec as number,
          durationSec: sourceProbe.duration,
          isHevc: sourceProbe.isHevc,
          dateMs: probeShootDateMs(sourceProbe),
          tools
        })
        const coverCheck = await validateTrimOutput({
          outPath: coverTmp,
          sourceProbe,
          expectedDurationSec: range.durationSec,
          preserveMetadata: options.preserveMetadata !== false,
          expectAttachedPic: true,
          tools
        })
        if (!coverCheck.ok) {
          return fail(`封面校验未通过：${coverCheck.reason}`, { ...base, outPath, command })
        }
        await fsp.rename(coverTmp, outPath)
        check = coverCheck
        // 封面封装是「另写一个新文件」，系统时间又变回现在：再同步一次文件时间。
        // 只调 syncSystemTime（不碰容器、绝不重封装），刚写好的 attached_pic 不会丢。
        if (dateRestore.dateMs != null && options.dateRestore?.syncSystemTime) {
          try {
            const synced = await options.dateRestore.syncSystemTime(outPath, dateRestore.dateMs)
            dateRestore.ok = synced.ok
            dateRestore.error = synced.error
          } catch (err) {
            dateRestore.ok = false
            dateRestore.error = (err as Error).message
          }
        }
      } finally {
        removeQuiet(coverTmp)
        removeQuiet(temp)
        temp = null
      }
    } else {
      await fsp.rename(temp, outPath)
      temp = null

      if (options.restoreDate && options.dateRestore) {
        dateRestore = await applyTrimDateRestore(options, outPath)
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
