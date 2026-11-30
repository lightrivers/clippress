import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CompressParams } from '../shared/types'
import { outputAudioKbps } from '../shared/ui-data'
import { buildSampleCommand } from './ffmpeg-cmd'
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
  try {
    for (let i = 0; i < segments.length; i++) {
      if (options.signal?.aborted) return { ok: false, mb: 0, stopped: true }
      const seg = segments[i]
      const out = path.join(dir, `seg${i}.${params.encoder === 'libx264' ? 'h264' : 'hevc'}`)
      const cmd = buildSampleCommand({
        src: probe.path,
        out,
        startSec: seg.start,
        seconds: seg.seconds,
        probe,
        params,
        tools
      })
      const res = await runFfmpegProgress(cmd, { duration: seg.seconds, signal: options.signal })
      if (res.stopped) return { ok: false, mb: 0, stopped: true }
      if (res.code !== 0 || !fs.existsSync(out)) {
        return { ok: false, mb: 0, error: (res.stderr || '试压失败').trim().slice(-300) }
      }
      bytes += fs.statSync(out).size
      seconds += seg.seconds
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
  const audioKbps = outputAudioKbps(
    { hasAudio: probe.audios.length > 0, audioKbps: Math.round(probe.audioBitRate / 1000) },
    params.audio
  )
  return { ok: true, mb: extrapolateMB({ sampleBytes: bytes, sampleSeconds: seconds, duration: probe.duration, audioKbps }) }
}
