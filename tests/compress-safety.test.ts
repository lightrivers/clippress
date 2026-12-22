import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 数据安全回归：原地压制「备份 → 替换 → 确认 → 删备份」与拍摄日期（文件系统层）
 * 同步失败必须如实上报。这里 mock 掉 ffprobe / ffmpeg，只验证压缩引擎自己的落盘逻辑，
 * 全程使用临时目录里的小文件，不触碰任何真实视频素材。
 */
const mocks = vi.hoisted(() => ({
  srcProbe: null as unknown,
  outProbe: null as unknown,
  tempPath: '',
  tempBody: 'COMPRESSED-PRODUCT',
  /** 命中时让 rename 抛对应错误（模拟 Windows 占用 / SMB 抖动）。 */
  renameFails: [] as Array<{ from: string; to: string; message: string }>,
  renameCalls: [] as Array<{ from: string; to: string }>
}))

vi.mock('../src/core/probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/probe')>()
  return { ...actual, probeMedia: vi.fn(async () => mocks.outProbe) }
})

vi.mock('../src/core/runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/runner')>()
  return {
    ...actual,
    runFfmpegProgress: vi.fn(async () => {
      fs.writeFileSync(mocks.tempPath, mocks.tempBody)
      return { code: 0, stderr: '', stopped: false }
    })
  }
})

import { compressFile, remuxAtomic, timeSyncFailureText } from '../src/core/compress'
import { normalizeParams } from '../src/core/presets'
import type { FileTimeSyncResult } from '../src/core/compress'
import { makeProbe } from './helpers'

const realRename = fsp.rename.bind(fsp)
const DATE_MS = Date.parse('2026-11-24T08:39:11Z')
const PARAMS = normalizeParams({ encoder: 'libx265', bit_depth: '10bit', crf: 30 })

const OK_SYNC: FileTimeSyncResult = {
  ok: true,
  creationOk: true,
  modifyOk: true,
  error: '',
  ctime: DATE_MS,
  mtime: DATE_MS
}

const FAILED_SYNC: FileTimeSyncResult = {
  ok: false,
  creationOk: false,
  modifyOk: true,
  error: 'EPERM: SetFileTime 被拒绝',
  ctime: null,
  mtime: DATE_MS
}

function datedProbe(): ReturnType<typeof makeProbe> {
  return makeProbe({
    formatTags: {
      creation_time: '2026-11-24T08:39:11.000000Z',
      'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00'
    }
  })
}

const dirs: string[] = []
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-compress-safety-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  mocks.srcProbe = datedProbe()
  mocks.outProbe = datedProbe()
  mocks.renameFails = []
  mocks.renameCalls = []
  mocks.tempPath = ''
  mocks.tempBody = 'COMPRESSED-PRODUCT'
  vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    const source = String(from)
    const target = String(to)
    mocks.renameCalls.push({ from: source, to: target })
    const failure = mocks.renameFails.find((f) => f.from === source && f.to === target)
    if (failure) throw new Error(failure.message)
    await realRename(source, target)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true })
})

function setupInPlace(original = 'ORIGINAL-VIDEO-BYTES'): {
  dir: string
  dst: string
  temp: string
} {
  const dir = tmpDir()
  const dst = path.join(dir, 'clip.mp4')
  fs.writeFileSync(dst, original)
  const temp = path.join(dir, '.clip.tmp.mp4')
  mocks.tempPath = temp
  return { dir, dst, temp }
}

describe('原地压制：原片绝不因 rename 失败而丢失', () => {
  it('成功时先备份原片、再替换成品、确认到位后删除备份', async () => {
    const { dst, temp } = setupInPlace()
    const result = await compressFile({
      src: dst,
      dst,
      params: PARAMS,
      dateMs: DATE_MS,
      allowReplaceSource: true,
      fileTimes: { syncFileTimes: async () => OK_SYNC }
    })

    expect(result.ok, result.error).toBe(true)
    expect(fs.readFileSync(dst, 'utf8')).toBe('COMPRESSED-PRODUCT')
    expect(fs.existsSync(`${dst}.orig.bak`)).toBe(false)
    expect(fs.existsSync(temp)).toBe(false)
    // 关键顺序：原片先被改名成备份，成品才改名到位（绝不先删原片）。
    const backup = `${dst}.orig.bak`
    expect(mocks.renameCalls[0]).toEqual({ from: dst, to: backup })
    expect(mocks.renameCalls[1]).toEqual({ from: temp, to: dst })
    expect(result.timeSync).toMatchObject({ ok: true })
  })

  it('成品 rename 失败时自动还原原片，原片字节完整保留', async () => {
    const original = 'ORIGINAL-MUST-SURVIVE-0123456789'
    const { dst, temp } = setupInPlace(original)
    mocks.renameFails = [
      {
        from: temp,
        to: dst,
        message: 'EPERM: operation not permitted, rename 临时文件被占用'
      }
    ]

    const result = await compressFile({
      src: dst,
      dst,
      params: PARAMS,
      dateMs: DATE_MS,
      allowReplaceSource: true,
      fileTimes: { syncFileTimes: async () => OK_SYNC }
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('原片已自动还原')
    // 原片必须还在原位，且内容一字不差。
    expect(fs.existsSync(dst)).toBe(true)
    expect(fs.readFileSync(dst, 'utf8')).toBe(original)
    // 不留下临时成品或备份垃圾。
    expect(fs.existsSync(temp)).toBe(false)
    expect(fs.existsSync(`${dst}.orig.bak`)).toBe(false)
    // 回滚动作确实发生：备份 → 原片。
    expect(mocks.renameCalls).toContainEqual({ from: `${dst}.orig.bak`, to: dst })
  })

  it('原片备份改名本身就失败时，原片保持原位且不下手删除', async () => {
    const original = 'ORIGINAL-KEEP-AS-IS'
    const { dst, temp } = setupInPlace(original)
    mocks.renameFails = [
      { from: dst, to: `${dst}.orig.bak`, message: 'EBUSY: resource busy or locked' }
    ]

    const result = await compressFile({
      src: dst,
      dst,
      params: PARAMS,
      dateMs: DATE_MS,
      allowReplaceSource: true,
      fileTimes: { syncFileTimes: async () => OK_SYNC }
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('原片备份失败')
    expect(fs.readFileSync(dst, 'utf8')).toBe(original)
    expect(fs.existsSync(temp)).toBe(false)
  })

  it('既有 .orig.bak 不会被覆盖（顺延编号）', async () => {
    const { dst } = setupInPlace()
    fs.writeFileSync(`${dst}.orig.bak`, 'OLD-BACKUP-FROM-LAST-TIME')

    const result = await compressFile({
      src: dst,
      dst,
      params: PARAMS,
      dateMs: DATE_MS,
      allowReplaceSource: true,
      fileTimes: { syncFileTimes: async () => OK_SYNC }
    })

    expect(result.ok, result.error).toBe(true)
    expect(fs.readFileSync(`${dst}.orig.bak`, 'utf8')).toBe('OLD-BACKUP-FROM-LAST-TIME')
    expect(fs.existsSync(`${dst}.orig.bak.1`)).toBe(false)
    expect(fs.readFileSync(dst, 'utf8')).toBe('COMPRESSED-PRODUCT')
  })
})

describe('拍摄日期（文件系统层）同步失败必须显式暴露', () => {
  it('普通输出：容器日期已写但系统时间失败 → ok=false，带 timeSync 与中文原因', async () => {
    const dir = tmpDir()
    const src = path.join(dir, 'source.mp4')
    const dst = path.join(dir, 'out', 'clip.mp4')
    fs.writeFileSync(src, 'SOURCE')
    mocks.tempPath = path.join(path.dirname(dst), '.clip.tmp.mp4')

    const result = await compressFile({
      src,
      dst,
      params: PARAMS,
      dateMs: DATE_MS,
      fileTimes: { syncFileTimes: async () => FAILED_SYNC }
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('文件系统时间同步失败')
    expect(result.error).toContain('EPERM')
    expect(result.error).toBe(timeSyncFailureText(FAILED_SYNC))
    expect(result.timeSync).toMatchObject({ ok: false, error: 'EPERM: SetFileTime 被拒绝' })
    // 成品仍然安全落地，只是「拍摄日期」这条核心承诺没兑现。
    expect(fs.readFileSync(dst, 'utf8')).toBe('COMPRESSED-PRODUCT')
  })

  it('重封装恢复路径不再忽略 sync.ok：remux 成功但时间同步失败 → ok=false', async () => {
    const dir = tmpDir()
    const target = path.join(dir, 'recovered.mp4')
    fs.writeFileSync(target, 'x'.repeat(1000))
    const temp = path.join(dir, '.recovered.tmp.mp4')
    mocks.tempPath = temp
    // 重封装有 90% 体积守卫，这里给一个比原文件大的合成成品。
    mocks.tempBody = 'P'.repeat(2000)

    const result = await remuxAtomic({
      target,
      dateMs: DATE_MS,
      fileTimes: { syncFileTimes: async () => FAILED_SYNC }
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('文件系统时间同步失败')
    expect(result.timeSync).toMatchObject({ ok: false })
    expect(fs.readFileSync(target, 'utf8')).toBe('P'.repeat(2000))
  })
})
