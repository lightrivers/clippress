import fs from 'node:fs'
import path from 'node:path'
import type { MediaProbeInfo } from '../shared/types'
import { runCapture } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export interface ProbeStream {
  index?: number
  codec_type?: string
  codec_name?: string
  profile?: string
  pix_fmt?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  codec_tag_string?: string
  bit_rate?: string
  duration?: string
  color_primaries?: string
  color_transfer?: string
  color_space?: string
  color_range?: string
  tags?: Record<string, unknown>
  disposition?: Record<string, unknown>
}

interface ProbeJson {
  format?: {
    format_name?: string
    duration?: string
    size?: string
    bit_rate?: string
    tags?: Record<string, unknown>
  }
  streams?: ProbeStream[]
}

export interface Fraction {
  num: number
  den: number
}

function gcd(a: number, b: number): number {
  a = Math.abs(a)
  b = Math.abs(b)
  while (b) {
    const t = a % b
    a = b
    b = t
  }
  return a || 1
}

export function reduceFraction(num: number, den: number): Fraction {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return { num: 0, den: 1 }
  const sign = den < 0 ? -1 : 1
  const g = gcd(Math.round(num), Math.round(den))
  return { num: (Math.round(num) / g) * sign, den: (Math.round(den) / g) * sign }
}

export function parseFraction(text: string): Fraction {
  if (!text || text === '0/0' || text === 'N/A') return { num: 0, den: 1 }
  const slash = text.indexOf('/')
  if (slash > 0) {
    const num = Number(text.slice(0, slash))
    const den = Number(text.slice(slash + 1))
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) return reduceFraction(num, den)
    return { num: 0, den: 1 }
  }
  const value = Number(text)
  return Number.isFinite(value) ? reduceFraction(value, 1) : { num: 0, den: 1 }
}

export function fractionText(frac: Fraction): string {
  if (!frac || frac.num === 0) return '0'
  return frac.den === 1 ? String(frac.num) : `${frac.num}/${frac.den}`
}

export function fractionValue(frac: Fraction): number {
  return frac.den ? frac.num / frac.den : 0
}

function safeFloat(value: unknown, fallback = 0): number {
  if (value == null || value === '' || value === 'N/A' || value === 'n/a') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function safeInt(value: unknown, fallback = 0): number {
  const n = safeFloat(value, NaN)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

export class MediaProbe {
  path: string
  formatName = ''
  duration = 0
  size = 0
  bitRate = 0
  formatTags: Record<string, string> = {}
  streams: ProbeStream[] = []
  video: ProbeStream | null = null
  audios: ProbeStream[] = []
  attachedPicCount = 0

  constructor(filePath: string) {
    this.path = filePath
  }

  get videoCodec(): string {
    return String(this.video?.codec_name ?? '')
  }

  get videoProfile(): string {
    return String(this.video?.profile ?? '')
  }

  get pixFmt(): string {
    return String(this.video?.pix_fmt ?? '')
  }

  get width(): number {
    return safeInt(this.video?.width)
  }

  get height(): number {
    return safeInt(this.video?.height)
  }

  get codecTag(): string {
    return String(this.video?.codec_tag_string ?? '')
  }

  get fpsFraction(): Fraction {
    let raw = String(this.video?.avg_frame_rate ?? '')
    if (raw === '' || raw === '0/0' || raw === 'N/A') {
      raw = String(this.video?.r_frame_rate ?? '')
    }
    const frac = parseFraction(raw)
    return frac.num > 0 ? frac : { num: 0, den: 1 }
  }

  get fpsValue(): number {
    return fractionValue(this.fpsFraction)
  }

  /** 首条音轨码率（bps），未知为 0 */
  get audioBitRate(): number {
    return safeInt(this.audios[0]?.bit_rate)
  }

  get bitDepth(): number {
    const pix = this.pixFmt.toLowerCase()
    if (pix.includes('12')) return 12
    if (pix.includes('10')) return 10
    if (pix.includes('9')) return 9
    return 8
  }

  get colorPrimaries(): string {
    return String(this.video?.color_primaries ?? '')
  }

  get colorTransfer(): string {
    return String(this.video?.color_transfer ?? '')
  }

  get colorSpace(): string {
    return String(this.video?.color_space ?? '')
  }

  get colorRange(): string {
    return String(this.video?.color_range ?? '')
  }

  get dataStreamCount(): number {
    return this.streams.filter((s) => s.codec_type === 'data').length
  }

  get isH264(): boolean {
    return this.videoCodec === 'h264' || this.videoCodec === 'avc1'
  }

  get isHevc(): boolean {
    return (
      this.videoCodec === 'hevc' ||
      this.videoCodec === 'h265' ||
      this.codecTag.toLowerCase() === 'hvc1'
    )
  }

  toInfo(): MediaProbeInfo {
    return {
      path: this.path,
      formatName: this.formatName,
      duration: this.duration,
      size: this.size,
      bitRate: this.bitRate,
      formatTags: this.formatTags,
      videoCodec: this.videoCodec,
      videoProfile: this.videoProfile,
      pixFmt: this.pixFmt,
      width: this.width,
      height: this.height,
      codecTag: this.codecTag,
      fps: this.fpsValue,
      fpsFractionText: fractionText(this.fpsFraction),
      bitDepth: this.bitDepth,
      colorPrimaries: this.colorPrimaries,
      colorTransfer: this.colorTransfer,
      colorSpace: this.colorSpace,
      colorRange: this.colorRange,
      dataStreamCount: this.dataStreamCount,
      audioCount: this.audios.length,
      attachedPicCount: this.attachedPicCount,
      isH264: this.isH264,
      isHevc: this.isHevc
    }
  }
}

export function parseProbeJson(filePath: string, text: string): MediaProbe {
  let data: ProbeJson
  try {
    data = JSON.parse(text || '{}') as ProbeJson
  } catch {
    throw new Error('ffprobe 返回了无法解析的 JSON')
  }
  const fmt = data.format ?? {}
  const streams = data.streams ?? []
  const tagsRaw = fmt.tags ?? {}
  const tags: Record<string, string> = {}
  for (const [k, v] of Object.entries(tagsRaw)) tags[k.toLowerCase()] = String(v)

  const videos = streams.filter((s) => s.codec_type === 'video')
  const attached = videos.filter((s) => Boolean((s.disposition ?? {}).attached_pic))
  const mainVideo = videos.find((s) => !attached.includes(s)) ?? videos[0] ?? null
  const audios = streams.filter((s) => s.codec_type === 'audio')

  const probe = new MediaProbe(filePath)
  probe.formatName = String(fmt.format_name ?? '')
  probe.duration = safeFloat(fmt.duration)
  if (probe.duration <= 0 && mainVideo) probe.duration = safeFloat(mainVideo.duration)
  probe.size = safeInt(fmt.size)
  if (probe.size <= 0) {
    try {
      probe.size = fs.statSync(filePath).size
    } catch {
      probe.size = 0
    }
  }
  probe.bitRate = safeInt(fmt.bit_rate)
  if (probe.bitRate <= 0 && mainVideo) probe.bitRate = safeInt(mainVideo.bit_rate)
  if (probe.bitRate <= 0 && probe.duration > 0) {
    probe.bitRate = Math.trunc((probe.size * 8) / probe.duration)
  }
  probe.formatTags = tags
  probe.streams = streams
  probe.video = mainVideo
  probe.audios = audios
  probe.attachedPicCount = attached.length
  return probe
}

export async function probeMedia(
  filePath: string,
  tools: ToolPaths = DEFAULT_TOOLS
): Promise<MediaProbe> {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`文件不存在：${abs}`)
  }
  const cp = await runCapture([
    tools.ffprobe,
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    abs
  ])
  if (cp.code !== 0) {
    throw new Error(`ffprobe 读取失败：${(cp.stderr || '').trim().slice(-500)}`)
  }
  return parseProbeJson(abs, cp.stdout)
}
