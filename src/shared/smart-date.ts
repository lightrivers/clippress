export interface SmartDateParseResult {
  ok: boolean
  date: string
  hh: string
  mm: string
  ss: string
  reason: string
}

export interface ThreeLayerPreview {
  ok: boolean
  utc: string
  apple: string
  local: string
  epochMs: number | null
  warning: string
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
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

function zonedEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) - 8 * 3600_000
}

export function parseSmartDateInput(rawText: string): SmartDateParseResult {
  const text = String(rawText ?? '').trim()
  const fail = (reason: string): SmartDateParseResult => ({
    ok: false,
    date: '',
    hh: '',
    mm: '',
    ss: '',
    reason
  })
  if (!text) {
    return fail('请输入或粘贴日期文本（如 2026-11-24 16:39:11 或大疆文件名）')
  }

  let y = 0
  let m = 0
  let d = 0
  let hh = 0
  let mm = 0
  let ss = 0

  const sepMatch = text.match(
    /(?:^|[^\d])(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s_]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?=[^\d]|$)/
  )
  if (sepMatch) {
    y = Number(sepMatch[1])
    m = Number(sepMatch[2])
    d = Number(sepMatch[3])
    hh = Number(sepMatch[4])
    mm = Number(sepMatch[5])
    ss = sepMatch[6] != null ? Number(sepMatch[6]) : 0
  } else {
    const compactMatch = text.match(
      /(?:^|[^\d])(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})(?=[^\d]|$)/
    )
    if (!compactMatch) {
      return fail('未识别到完整日期时间（支持 2026-11-24 16:39、20261124_163910 或 DJI_...MP4）')
    }
    y = Number(compactMatch[1])
    m = Number(compactMatch[2])
    d = Number(compactMatch[3])
    hh = Number(compactMatch[4])
    mm = Number(compactMatch[5])
    ss = Number(compactMatch[6])
  }

  if (y < 2000 || y > 2099) return fail('年份需在 2000 ~ 2099 之间')
  if (!isValidCalendarDate(y, m, d)) {
    return fail('该日期在日历上不存在（如 2 月没有 30 日），请核对')
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
    return fail('时间超出合法范围（小时需 00~23，分和秒需 00~59）')
  }
  return {
    ok: true,
    date: `${y}-${pad2(m)}-${pad2(d)}`,
    hh: pad2(hh),
    mm: pad2(mm),
    ss: pad2(ss),
    reason: ''
  }
}

export function formatThreeLayerPreview(
  dateStr: string,
  hh: string,
  mm: string,
  ss: string,
  nowMs = Date.now()
): ThreeLayerPreview {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const invalid = (warning: string): ThreeLayerPreview => ({
    ok: false,
    utc: '—',
    apple: '—',
    local: '—',
    epochMs: null,
    warning
  })
  if (!m) return invalid('请选择有效的拍摄日期')
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const h = Number(hh)
  const min = Number(mm)
  const s = Number(ss)
  if (
    !isValidCalendarDate(y, mo, d) ||
    !Number.isFinite(h) ||
    !Number.isFinite(min) ||
    !Number.isFinite(s) ||
    h < 0 ||
    h > 23 ||
    min < 0 ||
    min > 59 ||
    s < 0 ||
    s > 59
  ) {
    return invalid('日期或时间不在合法范围内')
  }
  const epochMs = zonedEpoch(y, mo, d, h, min, s)
  const utc = new Date(epochMs)
  const utcStr =
    `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}` +
    `T${pad2(utc.getUTCHours())}:${pad2(utc.getUTCMinutes())}:${pad2(utc.getUTCSeconds())}.000000Z`
  const timeText = `${pad2(h)}:${pad2(min)}:${pad2(s)}`
  const appleStr = `${dateStr}T${timeText}+08:00`
  const localStr = `${dateStr} ${timeText}`
  let warning = ''
  if (epochMs > nowMs + 60_000) warning = '⚠ 所选时间晚于当前时间，请核对年份或日期是否有误'
  else if (y < 2010) warning = '⚠ 所选年份早于 2010 年，请确认是否为该年份拍摄'
  return { ok: true, utc: utcStr, apple: appleStr, local: localStr, epochMs, warning }
}
