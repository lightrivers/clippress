import fs from 'node:fs'
import path from 'node:path'
import type {
  AudioMode,
  BitDepth,
  CompressParams,
  Encoder,
  FpsMode,
  Preset,
  PresetFile,
  ResolutionMode,
  Speed
} from '../shared/types'
import type { MediaProbe } from './probe'

export const FALLBACK_HOST_SUBDIR = '_output'
export const FALLBACK_SUFFIX = '_REC'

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

const DAILY_PARAMS: CompressParams = {
  encoder: 'libx265',
  bit_depth: '10bit',
  crf: 28,
  maxrate_enabled: false,
  maxrate_mbps: 5,
  speed: 'medium',
  fps: 'source',
  resolution: 'source',
  audio: 'copy',
  preserve_metadata: true,
  anti_reencode: true
}

const ARCHIVE_PARAMS: CompressParams = {
  encoder: 'copy',
  bit_depth: '10bit',
  crf: 28,
  maxrate_enabled: false,
  maxrate_mbps: 5,
  speed: 'medium',
  fps: 'source',
  resolution: 'source',
  audio: 'copy',
  preserve_metadata: true,
  anti_reencode: false
}

const WECHAT_PARAMS: CompressParams = {
  encoder: 'libx264',
  bit_depth: '8bit',
  crf: 23,
  maxrate_enabled: true,
  maxrate_mbps: 5,
  speed: 'medium',
  fps: 'source',
  resolution: 'source',
  audio: 'aac128',
  preserve_metadata: true,
  anti_reencode: false
}

export const DEFAULT_PRESETS: Preset[] = [
  {
    id: 'daily',
    name: '日常记录·高压缩',
    suggest_subdir: '_output',
    suggest_suffix: '_REC',
    params: DAILY_PARAMS,
    ...STORY_META.daily
  },
  {
    id: 'archive',
    name: '风景原片·无损整理',
    suggest_subdir: '_无损整理',
    suggest_suffix: '_SCENIC',
    params: ARCHIVE_PARAMS,
    ...STORY_META.archive
  },
  {
    id: 'wechat',
    name: '微信/朋友圈·轻量分享',
    suggest_subdir: '_微信5M',
    suggest_suffix: '_WX',
    params: WECHAT_PARAMS,
    ...STORY_META.wechat
  }
]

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

export const SOURCE_EXTS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.mts',
  '.m2ts',
  '.ts',
  '.3gp',
  '.3g2',
  '.wmv',
  '.webm',
  '.flv'
])

export const RECOVER_EXTS = new Set(['.mp4', '.mov', '.m4v'])

export function clonePresets(presets: Preset[] = DEFAULT_PRESETS): Preset[] {
  return JSON.parse(JSON.stringify(presets)) as Preset[]
}

const encoderSet = new Set<Encoder>(['libx265', 'libx264', 'copy'])
const depthSet = new Set<BitDepth>(['10bit', '8bit'])
const speedSet = new Set<Speed>(['veryfast', 'fast', 'medium', 'slow'])
const fpsSet = new Set<FpsMode>(['source', 'half', '25', '30', '50', '60'])
const resSet = new Set<ResolutionMode>(['source', '1080p', '720p'])
const audioSet = new Set<AudioMode>(['copy', 'aac192', 'aac128'])

export function normalizeParams(raw: Partial<CompressParams> | null | undefined): CompressParams {
  const input = raw ?? {}
  const encoder: Encoder = encoderSet.has(input.encoder as Encoder)
    ? (input.encoder as Encoder)
    : 'libx265'
  let depth: BitDepth = depthSet.has(input.bit_depth as BitDepth)
    ? (input.bit_depth as BitDepth)
    : '10bit'
  if (encoder === 'libx264') depth = '8bit'
  const speed: Speed = speedSet.has(input.speed as Speed) ? (input.speed as Speed) : 'medium'
  const fps: FpsMode = fpsSet.has(input.fps as FpsMode) ? (input.fps as FpsMode) : 'source'
  const resolution: ResolutionMode = resSet.has(input.resolution as ResolutionMode)
    ? (input.resolution as ResolutionMode)
    : 'source'
  const audio: AudioMode = audioSet.has(input.audio as AudioMode)
    ? (input.audio as AudioMode)
    : 'copy'
  const rawCrf = Math.trunc(Number(input.crf))
  const crf = Number.isFinite(rawCrf) ? Math.max(15, Math.min(36, rawCrf)) : 28
  const rawMbps = Number(input.maxrate_mbps)
  const mbps = Number.isFinite(rawMbps) ? Math.max(0.1, Math.min(200, rawMbps)) : 5
  return {
    encoder,
    bit_depth: depth,
    crf,
    maxrate_enabled: Boolean(input.maxrate_enabled),
    maxrate_mbps: mbps,
    speed,
    fps,
    resolution,
    audio,
    preserve_metadata: input.preserve_metadata !== false,
    anti_reencode: Boolean(input.anti_reencode)
  }
}

export function loadPresetsFromFile(
  filePath: string
): { presets: Preset[]; repaired: boolean } {
  if (fs.existsSync(filePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as
        | PresetFile
        | Preset[]
      const list = Array.isArray(data) ? data : data.presets
      if (!Array.isArray(list) || list.length === 0) throw new Error('presets 不是非空列表')
      const known = new Map(DEFAULT_PRESETS.map((p) => [p.id, p]))
      const cleaned: Preset[] = []
      const seen = new Set<string>()
      list.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object') return
        let id = String((entry as Preset).id || `custom${idx + 1}`)
        if (seen.has(id)) id = `${id}_${idx + 1}`
        seen.add(id)
        const fallback = known.get(id) ?? DEFAULT_PRESETS[Math.min(idx, 2)]
        const name = String((entry as Preset).name || fallback.name)
        const params = normalizeParams(((entry as Preset).params ?? fallback.params) as CompressParams)
        cleaned.push({
          id,
          name,
          suggest_subdir: String(
            (entry as Preset).suggest_subdir ?? fallback.suggest_subdir ?? FALLBACK_HOST_SUBDIR
          ),
          suggest_suffix: String(
            (entry as Preset).suggest_suffix ?? fallback.suggest_suffix ?? FALLBACK_SUFFIX
          ),
          params,
          ...(STORY_META[id] ?? {})
        })
      })
      for (const spec of DEFAULT_PRESETS) {
        if (!seen.has(spec.id)) cleaned.push(JSON.parse(JSON.stringify(spec)) as Preset)
      }
      if (cleaned.length) return { presets: cleaned, repaired: false }
    } catch {
      try {
        const backup = `${filePath}.bad.${new Date()
          .toISOString()
          .replace(/[-:T]/g, '')
          .slice(0, 15)}.json`
        fs.renameSync(filePath, backup)
      } catch {
        /* ignore */
      }
    }
  }
  return { presets: clonePresets(), repaired: true }
}

export function savePresetsToFile(filePath: string, presets: Preset[]): void {
  const payload: PresetFile = { version: 1, presets }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8')
  fs.renameSync(tmp, filePath)
}

export function sanitizeSuffix(suffix: string): string {
  return String(suffix || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '')
    .trim()
}

export function validateSubdir(raw: string): string {
  const sub = String(raw || '').trim().replace(/^[\\/]+|[\\/]+$/g, '')
  if (!sub || sub === '.' || sub === '..') {
    throw new Error('请输入输出子目录名（例如 _output）')
  }
  if (sub.includes(':') || path.isAbsolute(sub) || sub.split(/[\\/]+/).includes('..')) {
    throw new Error('输出子目录必须是相对路径，且不能包含 .. 或盘符')
  }
  return sub
}

export function uniqueOutputPath(candidate: string, reserved?: Set<string>): string {
  const bag = reserved ?? new Set<string>()
  const ext = path.extname(candidate)
  const base = candidate.slice(0, candidate.length - ext.length)
  let current = candidate
  let idx = 1
  const norm = (p: string): string => path.normalize(p).toLowerCase()
  while (fs.existsSync(current) || bag.has(norm(current))) {
    current = `${base} (${idx})${ext}`
    idx += 1
  }
  bag.add(norm(current))
  return current
}

export function buildDestination(options: {
  src: string
  suffix: string
  outMode: 'source' | 'custom'
  customDir?: string
  subdir?: string
  reserved?: Set<string>
}): string {
  const src = path.resolve(options.src)
  let outdir: string
  if (options.outMode === 'custom') {
    if (!options.customDir) throw new Error('请选择统一输出文件夹')
    outdir = path.resolve(options.customDir)
    if (!fs.existsSync(outdir) || !fs.statSync(outdir).isDirectory()) {
      throw new Error('统一输出文件夹不存在，请重新选择')
    }
  } else {
    outdir = path.join(path.dirname(src), validateSubdir(options.subdir || FALLBACK_HOST_SUBDIR))
  }
  const srcExt = path.extname(src).toLowerCase()
  const outExt = RECOVER_EXTS.has(srcExt) ? srcExt : '.mp4'
  const stem = path.basename(src, path.extname(src))
  const suffix = sanitizeSuffix(options.suffix)
  let candidate = path.join(outdir, `${stem}${suffix}${outExt}`)
  if (path.normalize(candidate).toLowerCase() === path.normalize(src).toLowerCase()) {
    candidate = path.join(outdir, `${stem}${suffix} (1)${outExt}`)
  }
  return uniqueOutputPath(candidate, options.reserved)
}

/** 防误二压：仅当源是 H.264 或低码率、且不是微信分享预设时默认跳过。 */
export function reencodeRisk(
  probe: Pick<MediaProbe, 'isH264' | 'bitRate'> | null | undefined,
  presetId: string,
  encoder: Encoder
): boolean {
  if (!probe || encoder === 'copy') return false
  if (presetId === 'wechat' && encoder === 'libx264') return false
  return probe.isH264 || probe.bitRate < 20_000_000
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
    const baseRatio = item.isH264 ? 0.58 : 0.376
    const crfFactor = Math.pow(0.885, params.crf - 28)
    ratio = baseRatio * crfFactor
  } else {
    const base264 = item.isH264 ? 0.86 : 0.52
    const crf264 = Math.pow(0.895, params.crf - 25)
    ratio = base264 * crf264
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
  const suffix = outCfg.suffix ? `*${outCfg.suffix}` : '*原名'
  return `${parts.join(' · ')}  →  ${dest}${suffix}`
}
