import { describe, expect, it } from 'vitest'
import {
  formatThreeLayerPreview,
  isValidCalendarDate,
  parseSmartDateInput
} from '../src/shared/smart-date'

describe('智能粘贴识别', () => {
  it('识别紧凑 20261124_163910', () => {
    const r = parseSmartDateInput('20261124_163910')
    expect(r).toMatchObject({ ok: true, date: '2026-11-24', hh: '16', mm: '39', ss: '10' })
  })

  it('识别大疆完整文件名', () => {
    const r = parseSmartDateInput('DJI_20261124163910_0002_D.MP4')
    expect(r).toMatchObject({ ok: true, date: '2026-11-24', hh: '16', mm: '39', ss: '10' })
  })

  it('识别 2026/11/24 16:39', () => {
    const r = parseSmartDateInput('2026/11/24 16:39')
    expect(r).toMatchObject({ ok: true, date: '2026-11-24', hh: '16', mm: '39', ss: '00' })
  })

  it('识别 2026-11-24 16:39:11', () => {
    const r = parseSmartDateInput('2026-11-24 16:39:11')
    expect(r).toMatchObject({ ok: true, date: '2026-11-24', hh: '16', mm: '39', ss: '11' })
  })

  it('识别 ISO T 分隔', () => {
    const r = parseSmartDateInput('2026-11-24T16:39:11')
    expect(r.ok).toBe(true)
  })

  it('拒绝 2 月 30 日', () => {
    const r = parseSmartDateInput('20260230163910')
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('日历')
  })

  it('拒绝 25 点', () => {
    const r = parseSmartDateInput('2026-11-24 25:00:00')
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('时间')
  })

  it('拒绝 60 分与 60 秒', () => {
    expect(parseSmartDateInput('2026-11-24 12:60:00').ok).toBe(false)
    expect(parseSmartDateInput('2026-11-24 12:00:60').ok).toBe(false)
  })

  it('拒绝 1999 年与 2100 年', () => {
    expect(parseSmartDateInput('1999-11-24 16:39').ok).toBe(false)
    expect(parseSmartDateInput('2100-11-24 16:39').ok).toBe(false)
  })

  it('拒绝缺少时间的日期', () => {
    expect(parseSmartDateInput('2026-11-24').ok).toBe(false)
  })

  it('拒绝空文本并给出中文原因', () => {
    const r = parseSmartDateInput('   ')
    expect(r.ok).toBe(false)
    expect(r.reason.length).toBeGreaterThan(4)
  })

  it('拒绝无日期文本', () => {
    expect(parseSmartDateInput('Mimo_Export_Sunset_Final.mp4').ok).toBe(false)
  })
})

describe('三层写入预览', () => {
  it('白天时间 UTC 减 8 小时', () => {
    const p = formatThreeLayerPreview('2026-11-24', '16', '39', '11')
    expect(p.utc).toBe('2026-11-24T08:39:11.000000Z')
    expect(p.apple).toBe('2026-11-24T16:39:11+08:00')
    expect(p.local).toBe('2026-11-24 16:39:11')
  })

  it('凌晨时间跨日减 8 小时', () => {
    const p = formatThreeLayerPreview('2026-11-24', '00', '30', '00')
    expect(p.utc).toBe('2026-11-23T16:30:00.000000Z')
    expect(p.local).toBe('2026-11-24 00:30:00')
  })

  it('未来时间出现警告但仍可确认', () => {
    const now = Date.UTC(2026, 10, 24, 0, 0, 0)
    const p = formatThreeLayerPreview('2027-01-01', '12', '00', '00', now)
    expect(p.ok).toBe(true)
    expect(p.warning).toContain('晚于当前时间')
  })

  it('早于 2010 年出现提醒', () => {
    const now = Date.UTC(2026, 10, 24, 0, 0, 0)
    const p = formatThreeLayerPreview('2008-06-01', '12', '00', '00', now)
    expect(p.warning).toContain('早于 2010')
  })

  it('非法 2 月 30 日拒绝预览', () => {
    const p = formatThreeLayerPreview('2026-02-30', '12', '00', '00')
    expect(p.ok).toBe(false)
    expect(p.warning.length).toBeGreaterThan(0)
  })

  it('25 点拒绝预览', () => {
    const p = formatThreeLayerPreview('2026-11-24', '25', '00', '00')
    expect(p.ok).toBe(false)
  })

  it('空日期拒绝预览', () => {
    expect(formatThreeLayerPreview('', '12', '00', '00').ok).toBe(false)
  })

  it('isValidCalendarDate 与预览共用同一日历规则', () => {
    expect(isValidCalendarDate(2028, 2, 29)).toBe(true)
    expect(isValidCalendarDate(2026, 2, 29)).toBe(false)
  })
})
