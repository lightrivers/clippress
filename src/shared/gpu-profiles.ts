import type {
  AudioMode,
  BitDepth,
  CompressParams,
  Encoder,
  GpuVendor,
  Speed
} from './types'

/**
 * 显卡编码参数集中在这一处：界面（渲染进程）与命令构建（主进程）共用，
 * 所以只能依赖 shared/types，不能引用 node 模块。
 *
 * 本文件里所有具体数值都是占位，等 gpu-bench_2026-12-01 的 AMD 实测结果回来后再统一校准：
 * 需要校准的项有 GPU_PRESET_OVERRIDES 里的 encoder / crf / speed / 限速，以及 GPU_SIZE_RATIO。
 */

export type GpuCodec = 'hevc' | 'h264'

/** 各厂商实际调用的 ffmpeg 编码器名。 */
export const GPU_ENCODER_NAMES: Record<GpuVendor, Record<GpuCodec, string>> = {
  nvidia: { hevc: 'hevc_nvenc', h264: 'h264_nvenc' },
  amd: { hevc: 'hevc_amf', h264: 'h264_amf' }
}

export function isGpuEncoder(encoder: Encoder): boolean {
  return encoder === 'gpu_hevc' || encoder === 'gpu_h264'
}

export function gpuCodecOfEncoder(encoder: Encoder): GpuCodec | null {
  if (encoder === 'gpu_hevc') return 'hevc'
  if (encoder === 'gpu_h264') return 'h264'
  return null
}

export function gpuEncoderName(vendor: GpuVendor, codec: GpuCodec): string {
  return GPU_ENCODER_NAMES[vendor][codec]
}

export function gpuCodecLabel(codec: GpuCodec): string {
  return codec === 'hevc' ? 'H.265' : 'H.264'
}

export function gpuVendorLabel(vendor: GpuVendor): string {
  return vendor === 'amd' ? 'AMD' : 'NVIDIA'
}

/** 卡片/摘要里对厂商编码器的简短叫法。 */
export function gpuCodecProductName(vendor: GpuVendor): string {
  return vendor === 'amd' ? 'AMD AMF' : 'NVIDIA NVENC'
}

/** 速度档映射：界面仍用 veryfast/fast/medium/slow 四档。 */
// 占位：待 gpu-bench_2026-12-01 实测校准（AMD 的 speed/balanced/quality 边界）。
const AMD_QUALITY: Record<Speed, string> = {
  veryfast: 'speed',
  fast: 'speed',
  medium: 'balanced',
  slow: 'quality'
}

// 占位：待 gpu-bench_2026-12-01 实测校准（NVENC p2/p3/p5/p7 的实际速度/质量曲线）。
const NVENC_PRESET: Record<Speed, string> = {
  veryfast: 'p2',
  fast: 'p3',
  medium: 'p5',
  slow: 'p7'
}

export interface GpuVideoArgsOptions {
  vendor: GpuVendor
  codec: GpuCodec
  /** 界面上的统一质量值（15~36），内部换算成各编码器的参数。 */
  crf: number
  bitDepth: BitDepth
  speed: Speed
  /** null / 0 表示不限制峰值码率 */
  maxrateMbps: number | null
}

function clampQp(value: number): number {
  return Math.max(0, Math.min(51, Math.round(value)))
}

function mbpsText(mbps: number): string {
  // 4.5 这类小数直接保留，整数不补 .0
  return Number.isInteger(mbps) ? String(mbps) : String(Number(mbps.toFixed(2)))
}

/**
 * 显卡视频编码参数。10bit 与 hvc1 规则：
 * - HEVC 10bit：-pix_fmt p010le -profile:v main10
 * - HEVC 8bit：-pix_fmt yuv420p（AMF 也接受 nv12，实测 p010le/yuv420p 都能用）
 * - H.264 只支持 8bit（normalizeParams 已强制，这里再兜一层）
 * - HEVC 统一打 hvc1，方便 Apple 生态识别
 *
 * 色彩参数不在这里，仍由 ffmpeg-cmd.ts 的 colorArgs 统一追加。
 */
export function gpuVideoArgs(options: GpuVideoArgsOptions): string[] {
  const { vendor, crf, speed } = options
  const codec = options.codec
  const tenBit = codec === 'hevc' && options.bitDepth === '10bit'
  const encoder = gpuEncoderName(vendor, codec)
  const args: string[] = ['-c:v', encoder, '-pix_fmt', tenBit ? 'p010le' : 'yuv420p']
  if (tenBit) args.push('-profile:v', 'main10')

  const maxrate = options.maxrateMbps != null && options.maxrateMbps > 0 ? options.maxrateMbps : null

  if (vendor === 'amd') {
    args.push('-quality', AMD_QUALITY[speed])
    // AMD 增强选项预留位：实测后可在这里补 -vbaq 1 / -preencode 1 等。
    if (maxrate != null) {
      // 占位：待 gpu-bench_2026-12-01 实测校准。
      // 本机实测：AMF 的 qvbr / vbr_peak 只给 maxrate 时并不会真正限速
      // （同一 5 秒片段仍出 ~20Mbps），必须同时给 -b:v 目标码率才落回 5Mbps 左右；
      // qvbr 在该驱动上还会 Init 报错（error 10），所以限速统一走 vbr_peak + -b:v。
      args.push(
        '-rc',
        'vbr_peak',
        '-b:v',
        `${mbpsText(maxrate)}M`,
        '-maxrate',
        `${mbpsText(maxrate)}M`,
        '-bufsize',
        `${mbpsText(maxrate * 2)}M`
      )
    } else {
      // 占位：待 gpu-bench_2026-12-01 实测校准。
      args.push('-rc', 'cqp', '-qp_i', String(clampQp(crf - 2)), '-qp_p', String(clampQp(crf)))
    }
  } else {
    // 占位：待 gpu-bench_2026-12-01 实测校准（preset / cq / AQ 组合）。
    args.push('-preset', NVENC_PRESET[speed], '-tune', 'hq')
    args.push('-rc', 'vbr', '-cq', String(Math.round(crf)), '-b:v', '0')
    args.push('-spatial-aq', '1', '-temporal-aq', '1')
    if (maxrate != null) {
      args.push(
        '-maxrate',
        `${mbpsText(maxrate)}M`,
        '-bufsize',
        `${mbpsText(maxrate * 2)}M`
      )
    }
  }

  if (codec === 'hevc') args.push('-tag:v', 'hvc1')
  return args
}

/**
 * 同质量下显卡成品体积相对 x265/x264 的倍率，给公式粗估用。
 * 占位：待 gpu-bench_2026-12-01 实测校准（当前按经验值，实测后再按厂商细分）。
 */
export const GPU_SIZE_RATIO: Record<GpuCodec, number> = {
  hevc: 1.35,
  h264: 1.15
}

export function gpuSizeRatioForEncoder(encoder: Encoder): number {
  const codec = gpuCodecOfEncoder(encoder)
  return codec ? GPU_SIZE_RATIO[codec] : 1
}

export interface GpuPresetOverride {
  encoder: Extract<Encoder, 'gpu_hevc' | 'gpu_h264'>
  crf: number
  bit_depth: BitDepth
  speed: Speed
  maxrate_enabled: boolean
  maxrate_mbps: number
  audio?: AudioMode
  /** 预设卡片角标（可配置的占位文案） */
  badge: string
  etaTag?: string
}

/**
 * 显卡模式下的预设推荐值。archive 是 copy，不受影响，所以不在这里配置。
 * 占位：待 gpu-bench_2026-12-01 实测校准（AMD 的 crf / 限速会按实测调整）。
 */
export const GPU_PRESET_OVERRIDES: Record<GpuVendor, Record<string, GpuPresetOverride>> = {
  nvidia: {
    daily: {
      encoder: 'gpu_hevc',
      crf: 30,
      bit_depth: '10bit',
      speed: 'medium',
      maxrate_enabled: false,
      maxrate_mbps: 5,
      badge: '省约 45%'
    },
    wechat: {
      encoder: 'gpu_h264',
      crf: 24,
      bit_depth: '8bit',
      speed: 'medium',
      maxrate_enabled: true,
      maxrate_mbps: 5,
      audio: 'aac128',
      badge: '省约 80%'
    }
  },
  amd: {
    daily: {
      encoder: 'gpu_hevc',
      crf: 30,
      bit_depth: '10bit',
      speed: 'medium',
      maxrate_enabled: false,
      maxrate_mbps: 5,
      badge: '省约 45%'
    },
    wechat: {
      encoder: 'gpu_h264',
      crf: 24,
      bit_depth: '8bit',
      speed: 'medium',
      maxrate_enabled: true,
      maxrate_mbps: 5,
      audio: 'aac128',
      badge: '省约 80%'
    }
  }
}

export function gpuPresetOverride(
  vendor: GpuVendor,
  presetId: string
): GpuPresetOverride | null {
  return GPU_PRESET_OVERRIDES[vendor]?.[presetId] ?? null
}

/** 把显卡推荐值合进 CPU 预设参数；archive（copy）等没有推荐的预设原样返回。 */
export function gpuParamsForPreset(
  base: CompressParams,
  vendor: GpuVendor,
  presetId: string
): CompressParams {
  const override = gpuPresetOverride(vendor, presetId)
  if (!override) return { ...base }
  return {
    ...base,
    encoder: override.encoder,
    bit_depth: override.bit_depth,
    crf: override.crf,
    speed: override.speed,
    maxrate_enabled: override.maxrate_enabled,
    maxrate_mbps: override.maxrate_mbps,
    ...(override.audio ? { audio: override.audio } : {})
  }
}

/**
 * 预设卡片第二行参数小字（显卡版）：
 * 「AMD AMF H.265 10bit · CRF 30 · 音频直通」。
 */
export function gpuPresetSummary(vendor: GpuVendor, params: CompressParams): string {
  if (params.encoder === 'copy') return '无损直通 · 无需编码，与显卡无关'
  const codec = gpuCodecOfEncoder(params.encoder)
  if (!codec) return ''
  const parts: string[] = [
    `${gpuCodecProductName(vendor)} ${gpuCodecLabel(codec)} ${params.bit_depth}`,
    `CRF ${params.crf}`
  ]
  if (params.maxrate_enabled) parts.push(`限速 ${params.maxrate_mbps}M`)
  if (params.fps === 'half') parts.push('帧率减半')
  else if (params.fps !== 'source') parts.push(`${params.fps}fps`)
  if (params.resolution !== 'source') parts.push(`上限 ${params.resolution}`)
  parts.push(params.audio === 'copy' ? '音频直通' : params.audio.toUpperCase())
  return parts.join(' · ')
}

/** 显卡状态徽章/说明里可用的编码器清单文字。 */
export function gpuEncoderList(vendor: GpuVendor): string {
  const names = GPU_ENCODER_NAMES[vendor]
  return `${names.hevc} / ${names.h264}`
}
