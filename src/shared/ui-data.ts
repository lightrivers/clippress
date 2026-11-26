import type {
  AudioMode,
  BitDepth,
  CompressParams,
  Encoder,
  FpsMode,
  Preset,
  ResolutionMode,
  Speed
} from './types'

export const ENCODER_OPTIONS = [
  { value: 'libx265', label: 'libx265 (H.265)' },
  { value: 'libx264', label: 'libx264 (H.264)' },
  { value: 'copy', label: '无损直通 (copy)' }
] as const

export const BITDEPTH_OPTIONS = [
  { value: '10bit', label: '10bit (Main 10)' },
  { value: '8bit', label: '8bit' }
] as const

export const SPEED_OPTIONS = [
  { value: 'veryfast', label: 'veryfast · 极快' },
  { value: 'fast', label: 'fast · 较快' },
  { value: 'medium', label: 'medium · 均衡推荐' },
  { value: 'slow', label: 'slow · 极致压缩' }
] as const

export const FPS_OPTIONS = [
  { value: 'source', label: '保持原帧率' },
  { value: 'half', label: '精确减半 (50→25fps)' },
  { value: '25', label: '25 fps' },
  { value: '30', label: '30 fps' },
  { value: '50', label: '50 fps' },
  { value: '60', label: '60 fps' }
] as const

export const RES_OPTIONS = [
  { value: 'source', label: '保持原分辨率' },
  { value: '1080p', label: '上限 1080p（绝不放大）' },
  { value: '720p', label: '上限 720p（绝不放大）' }
] as const

export const AUDIO_OPTIONS = [
  { value: 'copy', label: '直通 (copy)' },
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
  const encoder: Encoder = ['libx265', 'libx264', 'copy'].includes(String(input.encoder))
    ? (input.encoder as Encoder)
    : 'libx265'
  let bitDepth: BitDepth =
    input.bit_depth === '8bit' || input.bit_depth === '10bit' ? input.bit_depth : '10bit'
  if (encoder === 'libx264') bitDepth = '8bit'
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

export function estimateOutputMB(
  item: { sizeMB: number; isH264: boolean; fps: number; hasTrashStreams: boolean; durationSec: number },
  params: CompressParams
): number {
  if (params.encoder === 'copy') {
    const trimmed = item.hasTrashStreams ? item.sizeMB * 0.982 : item.sizeMB
    return Math.max(0.5, Number(trimmed.toFixed(1)))
  }
  let ratio: number
  if (params.encoder === 'libx265') {
    const base = item.isH264 ? 0.58 : 0.376
    ratio = base * Math.pow(0.885, params.crf - 28)
  } else {
    const base = item.isH264 ? 0.86 : 0.52
    ratio = base * Math.pow(0.895, params.crf - 25)
  }
  if (params.fps === 'half' && item.fps >= 45) ratio *= 0.64
  else if ((params.fps === '25' || params.fps === '30') && item.fps >= 45) ratio *= 0.68
  if (params.resolution === '720p') ratio *= 0.65
  let est = item.sizeMB * ratio
  if (params.maxrate_enabled && params.maxrate_mbps > 0 && item.durationSec > 0) {
    const cap = (params.maxrate_mbps * 0.62 * item.durationSec) / 8 + 1.2
    est = Math.min(est, cap)
  }
  return Math.max(0.8, Math.min(item.sizeMB * 1.15, Number(est.toFixed(1))))
}

export function formatParamSummary(
  params: CompressParams,
  outCfg: { mode: 'source' | 'custom'; subdir: string; suffix: string }
): string {
  const parts: string[] = []
  if (params.encoder === 'copy') {
    parts.push('无损直通 (copy)', '剥离附图与废流', 'hvc1 + faststart')
  } else {
    parts.push(params.encoder === 'libx265' ? 'x265' : 'x264')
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
  if (presetId === 'wechat' && params.encoder === 'libx264') return false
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
