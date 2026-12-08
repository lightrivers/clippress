import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SHANGHAI,
  UTC,
  creationDatePrefix,
  directorySourceDate,
  filenameDateTime,
  formatAppleTag,
  formatMacSetFile,
  formatShanghai,
  formatUtcTag,
  fsTimes,
  internalDateInfo,
  isValidCalendarDate,
  parseIsoDateTime,
  parseUserDateTime,
  sameInstant,
  strictSourceDate,
  zonedEpoch,
  zonedParts
} from '../src/core/dates'
import { makeProbe } from './helpers'

const tempDirs: string[] = []
function tempFile(name: string, body = 'x'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-date-'))
  tempDirs.push(dir)
  const file = path.join(dir, name)
  fs.writeFileSync(file, body)
  return file
}
afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('ffprobe 日期解析（东八区）', () => {
  it('Z 结尾的 UTC 转换为东八区显示', () => {
    const epoch = parseIsoDateTime('2026-11-24T08:39:11.000000Z', UTC)
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('+08:00 显式时区不变', () => {
    const epoch = parseIsoDateTime('2026-11-24T16:39:11+08:00', SHANGHAI)
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('+0800 无冒号时区可解析', () => {
    const epoch = parseIsoDateTime('2026-11-24T16:39:11+0800', SHANGHAI)
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('带空格且无时区的值按东八区理解', () => {
    const epoch = parseIsoDateTime('2026-11-24 16:39:11', SHANGHAI)
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('2026:11:24 16:39:11 冒号日期可解析（Python 兼容）', () => {
    const epoch = parseIsoDateTime('2026:11:24 16:39:11', SHANGHAI)
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('2026/11/24 8:39:11 斜杠日期可解析（ffprobe stream tag）', () => {
    const epoch = parseIsoDateTime('2026/11/24 8:39:11', SHANGHAI)
    expect(formatShanghai(epoch)).toBe('2026-11-24 08:39:11')
  })

  it('use_metadata_tags 产生的分号重复值取首个有效值', () => {
    const epoch = parseIsoDateTime(
      '2026-11-24T08:39:11.000000Z;2026-11-24T08:39:11.000000Z',
      UTC
    )
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:11')
  })

  it('分号串中第一段非法时继续尝试后一段', () => {
    const epoch = parseIsoDateTime('not-a-date;2026-11-24T08:39:11Z', UTC)
    expect(epoch).not.toBeNull()
  })

  it('N/A / 空 / 0 返回 null', () => {
    expect(parseIsoDateTime('N/A')).toBeNull()
    expect(parseIsoDateTime('')).toBeNull()
    expect(parseIsoDateTime('0')).toBeNull()
    expect(parseIsoDateTime(null)).toBeNull()
  })

  it('超出 1990~2100 的年份被拒绝', () => {
    expect(parseIsoDateTime('1899-11-24T08:39:11Z')).toBeNull()
    expect(parseIsoDateTime('2200-11-24T08:39:11Z')).toBeNull()
  })
})

describe('文件名时间戳', () => {
  it('大疆文件名提取 2026-11-24 16:39:10', () => {
    const epoch = filenameDateTime('D:\\DJI\\DJI_20261124163910_0002_D.MP4')
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:10')
  })

  it('下划线分隔 20261124_163910 可识别', () => {
    const epoch = filenameDateTime('/tmp/20261124_163910.mp4')
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:10')
  })

  it('无分隔 20261124163910 可识别', () => {
    const epoch = filenameDateTime('clip_20261124163910_final.mov')
    expect(formatShanghai(epoch)).toBe('2026-11-24 16:39:10')
  })

  it('非法日历日期被跳过', () => {
    expect(filenameDateTime('DJI_20260230163910.mp4')).toBeNull()
  })

  it('没有时间戳返回 null', () => {
    expect(filenameDateTime('Mimo_Export_Sunset_Final.mp4')).toBeNull()
  })
})

describe('手工输入日期解析', () => {
  it('紧凑 14 位', () => {
    expect(formatShanghai(parseUserDateTime('20261124163910'))).toBe('2026-11-24 16:39:10')
  })

  it('斜杠格式与无秒格式', () => {
    expect(formatShanghai(parseUserDateTime('2026/11/24 16:39'))).toBe('2026-11-24 16:39:00')
  })

  it('只有日期时补 00:00:00', () => {
    expect(formatShanghai(parseUserDateTime('2026-11-24'))).toBe('2026-11-24 00:00:00')
  })

  it('非法日期返回 null', () => {
    expect(parseUserDateTime('2026-02-30 16:39:00')).toBeNull()
    expect(parseUserDateTime('2026-13-01 16:39:00')).toBeNull()
    expect(parseUserDateTime('2026-11-24 25:39:00')).toBeNull()
  })
})

describe('三层日期标签格式', () => {
  it('UTC creation_time 使用 6 位微秒与 Z', () => {
    const epoch = zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI)
    expect(formatUtcTag(epoch)).toBe('2026-11-24T08:39:11.000000Z')
  })

  it('Apple 标签带 +08:00', () => {
    const epoch = zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI)
    expect(formatAppleTag(epoch)).toBe('2026-11-24T16:39:11+08:00')
  })

  it('macOS SetFile 使用 MM/DD/YYYY HH:MM:SS', () => {
    expect(formatMacSetFile(zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI))).toBe(
      '11/24/2026 16:39:11'
    )
    expect(formatMacSetFile(zonedEpoch(2026, 1, 5, 9, 8, 7, 0, SHANGHAI))).toBe(
      '01/05/2026 09:08:07'
    )
  })

  it('zonedParts 往返一致', () => {
    const epoch = zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI)
    expect(zonedParts(epoch, SHANGHAI)).toMatchObject({
      year: 2026,
      month: 11,
      day: 24,
      hour: 16,
      minute: 39,
      second: 11
    })
  })

  it('sameInstant 默认 2 秒容差', () => {
    expect(sameInstant(1000, 3000)).toBe(true)
    expect(sameInstant(1000, 3001)).toBe(false)
    expect(sameInstant(null, 1000)).toBe(false)
  })

  it('isValidCalendarDate 正确识别闰年', () => {
    expect(isValidCalendarDate(2024, 2, 29)).toBe(true)
    expect(isValidCalendarDate(2026, 2, 29)).toBe(false)
    expect(isValidCalendarDate(2026, 4, 31)).toBe(false)
  })
})

describe('内部日期与权威优先级', () => {
  it('优先 Apple creationdate', () => {
    const probe = makeProbe({
      formatTags: {
        'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00',
        creation_time: '2026-11-24T10:00:00Z'
      }
    })
    expect(internalDateInfo(probe)?.source).toContain('Apple')
    expect(formatShanghai(internalDateInfo(probe)!.epochMs)).toBe('2026-11-24 16:39:11')
  })

  it('无 Apple 时回落 creation_time UTC', () => {
    const probe = makeProbe({
      formatTags: { creation_time: '2026-11-24T08:39:11Z', encoder: 'DJI' }
    })
    expect(internalDateInfo(probe)?.source).toContain('creation_time')
    expect(formatShanghai(internalDateInfo(probe)!.epochMs)).toBe('2026-11-24 16:39:11')
  })

  it('内部头缺失时 Tab1 回落到文件名', () => {
    const file = tempFile('DJI_20261124163910_0002_D.MP4')
    const probe = makeProbe({ formatTags: {} })
    probe.streams = probe.streams.map((s) => ({ ...s, tags: {} }))
    const info = directorySourceDate(probe, file)
    expect(info.source).toBe('文件名时间戳')
    expect(formatShanghai(info.epochMs)).toBe('2026-11-24 16:39:10')
  })

  it('模式 B 原片优先级：内部头 > 文件名 > mtime，绝不读 ctime', () => {
    const file = tempFile('DJI_20261124163910_0002_D.MP4')
    const probe = makeProbe({ formatTags: {} })
    probe.streams = probe.streams.map((s) => ({ ...s, tags: {} }))
    const info = strictSourceDate(probe, file)
    expect(info?.source).toBe('原片文件名')
    expect(formatShanghai(info!.epochMs)).toBe('2026-11-24 16:39:10')
  })

  it('fsTimes 返回创建与修改时间', () => {
    const file = tempFile('a.mp4')
    const times = fsTimes(file)
    expect(times.creation).toBeGreaterThan(0)
    expect(times.modified).toBeGreaterThan(0)
  })
})



describe('拍摄日期前缀 creationDatePrefix（输出文件名胶囊用）', () => {
  it('优先容器日期：creation_time 的东八区日期', () => {
    const probe = makeProbe()
    expect(creationDatePrefix(probe, path.join(os.tmpdir(), 'whatever.mp4'))).toBe('20261124')
  })

  it('容器日期缺失时用文件名里的 8 位日期', () => {
    const file = tempFile('20251203_晨跑.mp4')
    const probe = makeProbe({ formatTags: {} })
    probe.streams = probe.streams.map((s) => ({ ...s, tags: {} }))
    expect(creationDatePrefix(probe, file)).toBe('20251203')
  })

  it('文件名带完整时间戳时也取日期（跨日边界按东八区）', () => {
    const file = tempFile('DJI_20261124163910_0002_D.MP4')
    const probe = makeProbe({ formatTags: {} })
    probe.streams = probe.streams.map((s) => ({ ...s, tags: {} }))
    expect(creationDatePrefix(probe, file)).toBe('20261124')
  })

  it('都没有时退回文件修改时间', () => {
    const file = tempFile('clip.mp4')
    const stamp = zonedEpoch(2026, 1, 2, 3, 4, 5, 0, SHANGHAI)
    fs.utimesSync(file, new Date(stamp), new Date(stamp))
    const probe = makeProbe({ formatTags: {} })
    probe.streams = probe.streams.map((s) => ({ ...s, tags: {} }))
    expect(creationDatePrefix(probe, file)).toBe('20260102')
  })
})
