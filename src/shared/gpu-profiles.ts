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
 * 参数依据：2026-12-01《GPU 压制对比实测》（outputs\视频素材管理\GPU压制对比实测_2026-12-01.md，
 * 本机 AMD RX 9070 XT / RDNA4；NVIDIA 未实测，按报告推导值）。
 * 核心结论：CRF 仍表示「等同 x265 CRF 的画质」，内部换算 AMF QP = CRF + 7、NVENC CQ = CRF + 5；
 * 同画质下 AMF 体积与 x265 基本持平（倍率见 GPU_SIZE_RATIO_TABLE），速度约 9 倍。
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
// AMD 实测（报告 5.4 节）：speed 1.0x / balanced 1.0x / quality 1.5x / high_quality 3.6x，
// 同 QP 下 balanced 为基准，quality 多 0.6~1.7 分、high_quality 多 1.2~2.4 分。
// 所以 fast 给 balanced（默认最优性价比），veryfast 才降到 speed。
const AMD_QUALITY: Record<Speed, string> = {
  veryfast: 'speed',
  fast: 'balanced',
  medium: 'quality',
  slow: 'high_quality'
}

// NVENC p1 最快 → p7 最慢最好。报告（未实测）推荐日常档 p6 + multipass qres，故 medium → p6。
const NVENC_PRESET: Record<Speed, string> = {
  veryfast: 'p1',
  fast: 'p3',
  medium: 'p6',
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

/**
 * x265 CRF → AMF QP（P 帧）。实测中位表：CRF22→29、24→31、26→33、28→35、30→37、32→39，
 * 即 QP ≈ CRF + 7；I 帧比 P 帧小 2。别直接拿 CRF 当 QP 用，体积会差约 4 倍。
 */
export function amfQpFromCrf(crf: number): { i: number; p: number } {
  const p = clampQp(crf + 7)
  return { i: clampQp(p - 2), p }
}

/** x265 CRF → NVENC CQ：社区 VMAF 对齐得出的偏移约 +5（未在本机实测）。 */
export function nvencCqFromCrf(crf: number): number {
  return clampQp(crf + 5)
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
    // AMD 增强选项：2026-12-01 实测结论是不要加 vbaq（CQP 下被驱动静默禁用）、
    // 不要用 preanalysis / usage=high_quality（error 4），qvbr 在该驱动上 HEVC 10bit Init 直接失败（error 10）。
    if (maxrate != null) {
      // 本机实测：AMF 的 vbr_peak 只给 maxrate 时并不会真正限速（同一 5 秒片段仍出 ~20Mbps），
      // 必须同时给 -b:v 目标码率才落回 5Mbps 左右（微信档实测体积为 x264 的 1.057x）。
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
      const qp = amfQpFromCrf(crf)
      args.push('-rc', 'cqp', '-qp_i', String(qp.i), '-qp_p', String(qp.p))
    }
  } else {
    // 按实测报告 7.2 节的 NVENC 推导参数；本机没有 N 卡，未实测。
    // 有意不加 -bf 3 -b_ref_mode middle：那需要 Turing 及以上，老卡会直接报错，
    // 拿到 N 卡实测后再按代际开启。
    args.push('-preset', NVENC_PRESET[speed], '-tune', 'hq')
    args.push('-rc', 'vbr', '-cq', String(nvencCqFromCrf(crf)), '-b:v', '0')
    args.push('-spatial-aq', '1', '-aq-strength', '8', '-rc-lookahead', '32')
    if (maxrate == null) args.push('-multipass', speed === 'slow' ? 'fullres' : 'qres')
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
 * 同画质（同 VMAF）下 AMF 成品体积 ÷ x265 成品体积的倍率，按 x265 CRF 查表插值。
 * 数据来自 2026-12-01 实测报告 6.2 节（AMD；NVIDIA 未实测，预期比 AMF 再小 0~5%，暂按同表）。
 * 注意这是「同画质」倍率，不是「同 QP」倍率。
 */
export const GPU_SIZE_RATIO_TABLE: ReadonlyArray<readonly [number, number]> = [
  [22, 0.847],
  [24, 0.895],
  [26, 0.929],
  [28, 0.988],
  [30, 1.047],
  [32, 1.077]
]

/** H.264 微信档实测 1.057x（x264 CRF23 + 5M 对照），不做 CRF 映射（报告 4.1 节：差 8 档无统一解）。 */
export const GPU_H264_SIZE_RATIO = 1.057

export function hevcAmfSizeRatio(crf: number): number {
  const table = GPU_SIZE_RATIO_TABLE
  const v = Number.isFinite(crf) ? crf : 28
  const first = table[0]
  const last = table[table.length - 1]
  if (v <= first[0]) {
    const slope = (table[1][1] - first[1]) / (table[1][0] - first[0])
    return Math.max(0.75, first[1] + slope * (v - first[0]))
  }
  for (let i = 1; i < table.length; i++) {
    if (v <= table[i][0]) {
      const [x0, y0] = table[i - 1]
      const [x1, y1] = table[i]
      return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0)
    }
  }
  const prev = table[table.length - 2]
  const slope = (last[1] - prev[1]) / (last[0] - prev[0])
  return Math.min(1.2, last[1] + slope * (v - last[0]))
}

export function gpuSizeRatioForEncoder(encoder: Encoder, crf: number): number {
  const codec = gpuCodecOfEncoder(encoder)
  if (!codec) return 1
  return codec === 'h264' ? GPU_H264_SIZE_RATIO : hevcAmfSizeRatio(crf)
}

export interface GpuPresetOverride {
  encoder: Extract<Encoder, 'gpu_hevc' | 'gpu_h264'>
  crf: number
  bit_depth: BitDepth
  speed: Speed
  maxrate_enabled: boolean
  maxrate_mbps: number
  audio?: AudioMode
  /** 预设卡片角标文案（显卡模式专用） */
  badge: string
  etaTag?: string
}

/**
 * 显卡模式下的预设推荐值。archive 是 copy，不受影响，所以不在这里配置。
 * CRF 沿用 CPU 档的画质目标（日常 28 / 微信 24），内部换算成 QP / CQ；
 * 日常档默认 balanced（fast），体积与 x265 持平、速度约 9 倍。
 * 微信档的 GPU 版 h264 与 x264 互有胜负（报告第 0 节），保留为可选并在说明里提示。
 * 不做显卡高画质档（用户 2026-12-01 决定）。
 */
export const GPU_PRESET_OVERRIDES: Record<GpuVendor, Record<string, GpuPresetOverride>> = {
  nvidia: {
    daily: {
      encoder: 'gpu_hevc',
      crf: 28,
      bit_depth: '10bit',
      speed: 'medium',
      maxrate_enabled: false,
      maxrate_mbps: 5,
      badge: '省约 62%'
    },
    wechat: {
      encoder: 'gpu_h264',
      crf: 24,
      bit_depth: '8bit',
      speed: 'medium',
      maxrate_enabled: true,
      maxrate_mbps: 5,
      audio: 'aac128',
      badge: '省约 85%'
    }
  },
  amd: {
    daily: {
      encoder: 'gpu_hevc',
      crf: 28,
      bit_depth: '10bit',
      speed: 'fast',
      maxrate_enabled: false,
      maxrate_mbps: 5,
      badge: '省约 62%'
    },
    wechat: {
      encoder: 'gpu_h264',
      crf: 24,
      bit_depth: '8bit',
      speed: 'medium',
      maxrate_enabled: true,
      maxrate_mbps: 5,
      audio: 'aac128',
      badge: '省约 85%'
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
