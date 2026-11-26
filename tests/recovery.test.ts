import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/core/probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/probe')>()
  return { ...actual, probeMedia: vi.fn() }
})

import { probeMedia } from '../src/core/probe'
import {
  analyzeModeAFile,
  headerConsistent,
  iterVideoFiles,
  matchSourcesForTarget,
  pairKey,
  recoverAItem,
  scanModeB,
  sourceNormStem
} from '../src/core/recovery'
import { makeProbe } from './helpers'
import { zonedEpoch, SHANGHAI, formatShanghai } from '../src/core/dates'

const dirs: string[] = []
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-rec-'))
  dirs.push(dir)
  return dir
}
function write(dir: string, name: string, body = 'x'): string {
  const p = path.join(dir, name)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
  return p
}
afterEach(() => {
  vi.mocked(probeMedia).mockReset()
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('内部头一致性', () => {
  const target = zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI)

  it('Apple 与 creation_time 都等于目标时一致', () => {
    const probe = makeProbe({
      formatTags: {
        'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00',
        creation_time: '2026-11-24T08:39:11Z'
      }
    })
    expect(headerConsistent(probe, target)).toBe(true)
  })

  it('任一标签不一致即不一致', () => {
    const probe = makeProbe({
      formatTags: {
        'com.apple.quicktime.creationdate': '2026-11-24T18:39:11+08:00',
        creation_time: '2026-11-24T08:39:11Z'
      }
    })
    expect(headerConsistent(probe, target)).toBe(false)
  })

  it('缺少一个 tag 但另一个匹配仍算一致', () => {
    const probe = makeProbe({ formatTags: { creation_time: '2026-11-24T08:39:11Z' } })
    expect(headerConsistent(probe, target)).toBe(true)
  })

  it('两个 tag 都缺失时返回 false', () => {
    const probe = makeProbe({ formatTags: { encoder: 'DJI' } })
    expect(headerConsistent(probe, target)).toBe(false)
  })
})

describe('模式 A 分析', () => {
  it('内部头正常但系统时间错误 → sync（0.01 秒免 ffmpeg）', async () => {
    const file = write(tmpDir(), 'DJI_20261124163910_0002_Cut.mp4')
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({
        formatTags: { creation_time: '2026-11-24T08:39:11Z' }
      })
    )
    const item = await analyzeModeAFile({ filePath: file })
    expect(item.action).toBe('sync')
    expect(item.needsRemux).toBe(false)
    expect(item.checked).toBe(true)
    expect(formatShanghai(item.targetDate)).toBe('2026-11-24 16:39:11')
    expect(item.layers.fs).toBe('mismatch')
  })

  it('内部头=系统时间且文件名有时间戳 → 优先文件名并 remux', async () => {
    const file = write(tmpDir(), 'DJI_20261124163910_0002_Cut.mp4')
    const inner = zonedEpoch(2026, 11, 24, 18, 0, 0, 0, SHANGHAI)
    const stat = fs.statSync(file)
    fs.utimesSync(file, inner / 1000, inner / 1000)
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({
        formatTags: { creation_time: '2026-11-24T10:00:00Z' }
      })
    )
    const item = await analyzeModeAFile({ filePath: file, preferFilenameIfEqual: true })
    expect(formatShanghai(item.targetDate)).toBe('2026-11-24 16:39:10')
    expect(item.dateSource).toContain('文件名')
    expect(item.action).toBe('remux')
    expect(item.needsRemux).toBe(true)
    expect(item.checked).toBe(true)
    expect(stat.size).toBeGreaterThan(0)
  })

  it('关闭优先文件名时仍采用内部头', async () => {
    const file = write(tmpDir(), 'DJI_20261124163910_0002_Cut.mp4')
    const inner = zonedEpoch(2026, 11, 24, 18, 0, 0, 0, SHANGHAI)
    fs.utimesSync(file, inner / 1000, inner / 1000)
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({ formatTags: { creation_time: '2026-11-24T10:00:00Z' } })
    )
    const item = await analyzeModeAFile({ filePath: file, preferFilenameIfEqual: false })
    expect(formatShanghai(item.targetDate)).toBe('2026-11-24 18:00:00')
  })

  it('无内部头、无文件名时间戳 → invalid 且不勾选', async () => {
    const file = write(tmpDir(), 'Mimo_Export_Sunset_Final.mp4')
    vi.mocked(probeMedia).mockResolvedValue(makeProbe({ formatTags: {} }))
    const item = await analyzeModeAFile({ filePath: file })
    expect(item.action).toBe('invalid')
    expect(item.checked).toBe(false)
    expect(item.targetDate).toBeNull()
    expect(item.status).toContain('手动指定')
  })

  it('探测异常 → invalid 记录中文错误', async () => {
    const file = write(tmpDir(), 'broken.mp4')
    vi.mocked(probeMedia).mockRejectedValue(new Error('ffprobe 失败'))
    const item = await analyzeModeAFile({ filePath: file })
    expect(item.action).toBe('invalid')
    expect(item.status).toContain('分析失败')
  })

  it('内部时间晚于 mtime 超过 1 天给出提醒', async () => {
    const file = write(tmpDir(), 'no-timestamp.mp4')
    const old = zonedEpoch(2026, 11, 20, 10, 0, 0, 0, SHANGHAI)
    fs.utimesSync(file, old / 1000, old / 1000)
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({ formatTags: { creation_time: '2026-11-24T08:39:11Z' } })
    )
    const item = await analyzeModeAFile({ filePath: file })
    expect(item.warning).toContain('晚于文件修改时间')
  })

  it('sync 项调用文件时间适配器而非 ffmpeg', async () => {
    const file = write(tmpDir(), 'DJI_20261124163910_0002.mp4')
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({ formatTags: { creation_time: '2026-11-24T08:39:11Z' } })
    )
    const item = await analyzeModeAFile({ filePath: file })
    const syncFileTimes = vi.fn().mockResolvedValue({
      ok: true,
      creationOk: true,
      modifyOk: true,
      error: '',
      ctime: 1,
      mtime: 2
    })
    const result = await recoverAItem(item, {
      fileTimes: { syncFileTimes }
    })
    expect(result.ok).toBe(true)
    expect(result.remuxed).toBe(false)
    expect(syncFileTimes).toHaveBeenCalledOnce()
  })
})

describe('模式 B 原片配对规则', () => {
  const sources = [
    '/orig/DJI_20261124163910_0002_D.MP4',
    '/orig/DJI_20261124171205_0008_D.MP4',
    '/orig/DJI_20261124180541_0015_D.MP4'
  ]

  it('完全同名优先', () => {
    const target = '/out/DJI_20261124180541_0015_D.MP4'
    const r = matchSourcesForTarget(target, sources)
    expect(r.method).toBe('同名')
    expect(r.candidates).toHaveLength(1)
  })

  it('成品加后缀时按原片去 _D 主干前缀匹配', () => {
    const target = '/out/DJI_20261124163910_0002_Mimo.mp4'
    const r = matchSourcesForTarget(target, sources)
    expect(r.method).toBe('原片主干前缀')
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0]).toContain('0002_D')
  })

  it('日期+序号兜底匹配', () => {
    const target = '/out/Mimo_20261124_171205_0008_Final.mp4'
    const r = matchSourcesForTarget(target, sources)
    expect(r.method).toBe('日期+序号')
    expect(r.candidates[0]).toContain('0008_D')
  })

  it('没有候选时明确返回未找到', () => {
    const r = matchSourcesForTarget('/out/Mimo_Export_Sunset.mp4', sources)
    expect(r.candidates).toEqual([])
    expect(r.method).toBe('未找到')
  })

  it('最长主干前缀优先，避免短前缀误配', () => {
    const multi = ['/orig/DJI_20261124163910_0002_D.MP4', '/orig/DJI_20261124163910_0002_D_1.MP4']
    const r = matchSourcesForTarget('/out/DJI_20261124163910_0002_Edit.mp4', multi)
    expect(r.candidates).toHaveLength(1)
  })

  it('sourceNormStem 去掉末尾 _D / -D 并忽略大小写', () => {
    expect(sourceNormStem('DJI_20261124163910_0002_D.MP4')).toBe('dji_20261124163910_0002')
    expect(sourceNormStem('DJI_20261124163910_0002-d.MP4')).toBe('dji_20261124163910_0002')
  })

  it('pairKey 标准化日期与序号', () => {
    expect(pairKey('Mimo_20261124_171205_Part1.mp4')).toEqual(['20261124171205', ''])
    expect(pairKey('Mimo_2026-11-24_17-12-05_Part1.mp4')).toBeNull()
    expect(pairKey('DJI_20261124171205_0008_D.MP4')).toEqual(['20261124171205', '0008'])
  })
})

describe('迭代视频与一对多冲突', () => {
  it('递归扫描过滤 .LRF、其他扩展名和隐藏文件', () => {
    const dir = tmpDir()
    write(dir, 'a.MP4')
    write(dir, 'b.mov')
    write(dir, 'c.LRF')
    write(dir, 'notes.txt')
    write(dir, '.hidden.mp4')
    const sub = path.join(dir, 'sub')
    write(sub, 'd.m4v')
    const recursive = iterVideoFiles(dir, true)
    expect(recursive.map((p) => path.basename(p)).sort()).toEqual(['a.MP4', 'b.mov', 'd.m4v'])
    const flat = iterVideoFiles(dir, false)
    expect(flat.map((p) => path.basename(p)).sort()).toEqual(['a.MP4', 'b.mov'])
  })

  it('同一原片匹配两个成品 → 全部标黄并取消勾选', async () => {
    const orig = tmpDir()
    const out = tmpDir()
    write(orig, 'DJI_20261124171205_0008_D.MP4')
    write(out, 'DJI_20261124171205_0008_Part1.mp4')
    write(out, 'DJI_20261124171205_0008_Part2.mp4')
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({ formatTags: { creation_time: '2026-11-24T09:12:05Z' } })
    )
    const items = await scanModeB({ originalDir: orig, outputDir: out })
    expect(items).toHaveLength(2)
    expect(items.every((i) => i.ambiguous)).toBe(true)
    expect(items.every((i) => !i.checked)).toBe(true)
    expect(items[0].status).toContain('多个成品')
  })

  it('唯一配对会自动勾选并提取原片内部时间', async () => {
    const orig = tmpDir()
    const out = tmpDir()
    write(orig, 'DJI_20261124163910_0002_D.MP4')
    write(out, 'DJI_20261124163910_0002_Mimo.mp4')
    vi.mocked(probeMedia).mockResolvedValue(
      makeProbe({ formatTags: { creation_time: '2026-11-24T08:39:11Z' } })
    )
    const items = await scanModeB({ originalDir: orig, outputDir: out })
    expect(items).toHaveLength(1)
    expect(items[0].checked).toBe(true)
    expect(formatShanghai(items[0].targetDate)).toBe('2026-11-24 16:39:11')
  })

  it('未匹配的成品保持未勾选并提示手动指定', async () => {
    const orig = tmpDir()
    const out = tmpDir()
    write(orig, 'DJI_20261124163910_0002_D.MP4')
    write(out, 'Mimo_Export_Sunset_Final.mp4')
    vi.mocked(probeMedia).mockResolvedValue(makeProbe())
    const items = await scanModeB({ originalDir: orig, outputDir: out })
    expect(items[0].checked).toBe(false)
    expect(items[0].status).toContain('未找到原片')
  })

  it('模式 B 的三层状态检查成品自身（而非原片）', async () => {
    const orig = tmpDir()
    const out = tmpDir()
    const origFile = write(orig, 'DJI_20261124163910_0002_D.MP4')
    const outFile = write(out, 'DJI_20261124163910_0002_Mimo.mp4')
    vi.mocked(probeMedia).mockImplementation(async (filePath) => {
      if (path.resolve(filePath) === path.resolve(origFile)) {
        return makeProbe({
          formatTags: {
            creation_time: '2026-11-24T08:39:11Z',
            'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00'
          }
        })
      }
      expect(path.resolve(filePath)).toBe(path.resolve(outFile))
      return makeProbe({ formatTags: {} })
    })
    const items = await scanModeB({ originalDir: orig, outputDir: out })
    expect(items).toHaveLength(1)
    expect(formatShanghai(items[0].targetDate)).toBe('2026-11-24 16:39:11')
    expect(items[0].layers.container).toBe('missing')
    expect(items[0].layers.apple).toBe('missing')
  })
})


