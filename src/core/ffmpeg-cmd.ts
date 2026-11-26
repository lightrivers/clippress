import path from 'node:path'
import type { CompressParams } from '../shared/types'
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

export function buildCompressCommand(options: {
  src: string
  tempOut: string
  probe: MediaProbe
  params: CompressParams
  dateMs: number | null
  tools?: ToolPaths
}): string[] {
  const tools = options.tools ?? DEFAULT_TOOLS
  const p = normalizeParams(options.params)
  const probe = options.probe
  if (!probe.video) throw new Error('源文件没有可用的视频流')
  const ext = path.extname(options.tempOut).toLowerCase()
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
    options.src,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?'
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
    if (p.encoder === 'libx264') {
      cmd.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
      cmd.push('-preset', p.speed, '-crf', String(p.crf))
    } else {
      const pixFmt = p.bit_depth === '10bit' ? 'yuv420p10le' : 'yuv420p'
      cmd.push('-c:v', 'libx265', '-pix_fmt', pixFmt)
      cmd.push('-preset', p.speed, '-crf', String(p.crf))
      const profile = p.bit_depth === '10bit' ? 'main10' : 'main'
      cmd.push('-x265-params', `profile=${profile}:aq-mode=3`)
      cmd.push('-tag:v', 'hvc1')
    }
    if (p.maxrate_enabled) {
      const mbps = p.maxrate_mbps
      cmd.push('-maxrate', `${mbps}M`, '-bufsize', `${mbps * 2}M`)
    }
    const fpsFrac = fpsOutputFraction(probe, p.fps)
    if (fpsFrac) cmd.push('-r', fractionText(fpsFrac))
    if (p.resolution !== 'source') {
      const width = p.resolution === '1080p' ? 1920 : 1280
      cmd.push('-vf', `scale='min(${width},iw)':-2:flags=lanczos`)
    }
    cmd.push(...colorArgs(probe))
    if (p.audio === 'copy') cmd.push('-c:a', 'copy')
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
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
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
