import type {
  AudioMode,
  BitDepth,
  CompressParams,
  Encoder,
  FpsMode,
  GpuVendor,
  Preset,
  ResolutionMode,
  Speed
} from './types'
import {
  gpuCodecOfEncoder,
  gpuCodecLabel,
  gpuSizeRatioForEncoder,
  gpuVendorLabel
} from './gpu-profiles'

export const ENCODER_OPTIONS = [
  { value: 'libx265', label: 'H.265 · CPU' },
  { value: 'libx264', label: 'H.264 · CPU' },
  { value: 'gpu_hevc', label: 'H.265 · 显卡' },
  { value: 'gpu_h264', label: 'H.264 · 显卡' },
  { value: 'copy', label: '无损直通' }
] as const

export const BITDEPTH_OPTIONS = [
  { value: '10bit', label: '10bit' },
  { value: '8bit', label: '8bit' }
] as const

export const SPEED_OPTIONS = [
  { value: 'veryfast', label: 'veryfast' },
  { value: 'fast', label: 'fast' },
  { value: 'medium', label: 'medium' },
  { value: 'slow', label: 'slow' }
] as const

export const FPS_OPTIONS = [
  { value: 'source', label: '原帧率' },
  { value: 'half', label: '减半' },
  { value: '25', label: '25 fps' },
  { value: '30', label: '30 fps' },
  { value: '50', label: '50 fps' },
  { value: '60', label: '60 fps' }
] as const

export const RES_OPTIONS = [
  { value: 'source', label: '原分辨率' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' }
] as const

export const AUDIO_OPTIONS = [
  { value: 'copy', label: '直通' },
  { value: 'aac192', label: 'AAC 192k' },
  { value: 'aac128', label: 'AAC 128k' }
] as const

export const STORY_META: Record<
  string,
  Pick<Preset, 'shortName' | 'badge' | 'etaTag' | 'summary' | 'scene'>
> = {
  daily: {
    shortName: '日常瘦身',
    badge: '省约 62%',
    etaTag: '画质无感损失',
    summary: 'x265 10bit · CRF 28 · 原帧率 · 音频直通',
    scene: 'Action 5 Pro / Mac 裁剪后的日常片批量瘦身'
  },
  archive: {
    shortName: '风景无损',
    badge: '0 画质损失',
    etaTag: '0.3 秒/条',
    summary: '无损直通 · 剥离 720p 附图与废流 · hvc1 + faststart',
    scene: '高画质风景片入库群晖前快速清洗，手机端秒开秒拖'
  },
  wechat: {
    shortName: '微信分享',
    badge: '省约 85%',
    etaTag: '随手转发',
    summary: 'x264 8bit · 限速 5Mbps · AAC 128k',
    scene: '另存一份极轻分享版放 NAS，随时转发朋友圈不卡顿'
  }
}

export function normalizeParams(raw: Partial<CompressParams> | null | undefined): CompressParams {
  const input = raw ?? {}
  const encoder: Encoder = ['libx265', 'libx264', 'gpu_hevc', 'gpu_h264', 'copy'].includes(
    String(input.encoder)
  )
    ? (input.encoder as Encoder)
    : 'libx265'
  let bitDepth: BitDepth =
    input.bit_depth === '8bit' || input.bit_depth === '10bit' ? input.bit_depth : '10bit'
  // H.264 无论 CPU 还是显卡都只有 8bit
  if (encoder === 'libx264' || encoder === 'gpu_h264') bitDepth = '8bit'
  const speed: Speed = ['veryfast', 'fast', 'medium', 'slow'].includes(String(input.speed))
    ? (input.speed as Speed)
    : 'medium'
  const fps: FpsMode = ['source', 'half', '25', '30', '50', '60'].includes(String(input.fps))
    ? (input.fps as FpsMode)
    : 'source'
  const resolution: ResolutionMode = ['source', '1080p', '720p'].includes(
    String(input.resolution)
  )
    ? (input.resolution as ResolutionMode)
    : 'source'
  const audio: AudioMode = ['copy', 'aac192', 'aac128'].includes(String(input.audio))
    ? (input.audio as AudioMode)
    : 'copy'
  const crfRaw = Math.trunc(Number(input.crf))
  const crf = Number.isFinite(crfRaw) ? Math.max(15, Math.min(36, crfRaw)) : 28
  const maxRaw = Number(input.maxrate_mbps)
  const maxrate = Number.isFinite(maxRaw) ? Math.max(0.1, Math.min(200, maxRaw)) : 5
  return {
    encoder,
    bit_depth: bitDepth,
    crf,
    maxrate_enabled: Boolean(input.maxrate_enabled),
    maxrate_mbps: maxrate,
    speed,
    fps,
    resolution,
    audio,
    preserve_metadata: input.preserve_metadata !== false,
    anti_reencode: Boolean(input.anti_reencode)
  }
}

export interface EstimateSource {
  sizeMB: number
  durationSec: number
  isH264: boolean
  fps: number
  width: number
  height: number
  hasTrashStreams: boolean
  /** 首条音轨码率 kbps；0 表示没有音轨 */
  audioKbps: number
  hasAudio: boolean
}

const SPEED_FACTOR: Record<string, number> = { veryfast: 1.18, fast: 1.06, medium: 1, slow: 0.97 }

/** 输出画面尺寸：与 ffmpeg 的 scale='min(W,iw)':-2 一致，按宽度上限等比缩小，绝不放大。 */
export function outputDimensions(
  width: number,
  height: number,
  resolution: CompressParams['resolution']
): { width: number; height: number } {
  if (resolution === 'source' || width <= 0 || height <= 0) return { width, height }
  const cap = resolution === '1080p' ? 1920 : 1280
  if (width <= cap) return { width, height }
  const h = Math.round((height * cap) / width / 2) * 2
  return { width: cap, height: h }
}

export function outputFps(srcFps: number, mode: CompressParams['fps']): number {
  if (mode === 'source' || srcFps <= 0) return srcFps
  if (mode === 'half') return srcFps >= 45 ? srcFps / 2 : srcFps
  return Number(mode)
}

/** 成品音频码率 kbps */
export function outputAudioKbps(src: Pick<EstimateSource, 'audioKbps' | 'hasAudio'>, audio: CompressParams['audio']): number {
  if (!src.hasAudio) return 0
  if (audio === 'aac192') return 192
  if (audio === 'aac128') return 128
  return src.audioKbps > 0 ? src.audioKbps : 192
}

/**
 * 公式预估（抽样试压结果出来前的粗估）。按「源视频码率 × 比例」分别估视频与音频：
 * 比例由 CRF、编码速度、帧率变化、分辨率缩放决定；限速时视频码率封顶。
 * 画面内容（暗场/静止 vs 运动/细节）影响极大，公式无法反映，所以界面以抽样试压为准。
 */
export function estimateOutputMB(item: EstimateSource, params: CompressParams): number {
  if (params.encoder === 'copy') {
    const trimmed = item.hasTrashStreams ? item.sizeMB * 0.982 : item.sizeMB
    return Math.max(0.5, Number(trimmed.toFixed(1)))
  }
  const dur = item.durationSec
  if (!(dur > 0) || !(item.sizeMB > 0)) return Math.max(0.8, Number((item.sizeMB * 0.3).toFixed(1)))
  const totalKbps = (item.sizeMB * 1024 * 1024 * 8) / 1000 / dur
  const srcAudio = item.hasAudio ? Math.max(0, item.audioKbps) : 0
  const srcVideoKbps = Math.max(totalKbps * 0.5, totalKbps - srcAudio)

  let ratio: number
  if (params.encoder === 'libx265' || params.encoder === 'gpu_hevc') {
    ratio = (item.isH264 ? 0.58 : 0.376) * Math.pow(0.885, params.crf - 28)
  } else {
    ratio = (item.isH264 ? 0.86 : 0.52) * Math.pow(0.895, params.crf - 25)
  }
  // 同画质下显卡成品与 CPU 的倍率（AMD 实测表，按 CRF 插值；NVIDIA 暂按同表）
  const gpuRatio = gpuSizeRatioForEncoder(params.encoder, params.crf)
  if (gpuRatio !== 1) ratio *= gpuRatio
  // 速度档只影响 CPU 编码的体积（x265/x264 慢档省 3~18%）；显卡实测同 QP 下 speed/quality 体积几乎不变
  if (!gpuCodecOfEncoder(params.encoder)) ratio *= SPEED_FACTOR[params.speed] ?? 1
  const outF = outputFps(item.fps, params.fps)
  if (item.fps > 0 && outF > 0 && outF < item.fps) ratio *= Math.pow(outF / item.fps, 0.65)
  const dim = outputDimensions(item.width, item.height, params.resolution)
  if (item.width > 0 && item.height > 0 && dim.width < item.width) {
    ratio *= Math.pow((dim.width * dim.height) / (item.width * item.height), 0.75)
  }
  let videoKbps = srcVideoKbps * ratio
  if (params.maxrate_enabled && params.maxrate_mbps > 0) {
    videoKbps = Math.min(videoKbps, params.maxrate_mbps * 1000 * 0.62)
  }
  const audioKbps = outputAudioKbps(item, params.audio)
  const mb = ((videoKbps + audioKbps) * 1000 * dur) / 8 / 1024 / 1024 + 0.2
  return Math.max(0.8, Math.min(item.sizeMB * 1.15, Number(mb.toFixed(1))))
}

export function formatParamSummary(
  params: CompressParams,
  outCfg: { mode: 'source' | 'custom'; subdir: string; suffix: string },
  gpuVendor?: GpuVendor | null
): string {
  const parts: string[] = []
  if (params.encoder === 'copy') {
    parts.push('无损直通 (copy)', '剥离附图与废流', 'hvc1 + faststart')
  } else {
    const gpuCodec = gpuCodecOfEncoder(params.encoder)
    if (gpuCodec) {
      parts.push(`显卡 ${gpuCodecLabel(gpuCodec)}`)
      if (gpuVendor) parts.push(gpuVendorLabel(gpuVendor))
    } else {
      parts.push(params.encoder === 'libx265' ? 'x265' : 'x264')
    }
    parts.push(params.bit_depth)
    parts.push(`CRF ${params.crf}`)
    if (params.maxrate_enabled) parts.push(`限速 ${params.maxrate_mbps}M`)
    if (params.fps === 'half') parts.push('帧率减半')
    else if (params.fps !== 'source') parts.push(`${params.fps}fps`)
    if (params.resolution !== 'source') parts.push(`上限 ${params.resolution}`)
    parts.push(params.audio === 'copy' ? '音频直通' : params.audio.toUpperCase())
  }
  const dest = outCfg.mode === 'source' ? `源旁 ${outCfg.subdir || '_output'}/` : '自定义目录/'
  return `${parts.join(' · ')}  →  ${dest}${outCfg.suffix ? `*${outCfg.suffix}` : '*原名'}`
}

export function isRiskItem(
  item: { isH264: boolean; bitrate: number },
  params: CompressParams,
  presetId: string
): boolean {
  if (!params.anti_reencode) return false
  if (params.encoder === 'copy') return false
  if (presetId === 'wechat' && (params.encoder === 'libx264' || params.encoder === 'gpu_h264')) {
    return false
  }
  return item.isH264 || item.bitrate < 20
}

export function fileNameOf(filePath: string): string {
  const parts = String(filePath || '').split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

export function dirNameOf(filePath: string): string {
  const normalized = String(filePath || '').replace(/[\\/]+$/, '')
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return idx > 0 ? normalized.slice(0, idx) : normalized
}
