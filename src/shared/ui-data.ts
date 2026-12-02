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
  { value: 'libx265', label: 'H.265 (CPU)' },
  { value: 'libx264', label: 'H.264 (CPU)' },
  { value: 'gpu_hevc', label: 'H.265 (显卡)' },
  { value: 'gpu_h264', label: 'H.264 (显卡)' },
  { value: 'copy', label: '无损直通（不重新编码）' }
] as const

export const BITDEPTH_OPTIONS = [
  { value: '10bit', label: '10bit' },
  { value: '8bit', label: '8bit' }
] as const

export const SPEED_OPTIONS = [
  { value: 'veryfast', label: '最快' },
  { value: 'fast', label: '快' },
  { value: 'medium', label: '均衡' },
  { value: 'slow', label: '慢' }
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
  { value: '1080p', label: '上限 1080p' },
  { value: '720p', label: '上限 720p' }
] as const

export const AUDIO_OPTIONS = [
  { value: 'copy', label: '直通（不转码）' },
  { value: 'aac192', label: 'AAC 192k' },
  { value: 'aac128', label: 'AAC 128k' },
  { value: 'none', label: '去掉音频' }
] as const

export const STORY_META: Record<
  string,
  Pick<Preset, 'shortName' | 'badge' | 'summary' | 'scene'>
> = {
  daily: {
    shortName: '日常瘦身',
    badge: '省约 62%',
    summary: 'H.265 10bit · 视频质量 28 · 原帧率 · 保留原声',
    scene: '日常随手拍原片与剪辑导出片，批量瘦身更省空间'
  },
  archive: {
    shortName: '风景无损',
    badge: '0 画质损失',
    summary: '无损直通 · 剥离封面与冗余流 · 手机端秒开',
    scene: '高画质风景片入库 NAS 前快速清洗，手机端秒开秒拖'
  },
  wechat: {
    shortName: '微信轻量',
    badge: '省约 85%',
    summary: 'H.264 8bit · 上限 1080p · 限速 5Mbps · AAC 128k',
    scene: '另存一份轻量分享版，随时转发不卡顿'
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
  const audio: AudioMode = ['copy', 'aac192', 'aac128', 'none'].includes(String(input.audio))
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
  if (audio === 'none') return 0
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
    parts.push(
      params.audio === 'copy'
        ? '保留原声'
        : params.audio === 'none'
          ? '无音频'
          : params.audio.toUpperCase()
    )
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

/* ------------------------------------------------------------------ */
/* 1.2.0 交互重做用的纯函数（界面与测试共用）                            */
/* ------------------------------------------------------------------ */

/** 视频质量滑块右侧的人话提示；数字越小越清晰。 */
export function crfHint(crf: number): string {
  const v = Number.isFinite(crf) ? crf : 28
  if (v <= 20) return '画质极高'
  if (v <= 25) return '高质量'
  if (v <= 30) return '推荐'
  if (v <= 34) return '省空间'
  return '极小体积'
}

export function audioLabel(audio: CompressParams['audio']): string {
  if (audio === 'copy') return '保留原声'
  if (audio === 'none') return '无音频'
  return audio === 'aac192' ? 'AAC 192k' : 'AAC 128k'
}

/** 配置条上的关键芯片，最多 5 个：编码 / 色深 / 分辨率 / 帧率 / 音频。 */
export function paramChips(params: CompressParams): string[] {
  if (params.encoder === 'copy') return ['无损直通', '不重新编码', '剥离封面与冗余流']
  const codec: string =
    params.encoder === 'libx265' || params.encoder === 'gpu_hevc' ? 'H.265' : 'H.264'
  const chips = [codec, params.bit_depth]
  chips.push(params.resolution === 'source' ? '原分辨率' : `上限 ${params.resolution}`)
  chips.push(
    params.fps === 'source'
      ? '原帧率'
      : params.fps === 'half'
        ? '帧率减半'
        : `帧率 ${params.fps}fps`
  )
  chips.push(audioLabel(params.audio))
  return chips
}

/** 配置条的一行纯文本参数（不用芯片）：视频质量 / 帧率 / 分辨率 / 音频 / 编码。 */
export function paramLine(params: CompressParams): string {
  if (params.encoder === 'copy') return '无损直通 · 不重新编码 · 剥离封面与冗余流'
  const codec: string =
    params.encoder === 'libx265' || params.encoder === 'gpu_hevc' ? 'H.265' : 'H.264'
  const res = params.resolution === 'source' ? '原分辨率' : `上限 ${params.resolution}`
  const fps =
    params.fps === 'source'
      ? '原帧率'
      : params.fps === 'half'
        ? '帧率减半'
        : `${params.fps} fps`
  return `视频质量 CRF ${params.crf} · ${fps} · ${res} · ${audioLabel(params.audio)} · ${codec} ${params.bit_depth}`
}

/** 预设卡上的 3 个芯片：编码 / 分辨率·帧率 / 音频。 */
export function presetChips(params: CompressParams): string[] {
  if (params.encoder === 'copy') return ['无损直通', '原分辨率 · 原帧率', '保留原声']
  const codec: string =
    params.encoder === 'libx265' || params.encoder === 'gpu_hevc' ? 'H.265' : 'H.264'
  const res = params.resolution === 'source' ? '原分辨率' : `上限 ${params.resolution}`
  const fps =
    params.fps === 'source' ? '原帧率' : params.fps === 'half' ? '帧率减半' : `${params.fps}fps`
  return [`${codec} ${params.bit_depth}`, `${res} · ${fps}`, audioLabel(params.audio)]
}

/** 3840×2160 → 4K；用于队列卡的原素材信息。 */
export function resolutionTag(width: number, height: number): string {
  const w = Number.isFinite(width) ? width : 0
  const h = Number.isFinite(height) ? height : 0
  if (w >= 7680 || h >= 4320) return '8K'
  if (w >= 3840 || h >= 2160) return '4K'
  if (w >= 2720 || h >= 1530) return '2.7K'
  if (w >= 1920 || h >= 1080) return '1080p'
  if (w >= 1280 || h >= 720) return '720p'
  return w > 0 && h > 0 ? `${w}×${h}` : '—'
}

/** 队列卡里的时长：不足 1 小时用 mm:ss，超过用 h:mm:ss。 */
export function formatDurationShort(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => (n < 10 ? `0${n}` : String(n))
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export interface OutputLayout {
  mode: 'source' | 'custom'
  dir: string
  subdir: string
  suffix: string
}

function normalizeDir(value: string): string {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function sanitizeSuffixLoose(value: string): string {
  return String(value || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '')
    .trim()
}

const KEEP_EXT = new Set(['mp4', 'mov', 'm4v'])

/** 输出目录（不碰文件系统，渲染进程可用）。 */
export function outputDirOf(src: string, out: Pick<OutputLayout, 'mode' | 'dir' | 'subdir'>): string {
  if (out.mode === 'custom') return String(out.dir || '')
  const base = dirNameOf(src)
  const sub = String(out.subdir || '')
    .trim()
    .replace(/^[\\/]+|[\\/]+$/g, '')
  return sub ? `${base}/${sub}` : base
}

/**
 * 关闭「禁止覆盖原文件」后，这次输出是否正好会覆盖原片本身。
 * 默认安全：开启保护时永远返回 false（同名会改成 `名字 (1)`）。
 */
export function wouldOverwriteSource(
  src: string,
  out: OutputLayout,
  protectOriginal: boolean
): boolean {
  if (protectOriginal) return false
  if (sanitizeSuffixLoose(out.suffix) !== '') return false
  const name = fileNameOf(src)
  const ext = /\.([^.\\/]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
  const outExt = KEEP_EXT.has(ext) ? ext : 'mp4'
  const sameExt = outExt === ext
  if (!sameExt) return false
  if (normalizeDir(outputDirOf(src, out)) !== normalizeDir(dirNameOf(src))) return false
  return true
}
