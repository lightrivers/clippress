import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { CompressParams } from '../shared/types'
import {
  gpuCodecOfEncoder,
  gpuEncoderName,
  type GpuCodec
} from '../shared/gpu-profiles'
import {
  formatAppleTag,
  formatSize,
  formatUtcTag,
  parseIsoDateTime,
  SHANGHAI,
  sameInstant,
  UTC
} from './dates'
import { buildCompressCommand, buildRemuxCommand } from './ffmpeg-cmd'
import { probeMedia, type MediaProbe } from './probe'
import { normalizeParams } from './presets'
import { runFfmpegProgress } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export interface FileTimeSyncResult {
  ok: boolean
  creationOk: boolean
  modifyOk: boolean
  error: string
  ctime: number | null
  mtime: number | null
}

export interface FileTimesAdapter {
  syncFileTimes(filePath: string, dateMs: number): Promise<FileTimeSyncResult>
}

export const NULL_FILE_TIMES: FileTimesAdapter = {
  async syncFileTimes() {
    return { ok: true, creationOk: true, modifyOk: true, error: '', ctime: null, mtime: null }
  }
}

export interface CompressResult {
  ok: boolean
  src: string
  dst: string
  error: string
  beforeSize: number
  afterSize: number
  remuxed: boolean
  timeSync: FileTimeSyncResult | Record<string, never>
  command: string[]
}

export interface RemuxResult {
  ok: boolean
  path: string
  error: string
  beforeSize: number
  afterSize: number
  tempPath: string
  timeSync: FileTimeSyncResult | Record<string, never>
}

export interface FileProcessOptions {
  signal?: AbortSignal
  onProgress?: (percent: number) => void
  onProc?: Parameters<typeof runFfmpegProgress>[1]['onProc']
  tools?: ToolPaths
  fileTimes?: FileTimesAdapter
  /** 显卡解码，默认开；传 false 强制 CPU 解码 */
  hwDecode?: boolean
}

function removeQuiet(filePath: string | null | undefined): void {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
  } catch {
    /* ignore */
  }
}

function creationTagMatches(probe: MediaProbe, dateMs: number, tolerance = 3): boolean {
  const parsed = parseIsoDateTime(probe.formatTags.creation_time, UTC)
  return sameInstant(parsed, dateMs, tolerance)
}

function appleTagMatches(probe: MediaProbe, dateMs: number, tolerance = 3): boolean {
  const parsed = parseIsoDateTime(probe.formatTags['com.apple.quicktime.creationdate'], SHANGHAI)
  return sameInstant(parsed, dateMs, tolerance)
}

/**
 * 成品校验的纯函数部分（不碰 ffmpeg/文件系统）：编码、位深、hvc1、流数量、三层日期。
 * 抽出来便于单元测试，也便于 gpu_* 与 CPU 编码共用同一套判断。
 */
export function validateOutputProbe(options: {
  out: MediaProbe
  params: CompressParams
  sourceProbe: MediaProbe
  dateMs: number | null
}): { ok: boolean; reason: string } {
  const { out } = options
  const p = options.params
  if (!out.video) return { ok: false, reason: '成品没有视频流' }
  if (out.dataStreamCount) {
    return { ok: false, reason: `成品仍含 ${out.dataStreamCount} 个 data 流（应已剥离）` }
  }
  const videos = out.streams.filter((s) => s.codec_type === 'video')
  if (videos.length !== 1) {
    return { ok: false, reason: `成品含 ${videos.length} 个视频流（应为 1 个）` }
  }
  if (out.audios.length > 1) {
    return { ok: false, reason: `成品含 ${out.audios.length} 个音频流（应为至多 1 个）` }
  }
  if (p.encoder === 'copy') {
    // 无损直通只跳过「编码器/位深」判定（编码本就不变），
    // hvc1 与拍摄日期仍必须按普通档位严格校验（见下方公共校验）。
    if (out.videoCodec !== options.sourceProbe.videoCodec) {
      return { ok: false, reason: '无损直通成品的视频编码与源片不一致' }
    }
  } else {
    const expectedCodec =
      gpuCodecOfEncoder(p.encoder) ??
      (p.encoder === 'libx265' ? 'hevc' : p.encoder === 'libx264' ? 'h264' : '')
    if (expectedCodec && out.videoCodec !== expectedCodec) {
      return { ok: false, reason: `成品编码不是 ${expectedCodec}：${out.videoCodec}` }
    }
    // HEVC（CPU / 显卡）都要与参数里的位深一致；H.264 一律要求 8bit yuv420p。
    if (p.encoder === 'libx265' || p.encoder === 'gpu_hevc') {
      const wanted = p.bit_depth === '10bit' ? 10 : 8
      if (out.bitDepth !== wanted) {
        return { ok: false, reason: `成品位深不符：${out.pixFmt}` }
      }
    }
    if (p.encoder === 'libx264' || p.encoder === 'gpu_h264') {
      if (out.pixFmt !== 'yuv420p') {
        return { ok: false, reason: `成品不是 8bit yuv420p：${out.pixFmt}` }
      }
    }
  }
  if (out.isHevc && out.codecTag.toLowerCase() !== 'hvc1') {
    return { ok: false, reason: `HEVC 成品缺少 hvc1 tag：${out.codecTag}` }
  }
  if (options.dateMs != null) {
    if (!creationTagMatches(out, options.dateMs)) {
      return { ok: false, reason: '成品 creation_time 未正确写入' }
    }
    if (!appleTagMatches(out, options.dateMs)) {
      return { ok: false, reason: '成品 Apple 拍摄日期未正确写入' }
    }
  }
  return { ok: true, reason: '' }
}

/** 显卡编码失败时的专用中文错误；不含任何「自动改用 CPU 重压」的行为。 */
export function gpuFailureText(
  params: CompressParams,
  tools: ToolPaths | undefined,
  code: number,
  stderr: string
): string {
  const codec = gpuCodecOfEncoder(params.encoder)
  const detail = stderr.trim().slice(-800)
  if (!codec) return `ffmpeg 失败（${code}）：${detail}`
  const name = tools?.gpuVendor
    ? gpuEncoderName(tools.gpuVendor, codec)
    : codec === 'hevc'
      ? 'hevc_amf / hevc_nvenc'
      : 'h264_amf / h264_nvenc'
  const reason = detail || `退出码 ${code}`
  return `显卡编码失败（${name}）：${reason}，可在「高级参数」里改用 CPU 编码`
}

function gpuValidationHint(encoder: CompressParams['encoder']): string {
  return gpuCodecOfEncoder(encoder)
    ? '（显卡编码不会自动改用 CPU，可重试或在「高级参数」里改用 CPU 编码）'
    : ''
}

export async function validateCompressed(options: {
  tempPath: string
  params: CompressParams
  sourceProbe: MediaProbe
  dateMs: number | null
  tools?: ToolPaths
}): Promise<{ ok: boolean; reason: string; probe: MediaProbe | null }> {
  const p = normalizeParams(options.params)
  let out: MediaProbe
  try {
    out = await probeMedia(options.tempPath, options.tools ?? DEFAULT_TOOLS)
  } catch (err) {
    return { ok: false, reason: `成品探测失败：${(err as Error).message}`, probe: null }
  }
  const check = validateOutputProbe({
    out,
    params: p,
    sourceProbe: options.sourceProbe,
    dateMs: p.preserve_metadata ? options.dateMs : null
  })
  return { ok: check.ok, reason: check.reason, probe: out }
}

export const TIME_SYNC_FAILED_PREFIX = '容器日期已写入，但文件系统时间同步失败'

/** 文件系统时间同步失败时给调用方看的中文原因（绝不静默降级为成功）。 */
export function timeSyncFailureText(sync: FileTimeSyncResult): string {
  const detail =
    sync.error ||
    (sync.modifyOk ? '文件创建时间未写入' : sync.creationOk ? '文件修改时间未写入' : '文件创建时间与修改时间均未写入')
  return `${TIME_SYNC_FAILED_PREFIX}：${detail}`
}

/** 原地压制用的原片备份名：优先 `.orig.bak`，已存在时顺延编号，绝不覆盖旧备份。 */
function inPlaceBackupPath(dst: string): string {
  const base = `${dst}.orig.bak`
  if (!fs.existsSync(base)) return base
  for (let i = 1; i < 1000; i += 1) {
    const candidate = `${base}.${i}`
    if (!fs.existsSync(candidate)) return candidate
  }
  return `${base}.${Date.now()}`
}

interface ReplaceOutcome {
  ok: boolean
  error?: string
  /** 回滚也失败时保留临时成品，绝不连成品一起删掉。 */
  keepTemp?: boolean
}

/**
 * 原地压制（输出=原片）的唯一安全落盘路径：
 * 1. 先把原片改名成备份（原片内容始终存在，只是换了名字）；
 * 2. 再把校验通过的临时成品改名到位；
 * 3. 确认成品真的到位（大小一致）后才删除原片备份；
 * 4. 第 2/3 步任何失败都把备份改回原名，原片完整还原。
 *
 * 绝不使用「先 rm 原片、再 rename 成品」的顺序。
 */
async function replaceInPlaceSafely(temp: string, dst: string): Promise<ReplaceOutcome> {
  const tempSize = fs.statSync(temp).size
  const backup = inPlaceBackupPath(dst)
  try {
    await fsp.rename(dst, backup)
  } catch (err) {
    return {
      ok: false,
      error: `原片备份失败，压制已中止（原片仍在原位，未改动）：${(err as Error).message}`
    }
  }
  let moved = false
  try {
    await fsp.rename(temp, dst)
    moved = true
    const st = fs.statSync(dst)
    if (!st.isFile() || st.size !== tempSize) {
      throw new Error(`成品到位后校验失败（预期 ${tempSize} 字节，实际 ${st.size} 字节）`)
    }
  } catch (err) {
    const reason = (err as Error).message
    try {
      if (moved && fs.existsSync(dst)) await fsp.rm(dst, { force: true })
      await fsp.rename(backup, dst)
      return { ok: false, error: `成品替换失败，原片已自动还原：${reason}` }
    } catch (restoreErr) {
      return {
        ok: false,
        keepTemp: fs.existsSync(temp),
        error: `成品替换失败且原片自动还原失败：${reason}；原片完整备份保留在 ${backup}（还原错误：${(restoreErr as Error).message}）`
      }
    }
  }
  try {
    await fsp.rm(backup, { force: true })
  } catch {
    /* 备份删除失败不影响成品；遗留的 .orig.bak 可人工清理 */
  }
  return { ok: true }
}

export async function compressFile(options: {
  src: string
  dst: string
  params: CompressParams
  dateMs?: number | null
  /** 允许把输出写回原片路径（调用方已让用户确认「禁止覆盖原文件」关闭） */
  allowReplaceSource?: boolean
} & FileProcessOptions): Promise<CompressResult> {
  const src = path.resolve(options.src)
  const dst = path.resolve(options.dst)
  const params = normalizeParams(options.params)
  const sameAsSource = path.normalize(src).toLowerCase() === path.normalize(dst).toLowerCase()
  let beforeSize = 0
  try {
    beforeSize = fs.statSync(src).size
  } catch {
    /* ignore */
  }
  if (sameAsSource && !options.allowReplaceSource) {
    return {
      ok: false,
      src,
      dst,
      error: '输出路径与源文件相同，已拒绝覆盖源文件',
      beforeSize,
      afterSize: 0,
      remuxed: false,
      timeSync: {},
      command: []
    }
  }
  if (!sameAsSource && fs.existsSync(dst)) {
    return {
      ok: false,
      src,
      dst,
      error: '目标文件已存在，已拒绝覆盖',
      beforeSize,
      afterSize: 0,
      remuxed: false,
      timeSync: {},
      command: []
    }
  }
  const temp = path.join(path.dirname(dst), `.${path.basename(dst, path.extname(dst))}.tmp${path.extname(dst)}`)
  let command: string[] = []
  try {
    const srcProbe = await probeMedia(src, options.tools)
    if (!srcProbe.video) {
      return {
        ok: false,
        src,
        dst,
        error: '源文件没有视频流',
        beforeSize,
        afterSize: 0,
        remuxed: false,
        timeSync: {},
        command
      }
    }
    await fsp.mkdir(path.dirname(dst), { recursive: true })
    removeQuiet(temp)
    const build = (hwDecode: boolean): string[] =>
      buildCompressCommand({
        src,
        tempOut: temp,
        probe: srcProbe,
        params,
        dateMs: options.dateMs ?? null,
        tools: options.tools,
        hwDecode
      })
    const runOnce = (cmd: string[]) =>
      runFfmpegProgress(cmd, {
        duration: srcProbe.duration,
        onProgress: options.onProgress,
        signal: options.signal,
        onProc: options.onProc
      })
    // 先用显卡解码（快约一倍）；失败时去掉显卡解码重来一次
    command = build(options.hwDecode !== false)
    let run = await runOnce(command)
    if (!run.stopped && run.code !== 0 && options.hwDecode !== false) {
      removeQuiet(temp)
      command = build(false)
      run = await runOnce(command)
    }
    if (run.stopped) {
      removeQuiet(temp)
      return {
        ok: false,
        src,
        dst,
        error: '已停止',
        beforeSize,
        afterSize: 0,
        remuxed: false,
        timeSync: {},
        command
      }
    }
    if (run.code !== 0) {
      removeQuiet(temp)
      return {
        ok: false,
        src,
        dst,
        error: gpuFailureText(params, options.tools, run.code, run.stderr),
        beforeSize,
        afterSize: 0,
        remuxed: false,
        timeSync: {},
        command
      }
    }
    if (!fs.existsSync(temp) || fs.statSync(temp).size === 0) {
      removeQuiet(temp)
      return {
        ok: false,
        src,
        dst,
        error: 'ffmpeg 未生成有效文件',
        beforeSize,
        afterSize: 0,
        remuxed: false,
        timeSync: {},
        command
      }
    }
    const check = await validateCompressed({
      tempPath: temp,
      params,
      sourceProbe: srcProbe,
      dateMs: options.dateMs ?? null,
      tools: options.tools
    })
    if (!check.ok) {
      removeQuiet(temp)
      return {
        ok: false,
        src,
        dst,
        error: `安全校验未通过：${check.reason}${gpuValidationHint(params.encoder)}`,
        beforeSize,
        afterSize: 0,
        remuxed: false,
        timeSync: {},
        command
      }
    }
    if (sameAsSource) {
      // 用户明确关闭了覆盖保护并确认过：走「备份 → 替换 → 确认 → 删备份」，
      // 任何一步失败都自动还原原片，绝不出现原片与成品双丢。
      const replaced = await replaceInPlaceSafely(temp, dst)
      if (!replaced.ok) {
        if (!replaced.keepTemp) removeQuiet(temp)
        return {
          ok: false,
          src,
          dst,
          error: replaced.error ?? '原地替换失败',
          beforeSize,
          afterSize: 0,
          remuxed: false,
          timeSync: {},
          command
        }
      }
    } else {
      await fsp.rename(temp, dst)
    }
    const afterSize = fs.statSync(dst).size
    let sync: FileTimeSyncResult | Record<string, never> = {}
    if (params.preserve_metadata && options.dateMs != null) {
      const fileSync = await (options.fileTimes ?? NULL_FILE_TIMES).syncFileTimes(dst, options.dateMs)
      sync = fileSync
      if (!fileSync.ok) {
        // 成品本身已安全落地（容器日期已写入），但系统时间没写成功：
        // 明确报失败并带上 timeSync，绝不静默显示「完全成功」。
        return {
          ok: false,
          src,
          dst,
          error: timeSyncFailureText(fileSync),
          beforeSize,
          afterSize,
          remuxed: false,
          timeSync: fileSync,
          command
        }
      }
    }
    return {
      ok: true,
      src,
      dst,
      error: '',
      beforeSize,
      afterSize,
      remuxed: false,
      timeSync: sync,
      command
    }
  } catch (err) {
    removeQuiet(temp)
    return {
      ok: false,
      src,
      dst,
      error: (err as Error).message,
      beforeSize,
      afterSize: 0,
      remuxed: false,
      timeSync: {},
      command
    }
  }
}

export async function remuxAtomic(options: {
  target: string
  dateMs: number
} & FileProcessOptions): Promise<RemuxResult> {
  const target = path.resolve(options.target)
  let beforeSize = 0
  try {
    beforeSize = fs.statSync(target).size
  } catch {
    /* ignore */
  }
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target, path.extname(target))}.tmp${path.extname(target)}`
  )
  try {
    const probe = await probeMedia(target, options.tools)
    if (!probe.video) {
      return { ok: false, path: target, error: '成品没有视频流', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    removeQuiet(temp)
    const command = buildRemuxCommand({
      target,
      tempOut: temp,
      probe,
      dateMs: options.dateMs,
      tools: options.tools
    })
    const run = await runFfmpegProgress(command, {
      duration: probe.duration,
      onProgress: options.onProgress,
      signal: options.signal,
      onProc: options.onProc
    })
    if (run.stopped) {
      removeQuiet(temp)
      return { ok: false, path: target, error: '已停止', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    if (run.code !== 0) {
      removeQuiet(temp)
      return {
        ok: false,
        path: target,
        error: `ffmpeg 失败（${run.code}）：${run.stderr.trim().slice(-800)}`,
        beforeSize,
        afterSize: 0,
        tempPath: temp,
        timeSync: {}
      }
    }
    if (!fs.existsSync(temp)) {
      return { ok: false, path: target, error: '临时文件不存在', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    const tempSize = fs.statSync(temp).size
    if (tempSize <= beforeSize * 0.9) {
      removeQuiet(temp)
      return {
        ok: false,
        path: target,
        error: `安全校验未通过：临时文件仅 ${formatSize(tempSize)}，小于原文件 90%（${formatSize(beforeSize)}）`,
        beforeSize,
        afterSize: 0,
        tempPath: temp,
        timeSync: {}
      }
    }
    const out = await probeMedia(temp, options.tools)
    if (!out.video) {
      removeQuiet(temp)
      return { ok: false, path: target, error: '临时文件没有有效视频流', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    if (!creationTagMatches(out, options.dateMs)) {
      removeQuiet(temp)
      return { ok: false, path: target, error: '临时文件 creation_time 校验失败', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    if (!appleTagMatches(out, options.dateMs)) {
      removeQuiet(temp)
      return { ok: false, path: target, error: '临时文件 Apple 拍摄日期校验失败', beforeSize, afterSize: 0, tempPath: temp, timeSync: {} }
    }
    await fsp.rename(temp, target)
    const afterSize = fs.statSync(target).size
    const sync = await (options.fileTimes ?? NULL_FILE_TIMES).syncFileTimes(target, options.dateMs)
    if (!sync.ok) {
      // 重封装成品已落地，但「拍摄日期」的核心承诺（系统创建/修改时间）没兑现：
      // 必须如实报失败，让恢复流程与界面看到 timeSync，而不是谎报成功。
      return {
        ok: false,
        path: target,
        error: timeSyncFailureText(sync),
        beforeSize,
        afterSize,
        tempPath: temp,
        timeSync: sync
      }
    }
    return { ok: true, path: target, error: '', beforeSize, afterSize, tempPath: temp, timeSync: sync }
  } catch (err) {
    removeQuiet(temp)
    return {
      ok: false,
      path: target,
      error: (err as Error).message,
      beforeSize,
      afterSize: 0,
      tempPath: temp,
      timeSync: {}
    }
  }
}

/** Format tags that should show up after a successful remux; useful for selftest logs. */
export function expectedTags(dateMs: number): { creationTime: string; apple: string } {
  return { creationTime: formatUtcTag(dateMs), apple: formatAppleTag(dateMs) }
}
