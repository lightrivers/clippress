import fs from 'node:fs'
import path from 'node:path'
import type { MediaProbe } from './probe'

/** Fixed-offset timezone. The app always interprets camera time as UTC+08:00. */
export interface FixedTimezone {
  offsetMinutes: number
}

export const SHANGHAI: FixedTimezone = { offsetMinutes: 8 * 60 }
export const UTC: FixedTimezone = { offsetMinutes: 0 }

export const FILENAME_TS_RE =
  /(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[_-]?([01]\d|2[0-3])([0-5]\d)([0-5]\d)(?!\d)/

export const PAIR_KEY_RE =
  /(?<!\d)(20\d{2}[_-]?(?:0[1-9]|1[0-2])[_-]?(?:0[1-9]|[12]\d|3[01])[_-]?(?:[01]\d|2[0-3])(?:[0-5]\d)(?:[0-5]\d))(?:[_-]?(\d{3,4}))?/

export interface DateInfo {
  /** Unix epoch milliseconds (the instant is timezone independent). */
  epochMs: number
  source: string
  detail: string
  isInternal: boolean
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** Build an epoch from wall-clock components in a fixed-offset timezone. */
export function zonedEpoch(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
  tz: FixedTimezone = SHANGHAI
): number {
  return (
    Date.UTC(year, month - 1, day, hour, minute, second, ms) -
    tz.offsetMinutes * 60_000
  )
}

export function zonedParts(epochMs: number, tz: FixedTimezone = SHANGHAI): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
} {
  const d = new Date(epochMs + tz.offsetMinutes * 60_000)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds()
  }
}

export function formatShanghai(epochMs: number | null | undefined): string {
  if (epochMs == null || !Number.isFinite(epochMs)) return '—'
  const p = zonedParts(epochMs, SHANGHAI)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`
}

export function formatUtcTag(epochMs: number): string {
  const d = new Date(epochMs)
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.000000Z`
  )
}

export function formatAppleTag(epochMs: number): string {
  const p = zonedParts(epochMs, SHANGHAI)
  return (
    `${p.year}-${pad2(p.month)}-${pad2(p.day)}` +
    `T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}+08:00`
  )
}

/** Format timestamp for macOS `/usr/bin/SetFile -d/-m "MM/DD/YYYY HH:MM:SS"` in UTC+08:00. */
export function formatMacSetFile(epochMs: number): string {
  const p = zonedParts(epochMs, SHANGHAI)
  return `${pad2(p.month)}/${pad2(p.day)}/${p.year} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`
}

function parseNaiveComponents(s: string): number | null {
  const normalized = s
    .trim()
    .replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')
    .replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/, '$1-$2-$3')
    .replace(/\s+/, 'T')
  const m = normalized.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?)?$/
  )
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4] ?? 0)
  const minute = Number(m[5] ?? 0)
  const second = Number(m[6] ?? 0)
  const ms = Number((m[7] ?? '0').padEnd(3, '0').slice(0, 3))
  if (!isValidCalendarDate(year, month, day)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  return zonedEpoch(year, month, day, hour, minute, second, ms, SHANGHAI)
}

/**
 * Parse ffprobe timestamps. A value may contain duplicated tags joined by
 * semicolons (caused by `use_metadata_tags`), e.g. "2026-...Z;2026-...Z".
 */
export function parseIsoDateTime(
  value: unknown,
  tz: FixedTimezone = SHANGHAI
): number | null {
  if (value == null) return null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const parsed = parseIsoDateTime(entry, tz)
      if (parsed != null) return parsed
    }
    return null
  }
  const text = String(value).trim()
  if (!text || ['n/a', 'none', 'null', '0'].includes(text.toLowerCase())) return null

  for (const tokenRaw of text.split(/[;,]/)) {
    const token = tokenRaw.trim()
    if (!token) continue
    let s = token
    if (/\sUTC$/i.test(s)) s = s.replace(/\sUTC$/i, '+00:00')
    if (/[Zz]$/.test(s)) s = `${s.slice(0, -1)}+00:00`
    s = s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    s = s.replace(/([+-]\d{2})$/, '$1:00')

    let epoch: number | null = null
    const explicitTz = /(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(s) && /T|\s/.test(s)
    if (explicitTz) {
      const ms = Date.parse(s)
      if (Number.isFinite(ms)) epoch = ms
    } else {
      epoch = parseNaiveComponents(s)
      if (epoch != null && tz.offsetMinutes !== SHANGHAI.offsetMinutes) {
        // parseNaiveComponents assumes +08:00; adjust for a different default zone.
        epoch = epoch - (tz.offsetMinutes - SHANGHAI.offsetMinutes) * 60_000
      }
    }
    if (epoch != null) {
      const year = zonedParts(epoch, tz).year
      if (year >= 1990 && year <= 2100) return epoch
    }
  }
  return null
}

export function filenameDateTime(filePath: string): number | null {
  const stem = path.basename(filePath, path.extname(filePath))
  for (const match of stem.matchAll(new RegExp(FILENAME_TS_RE.source, 'g'))) {
    const [, y, mo, d, h, mi, s] = match
    const year = Number(y)
    const month = Number(mo)
    const day = Number(d)
    const hour = Number(h)
    const minute = Number(mi)
    const second = Number(s)
    if (!isValidCalendarDate(year, month, day)) continue
    return zonedEpoch(year, month, day, hour, minute, second, 0, SHANGHAI)
  }
  return null
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  )
}

export function parseUserDateTime(text: string): number | null {
  const raw = (text || '').trim()
  if (!raw) return null
  if (/^\d{14}$/.test(raw)) {
    const year = Number(raw.slice(0, 4))
    const month = Number(raw.slice(4, 6))
    const day = Number(raw.slice(6, 8))
    const hour = Number(raw.slice(8, 10))
    const minute = Number(raw.slice(10, 12))
    const second = Number(raw.slice(12, 14))
    if (!isValidCalendarDate(year, month, day)) return null
    if (hour > 23 || minute > 59 || second > 59) return null
    return zonedEpoch(year, month, day, hour, minute, second, 0, SHANGHAI)
  }
  const sep = raw.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  )
  if (!sep) return null
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = sep
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const second = Number(s)
  if (!isValidCalendarDate(year, month, day)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  return zonedEpoch(year, month, day, hour, minute, second, 0, SHANGHAI)
}

export function internalDateInfo(probe: MediaProbe): DateInfo | null {
  const tags = probe.formatTags
  const apple = parseIsoDateTime(tags['com.apple.quicktime.creationdate'], SHANGHAI)
  if (apple != null) {
    return {
      epochMs: apple,
      source: '容器 · Apple 日期',
      detail: tags['com.apple.quicktime.creationdate'] ?? '',
      isInternal: true
    }
  }
  const created = parseIsoDateTime(tags['creation_time'], UTC)
  if (created != null) {
    return {
      epochMs: created,
      source: '容器 · creation_time',
      detail: tags['creation_time'] ?? '',
      isInternal: true
    }
  }
  return null
}

/** Tab 1 authoritative date: internal header > stream header > filename > mtime. */
export function directorySourceDate(probe: MediaProbe, filePath: string): DateInfo {
  const info = internalDateInfo(probe)
  if (info) return info
  for (const stream of probe.streams) {
    const tags = (stream.tags ?? {}) as Record<string, unknown>
    for (const key of ['com.apple.quicktime.creationdate', 'creation_time']) {
      if (key in tags) {
        const parsed = parseIsoDateTime(
          tags[key],
          key.startsWith('com.apple') ? SHANGHAI : UTC
        )
        if (parsed != null) {
          return {
            epochMs: parsed,
            source: `媒体流 · ${key}`,
            detail: `stream #${stream.index ?? '?'}`,
            isInternal: true
          }
        }
      }
    }
  }
  const fn = filenameDateTime(filePath)
  if (fn != null) {
    return {
      epochMs: fn,
      source: '文件名时间戳',
      detail: path.basename(filePath),
      isInternal: false
    }
  }
  const stat = fs.statSync(filePath)
  return {
    epochMs: stat.mtimeMs,
    source: '文件修改时间',
    detail: path.basename(filePath),
    isInternal: false
  }
}

/** Mode B source date: internal header > filename > mtime. Never Windows ctime. */
export function strictSourceDate(probe: MediaProbe, filePath: string): DateInfo | null {
  const info = internalDateInfo(probe)
  if (info) return info
  const fn = filenameDateTime(filePath)
  if (fn != null) {
    return {
      epochMs: fn,
      source: '原片文件名',
      detail: path.basename(filePath),
      isInternal: false
    }
  }
  try {
    const stat = fs.statSync(filePath)
    return {
      epochMs: stat.mtimeMs,
      source: '原片 mtime（低可信）',
      detail: path.basename(filePath),
      isInternal: false
    }
  } catch {
    return null
  }
}

export interface FsTimes {
  creation: number | null
  modified: number | null
}

export function fsTimes(filePath: string): FsTimes {
  try {
    const st = fs.statSync(filePath)
    return { creation: st.birthtimeMs || st.ctimeMs, modified: st.mtimeMs }
  } catch {
    return { creation: null, modified: null }
  }
}

/**
 * 拍摄日期前缀 `YYYYMMDD`（本地 +08:00 日期），给「输出文件名」的日期胶囊用：
 * 容器 creation_time / Apple 日期 → 文件名时间戳 → 文件名里的 8 位日期 → 文件 mtime。
 * 全都拿不到时返回空串（界面隐藏胶囊按钮）。
 */
export function creationDatePrefix(probe: MediaProbe, filePath: string): string {
  const stamp = (epochMs: number): string => {
    const p = zonedParts(epochMs, SHANGHAI)
    return `${p.year}${pad2(p.month)}${pad2(p.day)}`
  }
  const inner = internalDateInfo(probe)
  if (inner) return stamp(inner.epochMs)
  const withTime = filenameDateTime(filePath)
  if (withTime != null) return stamp(withTime)
  const bare = path
    .basename(filePath, path.extname(filePath))
    .match(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/)
  if (bare && isValidCalendarDate(Number(bare[1]), Number(bare[2]), Number(bare[3]))) {
    return `${bare[1]}${bare[2]}${bare[3]}`
  }
  try {
    return stamp(fs.statSync(filePath).mtimeMs)
  } catch {
    return ''
  }
}

export function sameInstant(
  a: number | null | undefined,
  b: number | null | undefined,
  toleranceSeconds = 2
): boolean {
  if (a == null || b == null) return false
  return Math.abs(a - b) <= toleranceSeconds * 1000
}

export function formatSize(size: number): string {
  const n = Number(size || 0)
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${Math.trunc(n)} B`
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${pad2(m)}:${pad2(r)}`
}
