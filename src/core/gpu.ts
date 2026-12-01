import type { GpuInfo } from '../shared/types'
import { runCapture, type CaptureResult } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

/**
 * 显卡编码可用性检测：每个编码器单独跑一次「3 帧黑场」极小测试编码，
 * 互不影响，单项失败只代表该项不可用。全部并行，总耗时约等于最慢的一项。
 *
 * 注意分辨率用 640x360 而不是更小的 320x240：
 * 本机实测 AMD AMF 的 HEVC 编码器在 320x240 下 Init 直接报错（error 5），
 * 640x360 及以上才正常，用太小的尺寸会把可用的 AMD 显卡误判成不可用。
 */
const TEST_WIDTH = 640
const TEST_HEIGHT = 360
const DEFAULT_TIMEOUT_MS = 15_000

interface EncoderCheck {
  vendor: 'nvidia' | 'amd'
  codec: 'hevc' | 'h264'
  encoder: string
  tenBit: boolean
}

const CHECKS: EncoderCheck[] = [
  { vendor: 'nvidia', codec: 'hevc', encoder: 'hevc_nvenc', tenBit: false },
  { vendor: 'nvidia', codec: 'hevc', encoder: 'hevc_nvenc', tenBit: true },
  { vendor: 'nvidia', codec: 'h264', encoder: 'h264_nvenc', tenBit: false },
  { vendor: 'amd', codec: 'hevc', encoder: 'hevc_amf', tenBit: false },
  { vendor: 'amd', codec: 'hevc', encoder: 'hevc_amf', tenBit: true },
  { vendor: 'amd', codec: 'h264', encoder: 'h264_amf', tenBit: false }
]

export type GpuRunner = (cmd: string[], timeoutMs?: number) => Promise<CaptureResult>

export interface GpuDetectOptions {
  /** 便于测试；默认 process.platform */
  platform?: string
  /** 单项超时，默认 15 秒 */
  timeoutMs?: number
  /** 便于测试注入 runCapture */
  run?: GpuRunner
}

export function gpuTestArgs(tools: ToolPaths, check: EncoderCheck): string[] {
  const args = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=black:s=${TEST_WIDTH}x${TEST_HEIGHT}:r=30`,
    '-frames:v',
    '3',
    '-c:v',
    check.encoder
  ]
  if (check.tenBit) args.push('-pix_fmt', 'p010le', '-profile:v', 'main10')
  args.push('-f', 'null', '-')
  return args
}

function emptyGpu(label: string): GpuInfo {
  return { vendor: null, hevc: false, hevc10: false, h264: false, label }
}

function labelFor(vendor: 'nvidia' | 'amd', hevc: boolean, hevc10: boolean): string {
  const name = vendor === 'amd' ? 'AMD' : 'NVIDIA'
  if (!hevc) return `显卡 ${name} · 仅 H.264`
  return hevc10 ? `显卡 ${name} · HEVC 10bit` : `显卡 ${name} · HEVC 8bit`
}

/**
 * 检测可用显卡编码器并给出推荐厂商。NVIDIA 与 AMD 同时可用时优先 NVIDIA。
 * macOS / Linux 暂不接入显卡编码，直接返回 vendor=null（不跑测试，省启动时间）。
 */
export async function detectGpuEncoders(
  tools: ToolPaths = DEFAULT_TOOLS,
  options: GpuDetectOptions = {}
): Promise<GpuInfo> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return emptyGpu('当前系统暂不支持显卡编码')
  }
  const run = options.run ?? runCapture
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const outcomes = await Promise.all(
    CHECKS.map(async (check) => {
      try {
        const result = await run(gpuTestArgs(tools, check), timeoutMs)
        return result.code === 0
      } catch {
        // 启动失败、超时、进程被杀都只算这一项不可用
        return false
      }
    })
  )

  const indexOf = (vendor: 'nvidia' | 'amd', codec: 'hevc' | 'h264', tenBit = false): number =>
    CHECKS.findIndex((c) => c.vendor === vendor && c.codec === codec && c.tenBit === tenBit)

  const nvidiaHevc = outcomes[indexOf('nvidia', 'hevc')]
  const nvidiaHevc10 = outcomes[indexOf('nvidia', 'hevc', true)]
  const nvidiaH264 = outcomes[indexOf('nvidia', 'h264')]
  const amdHevc = outcomes[indexOf('amd', 'hevc')]
  const amdHevc10 = outcomes[indexOf('amd', 'hevc', true)]
  const amdH264 = outcomes[indexOf('amd', 'h264')]

  const nvidiaUsable = nvidiaHevc || nvidiaH264
  const amdUsable = amdHevc || amdH264
  if (!nvidiaUsable && !amdUsable) {
    return emptyGpu('无显卡编码')
  }
  const vendor: 'nvidia' | 'amd' = nvidiaUsable ? 'nvidia' : 'amd'
  const hevc = vendor === 'nvidia' ? nvidiaHevc : amdHevc
  const hevc10 = hevc && (vendor === 'nvidia' ? nvidiaHevc10 : amdHevc10)
  const h264 = vendor === 'nvidia' ? nvidiaH264 : amdH264
  return {
    vendor,
    hevc,
    hevc10,
    h264,
    label: labelFor(vendor, hevc, hevc10)
  }
}
