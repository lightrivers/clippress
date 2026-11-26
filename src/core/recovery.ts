import fs from 'node:fs'
import path from 'node:path'
import type { LayerFlags, LayerState, RecoveryItem } from '../shared/types'
import {
  filenameDateTime,
  formatShanghai,
  formatSize,
  internalDateInfo,
  parseIsoDateTime,
  SHANGHAI,
  sameInstant,
  strictSourceDate,
  UTC,
  type DateInfo
} from './dates'
import { probeMedia, type MediaProbe } from './probe'
import { RECOVER_EXTS } from './presets'
import { remuxAtomic, type FileProcessOptions, type RemuxResult } from './compress'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export { strictSourceDate } from './dates'

export interface RecoveryResult {
  ok: boolean
  path: string
  error: string
  remuxed: boolean
  elapsed: number
  timeSync: Record<string, unknown>
  beforeSize: number
  afterSize: number
}

export interface RecoveryScanOptions {
  originalDir: string
  outputDir: string
  recursive?: boolean
  tools?: ToolPaths
}

function layersFor(probe: MediaProbe, target: number | null, fsCreation: number | null, fsModified: number | null): LayerFlags {
  const creation = parseIsoDateTime(probe.formatTags.creation_time, UTC)
  const apple = parseIsoDateTime(probe.formatTags['com.apple.quicktime.creationdate'], SHANGHAI)
  const state = (value: number | null): LayerState => {
    if (value == null) return 'missing'
    if (target == null) return 'mismatch'
    return sameInstant(value, target, 3) ? 'ok' : 'mismatch'
  }
  let fsState: LayerState = 'missing'
  if (fsCreation != null || fsModified != null) {
    fsState =
      target != null && sameInstant(fsCreation, target, 2) && sameInstant(fsModified, target, 2)
        ? 'ok'
        : 'mismatch'
  }
  return { container: state(creation), apple: state(apple), fs: fsState }
}

function baseItem(filePath: string, mode: 'A' | 'B', display: string): RecoveryItem {
  return {
    id: `${mode}_${Math.random().toString(36).slice(2, 10)}`,
    path: path.resolve(filePath),
    display,
    mode,
    targetDate: null,
    dateSource: '',
    action: 'invalid',
    needsRemux: false,
    checked: false,
    status: '',
    warning: '',
    sourcePath: '',
    sourceDisplay: '',
    sourceDate: null,
    sourceDateSource: '',
    sourceCandidates: [],
    matchMethod: '',
    ambiguous: false,
    manual: false,
    layers: { container: 'missing', apple: 'missing', fs: 'missing' },
    innerDate: null,
    innerDateSource: '',
    filenameDate: null,
    fsCreation: null,
    fsModified: null,
    progress: 0,
    elapsed: 0,
    beforeSize: 0,
    afterSize: 0,
    error: '',
    detail: ''
  }
}

export function headerConsistent(probe: MediaProbe, target: number): boolean {
  const apple = parseIsoDateTime(probe.formatTags['com.apple.quicktime.creationdate'], SHANGHAI)
  const created = parseIsoDateTime(probe.formatTags.creation_time, UTC)
  let found = false
  for (const dt of [apple, created]) {
    if (dt == null) continue
    found = true
    if (!sameInstant(dt, target, 2)) return false
  }
  return found
}

export async function analyzeModeAFile(options: {
  filePath: string
  preferFilenameIfEqual?: boolean
  tools?: ToolPaths
}): Promise<RecoveryItem> {
  const p = path.resolve(options.filePath)
  const item = baseItem(p, 'A', path.basename(p))
  const prefer = options.preferFilenameIfEqual !== false
  try {
    const probe = await probeMedia(p, options.tools ?? DEFAULT_TOOLS)
    const inner: DateInfo | null = internalDateInfo(probe)
    const fn = filenameDateTime(p)
    const stat = fs.statSync(p)
    item.fsCreation = stat.birthtimeMs || stat.ctimeMs
    item.fsModified = stat.mtimeMs
    item.innerDate = inner?.epochMs ?? null
    item.innerDateSource = inner?.source ?? ''
    item.filenameDate = fn
    item.beforeSize = stat.size
    item.afterSize = stat.size

    let useFilename = false
    if (inner && fn != null && prefer) {
      if (item.fsModified != null && sameInstant(inner.epochMs, item.fsModified, 3)) {
        useFilename = true
      }
    }

    if (inner && !useFilename) {
      item.targetDate = inner.epochMs
      item.dateSource = inner.source
      item.needsRemux = !headerConsistent(probe, inner.epochMs)
      item.detail = item.needsRemux
        ? '容器内存在拍摄日期，但三层日期尚未完全对齐；将用 -c copy 无损重封装补写内部头。'
        : '内部拍摄日期完好，接下来只需把系统文件时间对齐到拍摄时间。'
    } else if (fn != null) {
      item.targetDate = fn
      item.dateSource = inner ? '文件名（内部=系统时间）' : '文件名时间戳'
      item.needsRemux = true
      item.detail = '内部时间与系统时间相同、疑似被导出软件洗白；将按文件名时间戳无损补写三层日期。'
    } else {
      item.targetDate = null
      item.dateSource = '—'
      item.needsRemux = false
      item.action = 'invalid'
      item.checked = false
      item.status = '❌ 无内部时间/时间戳，请切到「原片双栏配对」或手动指定日期'
      item.warning = item.status
      item.detail = '该成品既没有内部拍摄日期，文件名也没有可识别的时间戳，安全起见默认不勾选。'
      item.layers = layersFor(probe, null, item.fsCreation, item.fsModified)
      return item
    }

    if (item.needsRemux) {
      item.action = 'remux'
      item.status = '待无损补写内部头 + 同步时间'
      item.checked = true
    } else {
      const cOk = sameInstant(item.fsCreation, item.targetDate, 2)
      const mOk = sameInstant(item.fsModified, item.targetDate, 2)
      if (cOk && mOk) {
        item.action = 'none'
        item.status = '文件时间已正确，无需处理'
        item.checked = false
      } else {
        item.action = 'sync'
        item.status = '待仅同步系统时间（免 ffmpeg，0.01 秒）'
        item.checked = true
      }
    }

    if (inner && !useFilename && item.fsModified != null) {
      if (inner.epochMs > item.fsModified + 86_400_000) {
        item.warning = '⚠ 内部时间晚于文件修改时间，请核对'
        item.dateSource += ' · 时间偏晚'
      }
    }
    item.layers = layersFor(probe, item.targetDate, item.fsCreation, item.fsModified)
    return item
  } catch (err) {
    item.action = 'invalid'
    item.checked = false
    item.status = `❌ 分析失败：${(err as Error).message}`
    item.warning = item.status
    item.detail = item.status
    return item
  }
}

export async function recoverAItem(
  item: RecoveryItem,
  options?: FileProcessOptions
): Promise<RecoveryResult> {
  if (item.targetDate == null) {
    return {
      ok: false,
      path: item.path,
      error: '没有可用的拍摄日期',
      remuxed: false,
      elapsed: 0,
      timeSync: {},
      beforeSize: 0,
      afterSize: 0
    }
  }
  const t0 = performance.now()
  try {
    if (item.needsRemux || item.action === 'remux') {
      const rr: RemuxResult = await remuxAtomic({
        target: item.path,
        dateMs: item.targetDate,
        ...options
      })
      return {
        ok: rr.ok,
        path: item.path,
        error: rr.error,
        remuxed: true,
        elapsed: (performance.now() - t0) / 1000,
        timeSync: rr.timeSync as Record<string, unknown>,
        beforeSize: rr.beforeSize,
        afterSize: rr.afterSize
      }
    }
    const sync = await (options?.fileTimes ?? { syncFileTimes: async () => ({ ok: true, creationOk: true, modifyOk: true, error: '', ctime: null, mtime: null }) }).syncFileTimes(
      item.path,
      item.targetDate
    )
    return {
      ok: Boolean(sync.ok),
      path: item.path,
      error: sync.ok ? '' : `系统时间同步失败：${sync.error || '未知原因'}`,
      remuxed: false,
      elapsed: (performance.now() - t0) / 1000,
      timeSync: sync as unknown as Record<string, unknown>,
      beforeSize: item.beforeSize,
      afterSize: item.afterSize
    }
  } catch (err) {
    return {
      ok: false,
      path: item.path,
      error: (err as Error).message,
      remuxed: false,
      elapsed: (performance.now() - t0) / 1000,
      timeSync: {},
      beforeSize: item.beforeSize,
      afterSize: item.afterSize
    }
  }
}

export function sourceNormStem(filePath: string): string {
  const stem = path.basename(filePath, path.extname(filePath))
  return stem.replace(/[_-][Dd]$/, '').toLocaleLowerCase()
}

export function pairKey(filePath: string): [string, string] | null {
  const stem = path.basename(filePath, path.extname(filePath))
  const m = stem.match(
    /(?<!\d)(20\d{2}[_-]?(?:0[1-9]|1[0-2])[_-]?(?:0[1-9]|[12]\d|3[01])[_-]?(?:[01]\d|2[0-3])(?:[0-5]\d)(?:[0-5]\d))(?:[_-]?(\d{3,4}))?/
  )
  if (!m) return null
  return [m[1].replace(/[-_]/g, ''), m[2] ?? '']
}

export function matchSourcesForTarget(
  target: string,
  sources: string[]
): { candidates: string[]; method: string } {
  const tStem = path.basename(target, path.extname(target))
  const tLower = tStem.toLocaleLowerCase()

  const exact = sources.filter(
    (s) => path.basename(s, path.extname(s)).toLocaleLowerCase() === tLower
  )
  if (exact.length) return { candidates: exact, method: '同名' }

  const normalized: Array<[string, string]> = []
  for (const s of sources) {
    const norm = sourceNormStem(s)
    if (!norm) continue
    if (tLower === norm || tLower.startsWith(`${norm}_`) || tLower.startsWith(`${norm}-`)) {
      normalized.push([norm, s])
    }
  }
  if (normalized.length) {
    const longest = Math.max(...normalized.map(([norm]) => norm.length))
    return {
      candidates: normalized.filter(([norm]) => norm.length === longest).map(([, s]) => s),
      method: '原片主干前缀'
    }
  }

  const tKey = pairKey(target)
  if (tKey) {
    const keyed = sources.filter((s) => {
      const sk = pairKey(s)
      return sk != null && sk[0] === tKey[0] && sk[1] === tKey[1]
    })
    if (keyed.length) return { candidates: keyed, method: '日期+序号' }
  }
  return { candidates: [], method: '未找到' }
}

export function iterVideoFiles(
  root: string,
  recursive = true,
  exts: Set<string> = new Set([...RECOVER_EXTS])
): string[] {
  const abs = path.resolve(root)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return []
  const results: string[] = []
  if (recursive) {
    const walk = (dir: string): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.startsWith('$')) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) {
          results.push(full)
        }
      }
    }
    walk(abs)
  } else {
    try {
      const entries = fs.readdirSync(abs, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue
        const full = path.join(abs, entry.name)
        if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) {
          results.push(full)
        }
      }
    } catch {
      /* ignore */
    }
  }
  return results
}

export async function scanModeB(options: RecoveryScanOptions): Promise<RecoveryItem[]> {
  const originals = iterVideoFiles(options.originalDir, options.recursive !== false)
  const targets = iterVideoFiles(options.outputDir, options.recursive !== false)
  const items: RecoveryItem[] = []
  const sourceCounts = new Map<string, number>()

  for (const target of targets) {
    const item = baseItem(target, 'B', path.relative(options.outputDir, target))
    try {
      const tst = fs.statSync(target)
      item.beforeSize = tst.size
      item.afterSize = tst.size
      item.fsCreation = tst.birthtimeMs || tst.ctimeMs
      item.fsModified = tst.mtimeMs
    } catch {
      /* ignore */
    }
    let tprobe: MediaProbe | null = null
    try {
      tprobe = await probeMedia(target, options.tools ?? DEFAULT_TOOLS)
      const tInner = internalDateInfo(tprobe)
      item.innerDate = tInner?.epochMs ?? null
      item.innerDateSource = tInner?.source ?? ''
    } catch {
      /* ignore */
    }
    const { candidates, method } = matchSourcesForTarget(target, originals)
    item.matchMethod = method
    item.sourceCandidates = candidates
    if (candidates.length === 1) {
      const src = candidates[0]
      item.sourcePath = path.resolve(src)
      item.sourceDisplay = path.relative(options.originalDir, src)
      sourceCounts.set(item.sourcePath, (sourceCounts.get(item.sourcePath) ?? 0) + 1)
      try {
        const sprobe = await probeMedia(src, options.tools ?? DEFAULT_TOOLS)
        const sdate = strictSourceDate(sprobe, src)
        item.sourceDate = sdate?.epochMs ?? null
        item.sourceDateSource = sdate?.source ?? ''
        if (sdate) {
          item.targetDate = sdate.epochMs
          item.dateSource = sdate.source
          item.checked = true
          item.action = 'remux'
          item.needsRemux = true
          item.status = '待无损补写内部头 + 同步时间'
          item.detail = `已配对只读原片 ${path.basename(src)}，将无损写入 ${formatShanghai(sdate.epochMs)} 并原子替换。`
        } else {
          item.status = '⚠ 原片没有可用拍摄时间'
          item.warning = item.status
        }
      } catch (err) {
        item.status = `⚠ 原片探测失败：${(err as Error).message}`
        item.warning = item.status
      }
    } else if (candidates.length > 1) {
      item.ambiguous = true
      item.status = `⚠ 匹配到 ${candidates.length} 个原片，请手动指定`
      item.warning = item.status
      item.detail = item.status
      item.sourceDisplay = candidates.slice(0, 3).map((s) => path.basename(s)).join(' / ')
    } else {
      item.status = '⚠ 未找到原片，请手动指定'
      item.warning = item.status
      item.detail = '成品文件名已改写且无法自动配对，请从左侧只读原片池手动指定，或直接手动指定日期。'
    }
    if (tprobe) {
      item.layers = layersFor(tprobe, item.targetDate, item.fsCreation, item.fsModified)
    } else {
      let fsState: LayerState = 'missing'
      if (item.fsCreation != null || item.fsModified != null) {
        fsState =
          item.targetDate != null &&
          sameInstant(item.fsCreation, item.targetDate, 2) &&
          sameInstant(item.fsModified, item.targetDate, 2)
            ? 'ok'
            : 'mismatch'
      }
      item.layers = { container: 'missing', apple: 'missing', fs: fsState }
    }
    items.push(item)
  }

  for (const item of items) {
    if (item.sourcePath && (sourceCounts.get(item.sourcePath) ?? 0) > 1) {
      item.ambiguous = true
      item.checked = false
      item.status = '⚠ 同一原片匹配到多个成品，已取消勾选，请手动确认'
      item.warning = item.status
    } else if (item.ambiguous) {
      item.checked = false
    }
    if (!item.sourcePath && item.targetDate == null) item.checked = false
  }
  return items
}

export async function recoverBItem(
  item: RecoveryItem,
  options?: FileProcessOptions
): Promise<RecoveryResult> {
  if (item.targetDate == null) {
    return {
      ok: false,
      path: item.path,
      error: '未配对原片且没有手动日期',
      remuxed: false,
      elapsed: 0,
      timeSync: {},
      beforeSize: 0,
      afterSize: 0
    }
  }
  const t0 = performance.now()
  const rr = await remuxAtomic({ target: item.path, dateMs: item.targetDate, ...options })
  return {
    ok: rr.ok,
    path: item.path,
    error: rr.error,
    remuxed: true,
    elapsed: (performance.now() - t0) / 1000,
    timeSync: rr.timeSync as Record<string, unknown>,
    beforeSize: rr.beforeSize,
    afterSize: rr.afterSize
  }
}

/** Human readable one-liner for row diagnostics. */
export function recoveryDiagnostic(item: RecoveryItem): string {
  return `${item.display} · ${item.status}${item.error ? ` · ${item.error}` : ''} (${
    item.beforeSize ? formatSize(item.beforeSize) : '—'
  }${item.targetDate ? ` · ${formatShanghai(item.targetDate)}` : ''})`
}
