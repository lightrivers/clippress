import fs from 'node:fs'
import path from 'node:path'
import type {
  CompressParams,
  Encoder,
  Preset,
  PresetFile
} from '../shared/types'
import { normalizeParams } from '../shared/ui-data'
import type { MediaProbe } from './probe'

export const FALLBACK_HOST_SUBDIR = '_output'
export const FALLBACK_SUFFIX = '_REC'
/**
 * presets.json 结构版本：
 * v2 起微信预设改为「上限 1080p + 原帧率」；
 * v3 起微信预设视频质量从 CRF 23 调到 CRF 30。
 */
export const PRESET_FILE_VERSION = 3

export const STORY_META: Record<
  string,
  Pick<Preset, 'shortName' | 'badge' | 'summary' | 'scene'>
> = {
  daily: {
    shortName: '日常瘦身',
    badge: '省约 62%',
    summary: 'x265 10bit · CRF 28 · 原帧率 · 保留原声',
    scene: '日常随手拍原片与剪辑导出片，批量瘦身更省空间'
  },
  archive: {
    shortName: '风景无损',
    badge: '0 画质损失',
    summary: '无损直通 · 剥离 720p 附图与废流 · hvc1 + faststart',
    scene: '高画质风景片入库 NAS 前快速清洗，手机端秒开秒拖'
  },
  wechat: {
    shortName: '微信轻量',
    badge: '省约 85%',
    summary: 'x264 8bit · 上限 1080p · 限速 5Mbps · AAC 128k',
    scene: '另存一份轻量分享版，随时转发不卡顿'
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
  crf: 30,
  maxrate_enabled: true,
  maxrate_mbps: 5,
  speed: 'medium',
  fps: 'source',
  resolution: '1080p',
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
      const version = Array.isArray(data) ? 0 : Number(data.version) || 0
      let migrated = false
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
        // v1 的微信预设是原分辨率；v2 起固定上限 1080p（原帧率）。只迁移一次。
        if (version < 2 && id === 'wechat' && params.resolution === 'source') {
          params.resolution = '1080p'
          migrated = true
        }
        const gpuParamsRaw = (entry as Preset).gpu_params
        const gpu_params = gpuParamsRaw ? normalizeParams(gpuParamsRaw) : undefined
        // v2 的微信预设视频质量是 CRF 23；v3 起调到 CRF 30。只迁移一次。
        if (version < 3 && id === 'wechat') {
          if (params.crf === 23) {
            params.crf = 30
            migrated = true
          }
          if (gpu_params?.crf === 23) {
            gpu_params.crf = 30
            migrated = true
          }
        }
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
          ...(gpu_params ? { gpu_params } : {}),
          ...(STORY_META[id] ?? {})
        })
      })
      for (const spec of DEFAULT_PRESETS) {
        if (!seen.has(spec.id)) cleaned.push(JSON.parse(JSON.stringify(spec)) as Preset)
      }
      if (cleaned.length) return { presets: cleaned, repaired: migrated }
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
  const payload: PresetFile = { version: PRESET_FILE_VERSION, presets }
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
  /**
   * 禁止覆盖原文件，默认开：输出路径与原片同名时自动改成 `名字 (1)`。
   * 关闭后允许输出到原片同一文件夹并同名（调用方必须先向用户确认）。
   */
  protectOriginal?: boolean
}): string {
  const src = path.resolve(options.src)
  const protect = options.protectOriginal !== false
  let outdir: string
  if (options.outMode === 'custom') {
    if (!options.customDir) throw new Error('请选择统一输出文件夹')
    outdir = path.resolve(options.customDir)
    if (!fs.existsSync(outdir) || !fs.statSync(outdir).isDirectory()) {
      throw new Error('统一输出文件夹不存在，请重新选择')
    }
  } else {
    const rawSubdir = String(options.subdir ?? '').trim()
    if (!rawSubdir) {
      // 子目录留空 = 原片同一文件夹；只有关掉「禁止覆盖原文件」才允许
      if (protect) throw new Error('请输入输出子目录名（例如 _output）')
      outdir = path.dirname(src)
    } else {
      outdir = path.join(path.dirname(src), validateSubdir(rawSubdir))
    }
  }
  const srcExt = path.extname(src).toLowerCase()
  const outExt = RECOVER_EXTS.has(srcExt) ? srcExt : '.mp4'
  const stem = path.basename(src, path.extname(src))
  const suffix = sanitizeSuffix(options.suffix)
  let candidate = path.join(outdir, `${stem}${suffix}${outExt}`)
  if (path.normalize(candidate).toLowerCase() === path.normalize(src).toLowerCase()) {
    if (protect) candidate = path.join(outdir, `${stem}${suffix} (1)${outExt}`)
    else return candidate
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
  if (presetId === 'wechat' && (encoder === 'libx264' || encoder === 'gpu_h264')) return false
  return probe.isH264 || probe.bitRate < 20_000_000
}

export {
  estimateOutputMB,
  formatParamSummary,
  normalizeParams,
  outputAudioKbps,
  outputDimensions,
  outputFps
} from '../shared/ui-data'
export type { EstimateSource } from '../shared/ui-data'
