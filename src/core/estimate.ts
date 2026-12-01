import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CompressParams } from '../shared/types'
import { outputAudioKbps } from '../shared/ui-data'
import { buildSampleCommand, rawCodecFormat } from './ffmpeg-cmd'
import { normalizeParams } from './presets'
import { probeMedia, type MediaProbe } from './probe'
import { runFfmpegProgress } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export interface SampleSegment {
  start: number
  seconds: number
}

/**
 * 抽样位置：短片（≤ 12 秒）整条试压；其余在 15% / 50% / 85% 处各取 segSeconds 秒，
 * 避开片头片尾（黑场、字幕）对码率的干扰。
 */
export function sampleSegments(duration: number, segSeconds = 3): SampleSegment[] {
  if (!(duration > 0)) return []
  if (duration <= segSeconds * 4) return [{ start: 0, seconds: duration }]
  return [0.15, 0.5, 0.85].map((f) => ({
    start: Math.max(0, Math.min(duration - segSeconds, duration * f - segSeconds / 2)),
    seconds: segSeconds
  }))
}

/** 由试压结果外推成品体积（MB）：视频按试压码率 × 总时长，音频按所选音频方式，另加约 0.5% 封装开销。 */
export function extrapolateMB(options: {
  sampleBytes: number
  sampleSeconds: number
  duration: number
  audioKbps: number
}): number {
  if (!(options.sampleSeconds > 0) || !(options.duration > 0)) return 0
  const videoBps = (options.sampleBytes * 8) / options.sampleSeconds
  const totalBits = (videoBps + options.audioKbps * 1000) * options.duration
  return Number(((totalBits / 8 / 1024 / 1024) * 1.005 + 0.05).toFixed(1))
}

/**
 * 各段并行试压时，把每段自己的 0~100 按秒数加权，合成整体 0~100 进度。
 * 单段时就是它自己的进度；三段各 3 秒时，任一段跑完 = 33.3%。
 * 上限压到 99.5，最后一小截留给「读文件大小、算音频」的收尾，完成时再报 100。
 */
export function sampleProgressPercent(segments: SampleSegment[], segPct: number[]): number {
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.seconds), 0)
  if (!(total > 0)) return 0
  let done = 0
  segments.forEach((seg, index) => {
    const pct = Math.max(0, Math.min(100, segPct[index] ?? 0))
    done += (pct / 100) * Math.max(0, seg.seconds)
  })
  return Math.min(99.5, Number(((done / total) * 100).toFixed(1)))
}

export interface SampleEstimateResult {
  ok: boolean
  mb: number
  stopped?: boolean
  error?: string
}

export async function sampleEstimate(options: {
  src: string
  params: CompressParams
  tools?: ToolPaths
  signal?: AbortSignal
  probe?: MediaProbe
  hwDecode?: boolean
  /** 0~100：各段进度按秒数加权汇总后的整体试压进度，用于界面显示细进度条 */
  onProgress?: (percent: number) => void
}): Promise<SampleEstimateResult> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const params = normalizeParams(options.params)
  if (params.encoder === 'copy') return { ok: false, mb: 0, error: '无损直通不需要试压' }
  const probe = options.probe ?? (await probeMedia(options.src, tools))
  const segments = sampleSegments(probe.duration)
  if (!segments.length) return { ok: false, mb: 0, error: '读不到时长' }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clippress-est-'))
  let bytes = 0
  let seconds = 0
  // 各段并行跑，进度按各段秒数加权汇总；整数百分比变化时才推送，避免刷屏
  const segPct = segments.map(() => 0)
  let lastEmit = -1
  const emitProgress = (): void => {
    if (!options.onProgress) return
    const percent = sampleProgressPercent(segments, segPct)
    const rounded = Math.floor(percent)
    if (rounded > lastEmit) {
      lastEmit = rounded
      options.onProgress(percent)
    }
  }
  // 各段并行试压（显卡解码 + 多进程，4K 素材约 30 秒 → 10 秒）；显卡解码失败的段退回 CPU 解码重试
  const runSegment = async (seg: SampleSegment, i: number): Promise<{ bytes: number; stopped?: boolean; error?: string }> => {
    const out = path.join(dir, `seg${i}.${rawCodecFormat(params.encoder)}`)
    try {
      const build = (hwDecode: boolean): string[] =>
        buildSampleCommand({ src: probe.path, out, startSec: seg.start, seconds: seg.seconds, probe, params, tools, hwDecode })
      const onSegProgress = (pct: number): void => {
        segPct[i] = pct
        emitProgress()
      }
      let res = await runFfmpegProgress(build(options.hwDecode !== false), {
        duration: seg.seconds,
        signal: options.signal,
        onProgress: onSegProgress
      })
      if (!res.stopped && res.code !== 0 && options.hwDecode !== false) {
        // 去掉显卡解码重试时，这一段从头再来：进度归零，避免条子倒退后不动
        segPct[i] = 0
        res = await runFfmpegProgress(build(false), {
          duration: seg.seconds,
          signal: options.signal,
          onProgress: onSegProgress
        })
      }
      if (res.stopped) return { bytes: 0, stopped: true }
      if (res.code !== 0 || !fs.existsSync(out)) {
        return { bytes: 0, error: (res.stderr || '试压失败').trim().slice(-300) }
      }
      return { bytes: fs.statSync(out).size }
    } catch (err) {
      // 例如显卡模式但主进程没有厂商信息：把中文错误原样带回界面，而不是抛成未捕获异常
      return { bytes: 0, error: (err as Error).message }
    }
  }
  try {
    const results = await Promise.all(segments.map((seg, i) => runSegment(seg, i)))
    if (results.some((r) => r.stopped) || options.signal?.aborted) return { ok: false, mb: 0, stopped: true }
    const failed = results.find((r) => r.error)
    if (failed) return { ok: false, mb: 0, error: failed.error }
    for (let i = 0; i < results.length; i++) {
      bytes += results[i].bytes
      seconds += segments[i].seconds
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
  const audioKbps = outputAudioKbps(
    { hasAudio: probe.audios.length > 0, audioKbps: Math.round(probe.audioBitRate / 1000) },
    params.audio
  )
  options.onProgress?.(100)
  return { ok: true, mb: extrapolateMB({ sampleBytes: bytes, sampleSeconds: seconds, duration: probe.duration, audioKbps }) }
}
