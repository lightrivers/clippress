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
  /**
   * 同步文件时间。`creationMs` 省略时与 `dateMs` 相同；
   * 原地覆盖封面时用它把“创建时间”和“修改时间”分别还原成原文件的值。
   */
  syncFileTimes(filePath: string, dateMs: number, creationMs?: number): Promise<FileTimeSyncResult>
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
    if (out.videoCodec !== options.sourceProbe.videoCodec) {
      return { ok: false, reason: '无损直通成品的视频编码与源片不一致' }
    }
    return { ok: true, reason: '' }
  }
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
      // 用户明确关闭了覆盖保护并确认过：先删旧原片，再把校验通过的成品改名到位
      await fsp.rm(dst, { force: true })
    }
    await fsp.rename(temp, dst)
    const afterSize = fs.statSync(dst).size
    let sync: FileTimeSyncResult | Record<string, never> = {}
    if (params.preserve_metadata && options.dateMs != null) {
      sync = await (options.fileTimes ?? NULL_FILE_TIMES).syncFileTimes(dst, options.dateMs)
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
