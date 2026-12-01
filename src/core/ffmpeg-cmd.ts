import path from 'node:path'
import type { CompressParams } from '../shared/types'
import {
  gpuCodecLabel,
  gpuCodecOfEncoder,
  gpuVideoArgs,
  type GpuCodec
} from '../shared/gpu-profiles'
import { formatAppleTag, formatUtcTag } from './dates'
import { fractionText, reduceFraction, type MediaProbe } from './probe'
import { normalizeParams, RECOVER_EXTS } from './presets'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export function metadataArgs(dateMs: number, audioCount: number): string[] {
  const utcTag = formatUtcTag(dateMs)
  const appleTag = formatAppleTag(dateMs)
  const args = [
    '-metadata',
    `creation_time=${utcTag}`,
    '-metadata',
    `com.apple.quicktime.creationdate=${appleTag}`,
    '-metadata:s:v:0',
    `creation_time=${utcTag}`
  ]
  if (audioCount > 0) args.push('-metadata:s:a:0', `creation_time=${utcTag}`)
  return args
}

/**
 * 秒数转 ffmpeg 参数文本：最多 6 位小数并去掉尾零（关键帧时间戳来自 ffprobe，精确到微秒）。
 * 例：10.3 → "10.3"；10.126783 → "10.126783"；5 → "5"。
 */
export function formatSecondsArg(seconds: number): string {
  if (!Number.isFinite(seconds)) throw new Error('时间参数必须是数字')
  const fixed = seconds.toFixed(6)
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed
}

/**
 * 「风景无损」那套流剥离的核心：只映射首条视频主轨 + 音频。
 * `0:v:0` 天然排除 attached_pic 封面与其余视频流；显式 `-map` 也排除 djmd / dbgi / tmcd 等 data 流，
 * 不会像 `-map 0` 那样把大疆的陀螺仪/调试数据一起搬进成品。
 * 压制/重封装只要首条音轨（audio='first'）；裁剪是存档件，保留全部音轨（audio='all'）。
 */
export function essenceMapArgs(audio: 'first' | 'all' = 'first'): string[] {
  return ['-map', '0:v:0', '-map', audio === 'all' ? '0:a?' : '0:a:0?']
}

export function isNon709(probe: MediaProbe): boolean {
  const joined = `${probe.colorPrimaries} ${probe.colorTransfer} ${probe.colorSpace}`.toLowerCase()
  if (!joined.trim()) return false
  return ['2020', '2100', 'smpte2084', 'arib-std-b67', 'hlg', 'pq'].some((bit) =>
    joined.includes(bit)
  )
}

export function colorArgs(probe: MediaProbe): string[] {
  if (isNon709(probe)) {
    const args: string[] = []
    if (probe.colorPrimaries) args.push('-color_primaries', probe.colorPrimaries)
    if (probe.colorTransfer) args.push('-color_trc', probe.colorTransfer)
    if (probe.colorSpace) args.push('-colorspace', probe.colorSpace)
    if (probe.colorRange) args.push('-color_range', probe.colorRange)
    return args
  }
  return [
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-color_range',
    'tv'
  ]
}

export function fpsOutputFraction(
  probe: MediaProbe,
  mode: string
): { num: number; den: number } | null {
  if (mode === 'source') return null
  if (mode === 'half') {
    const fr = probe.fpsFraction
    if (fr && fr.num > 0 && fr.num / fr.den >= 45) {
      return reduceFraction(fr.num, fr.den * 2)
    }
    return null
  }
  const n = Number(mode)
  return Number.isFinite(n) && n > 0 ? { num: n, den: 1 } : null
}

/**
 * 显卡解码参数（放在 -i 之前）：4K HEVC 原片用 CPU 解码是压制/试压的最大瓶颈，
 * 交给显卡解码后同样片段耗时减半，解码出的画面再回到内存给 x265/x264 编码，成品一致。
 * 显卡不支持该格式时 ffmpeg 会自动退回软件解码；真失败时调用方会去掉它重试一次。
 */
export function hwDecodeArgs(platform: string = process.platform): string[] {
  if (platform === 'win32') return ['-hwaccel', 'd3d11va']
  if (platform === 'darwin') return ['-hwaccel', 'videotoolbox']
  return []
}

/** 试压输出裸码流时的容器格式：与编码器对应。 */
export function rawCodecFormat(encoder: CompressParams['encoder']): 'h264' | 'hevc' {
  return encoder === 'libx264' || encoder === 'gpu_h264' ? 'h264' : 'hevc'
}

/** 显卡编码缺少厂商信息时的统一中文错误（绝不静默退回 CPU）。 */
function requireGpuVendor(tools: ToolPaths, codec: GpuCodec): 'nvidia' | 'amd' {
  if (!tools.gpuVendor) {
    throw new Error(
      `未检测到可用的显卡编码器，无法使用 ${gpuCodecLabel(codec)} 显卡编码；` +
        '请在「高级参数」里改用 CPU 编码'
    )
  }
  return tools.gpuVendor
}

/** 视频编码参数（编码器 / 限速 / 帧率 / 缩放 / 色彩），压制与抽样试压共用，保证两边一致。 */
export function videoEncodeArgs(
  p: CompressParams,
  probe: MediaProbe,
  tools: ToolPaths = DEFAULT_TOOLS
): string[] {
  const args: string[] = []
  const gpuCodec = gpuCodecOfEncoder(p.encoder)
  if (gpuCodec) {
    const vendor = requireGpuVendor(tools, gpuCodec)
    args.push(
      ...gpuVideoArgs({
        vendor,
        codec: gpuCodec,
        crf: p.crf,
        bitDepth: p.bit_depth,
        speed: p.speed,
        maxrateMbps: p.maxrate_enabled ? p.maxrate_mbps : null
      })
    )
  } else if (p.encoder === 'libx264') {
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
    args.push('-preset', p.speed, '-crf', String(p.crf))
  } else {
    const pixFmt = p.bit_depth === '10bit' ? 'yuv420p10le' : 'yuv420p'
    args.push('-c:v', 'libx265', '-pix_fmt', pixFmt)
    args.push('-preset', p.speed, '-crf', String(p.crf))
    const profile = p.bit_depth === '10bit' ? 'main10' : 'main'
    args.push('-x265-params', `profile=${profile}:aq-mode=3`)
    args.push('-tag:v', 'hvc1')
  }
  // 显卡编码的限速已经写进 gpuVideoArgs，避免重复追加
  if (p.maxrate_enabled && !gpuCodec) {
    const mbps = p.maxrate_mbps
    args.push('-maxrate', `${mbps}M`, '-bufsize', `${mbps * 2}M`)
  }
  const fpsFrac = fpsOutputFraction(probe, p.fps)
  if (fpsFrac) args.push('-r', fractionText(fpsFrac))
  if (p.resolution !== 'source') {
    const width = p.resolution === '1080p' ? 1920 : 1280
    args.push('-vf', `scale='min(${width},iw)':-2:flags=lanczos`)
  }
  args.push(...colorArgs(probe))
  return args
}

/** 抽样试压：从 startSec 起截 seconds 秒只压视频，输出裸码流，用于按实际码率外推成品体积。 */
export function buildSampleCommand(options: {
  src: string
  out: string
  startSec: number
  seconds: number
  probe: MediaProbe
  params: CompressParams
  tools?: ToolPaths
  hwDecode?: boolean
}): string[] {
  const tools = options.tools ?? DEFAULT_TOOLS
  const p = normalizeParams(options.params)
  if (!options.probe.video) throw new Error('源文件没有可用的视频流')
  if (p.encoder === 'copy') throw new Error('无损直通不需要试压')
  const hw = options.hwDecode ? hwDecodeArgs() : []
  return [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    ...hw,
    '-ss',
    options.startSec.toFixed(3),
    '-t',
    options.seconds.toFixed(3),
    '-i',
    options.src,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    ...videoEncodeArgs(p, options.probe, tools),
    '-f',
    rawCodecFormat(p.encoder),
    // 试压也要报进度：没有这一行，runFfmpegProgress 收不到任何 out_time，界面进度条一直是 0%
    '-progress',
    'pipe:1',
    '-nostats',
    options.out
  ]
}

export function buildCompressCommand(options: {
  src: string
  tempOut: string
  probe: MediaProbe
  params: CompressParams
  dateMs: number | null
  tools?: ToolPaths
  hwDecode?: boolean
}): string[] {
  const tools = options.tools ?? DEFAULT_TOOLS
  const p = normalizeParams(options.params)
  const probe = options.probe
  if (!probe.video) throw new Error('源文件没有可用的视频流')
  const ext = path.extname(options.tempOut).toLowerCase()
  const hw = options.hwDecode && p.encoder !== 'copy' ? hwDecodeArgs() : []
  const cmd = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-stats_period',
    '0.2',
    ...hw,
    '-i',
    options.src,
    ...essenceMapArgs('first')
  ]

  if (p.preserve_metadata) {
    cmd.push('-map_metadata', '0')
    if (options.dateMs != null) cmd.push(...metadataArgs(options.dateMs, probe.audios.length))
  } else {
    cmd.push('-map_metadata', '-1')
  }

  if (p.encoder === 'copy') {
    cmd.push('-c', 'copy')
    if (probe.isHevc) cmd.push('-tag:v', 'hvc1')
  } else {
    cmd.push(...videoEncodeArgs(p, probe, tools))
    if (p.audio === 'none') cmd.push('-an')
    else if (p.audio === 'copy') cmd.push('-c:a', 'copy')
    else if (p.audio === 'aac192') cmd.push('-c:a', 'aac', '-b:a', '192k')
    else cmd.push('-c:a', 'aac', '-b:a', '128k')
  }

  if (['.mp4', '.mov', '.m4v'].includes(ext)) {
    cmd.push('-write_tmcd', '0', '-movflags', '+faststart+use_metadata_tags')
  }
  cmd.push('-progress', 'pipe:1', '-nostats', options.tempOut)
  return cmd
}

export function buildRemuxCommand(options: {
  target: string
  tempOut: string
  probe: MediaProbe
  dateMs: number
  tools?: ToolPaths
}): string[] {
  const tools = options.tools ?? DEFAULT_TOOLS
  const probe = options.probe
  if (!probe.video) throw new Error('成品没有可用的视频流，无法重封装')
  const ext = path.extname(options.tempOut).toLowerCase()
  if (!RECOVER_EXTS.has(ext)) throw new Error('只对 MP4 / MOV / M4V 做无损重封装')
  const cmd = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-stats_period',
    '0.2',
    '-i',
    options.target,
    ...essenceMapArgs('first'),
    '-c',
    'copy'
  ]
  if (probe.isHevc) cmd.push('-tag:v', 'hvc1')
  cmd.push('-map_metadata', '0')
  cmd.push(...metadataArgs(options.dateMs, probe.audios.length))
  cmd.push('-write_tmcd', '0', '-movflags', '+faststart+use_metadata_tags')
  cmd.push('-progress', 'pipe:1', '-nostats', options.tempOut)
  return cmd
}

/**
 * 关键帧对齐的无损裁剪：`-ss` 必须在 `-i` 之前（输入端快速定位），`-t` 是输出时长。
 *
 * 三个易踩的坑：
 * 1. `-ss` 只放输入端：放输出端要解码整段再丢，4K 素材会慢一个数量级；
 * 2. `-t` 用「出点 − 吸附后的入点」：若用「出点 − 用户原入点」，ffmpeg 实际会回退到前一个关键帧，
 *    成品末尾就整体前移，时长也不对；
 * 3. `-avoid_negative_ts make_zero`（配 `-muxpreload 0 -muxdelay 0`）：输入端 `-ss` 会把
 *    回退到关键帧的那一小段变成负时间戳（实测 5.305s 的成品首包 pts=-0.3003），
 *    平移到 0 起才是手机/群晖都能直接拖动的干净文件。
 */
export function buildTrimCommand(options: {
  src: string
  tempOut: string
  probe: MediaProbe
  /** 吸附后的入点（秒） */
  startSec: number
  /** 用户选的出点（秒） */
  endSec: number
  /** 传了就把三层日期写成这个时间；默认 null，靠 -map_metadata 0 原样保留源标签 */
  dateMs?: number | null
  /** 默认 true：保留容器与流级元数据 */
  preserveMetadata?: boolean
  tools?: ToolPaths
}): string[] {
  const tools = options.tools ?? DEFAULT_TOOLS
  const probe = options.probe
  if (!probe.video) throw new Error('源文件没有可用的视频流')
  if (!Number.isFinite(options.startSec) || !Number.isFinite(options.endSec)) {
    throw new Error('入点/出点必须是数字')
  }
  const start = Math.max(0, options.startSec)
  const duration = options.endSec - start
  if (!(duration > 0)) throw new Error('出点必须大于吸附后的入点')
  const ext = path.extname(options.tempOut).toLowerCase()
  const mp4 = ['.mp4', '.mov', '.m4v'].includes(ext)
  const preserve = options.preserveMetadata !== false
  const cmd = [
    tools.ffmpeg,
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-stats_period',
    '0.2',
    '-ss',
    formatSecondsArg(start),
    '-i',
    options.src,
    '-t',
    formatSecondsArg(duration),
    ...essenceMapArgs('all'),
    '-c',
    'copy'
  ]
  if (preserve) {
    cmd.push('-map_metadata', '0')
    if (options.dateMs != null) cmd.push(...metadataArgs(options.dateMs, probe.audios.length))
  } else {
    cmd.push('-map_metadata', '-1')
  }
  if (probe.isHevc && mp4) cmd.push('-tag:v', 'hvc1')
  cmd.push('-avoid_negative_ts', 'make_zero', '-muxpreload', '0', '-muxdelay', '0')
  if (mp4) cmd.push('-write_tmcd', '0', '-movflags', '+faststart+use_metadata_tags')
  cmd.push('-progress', 'pipe:1', '-nostats', options.tempOut)
  return cmd
}
