import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/core/recovery', () => ({
  analyzeModeAFile: vi.fn(),
  recoverAItem: vi.fn()
}))

import { analyzeModeAFile, recoverAItem } from '../src/core/recovery'
import { modeADateRestore } from '../src/core/trim-date'
import type { RecoveryItem } from '../src/shared/types'

const mockedAnalyze = vi.mocked(analyzeModeAFile)
const mockedRecover = vi.mocked(recoverAItem)

function item(overrides: Partial<RecoveryItem> = {}): RecoveryItem {
  return {
    id: 'A_1',
    path: 'D:\\out\\clip_裁剪.mp4',
    display: 'clip_裁剪.mp4',
    mode: 'A',
    targetDate: null,
    dateSource: '',
    action: 'sync',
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
    layers: { container: 'ok', apple: 'ok', fs: 'mismatch' },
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
    detail: '',
    ...overrides
  }
}

function recoveryResult(ok: boolean, error = '') {
  return {
    ok,
    path: 'D:\\out\\clip_裁剪.mp4',
    error,
    remuxed: false,
    elapsed: 0.01,
    timeSync: {},
    beforeSize: 0,
    afterSize: 0
  }
}

beforeEach(() => {
  mockedAnalyze.mockReset()
  mockedRecover.mockReset()
})

describe('裁剪后的模式 A 日期恢复适配器', () => {
  it('resolve 直接返回模式 A 分析出的目标日期', async () => {
    mockedAnalyze.mockResolvedValue(item({ targetDate: 1764137437000 }))
    const restore = modeADateRestore({
      tools: { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
    })
    await expect(restore.resolve('D:\\out\\clip_裁剪.mp4')).resolves.toBe(1764137437000)
    expect(mockedAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: 'D:\\out\\clip_裁剪.mp4',
        tools: { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' },
        preferFilenameIfEqual: true
      })
    )
  })

  it('没有可用日期时 resolve 返回 null，交给调用方跳过', async () => {
    mockedAnalyze.mockResolvedValue(item({ targetDate: null }))
    const restore = modeADateRestore()
    await expect(restore.resolve('a.mp4')).resolves.toBeNull()
  })

  it('apply 用调用方给的日期覆盖目标日期后走原有 recoverAItem', async () => {
    mockedAnalyze.mockResolvedValue(item({ targetDate: null, action: 'remux', needsRemux: true }))
    mockedRecover.mockResolvedValue(recoveryResult(true))
    const restore = modeADateRestore()
    const applied = await restore.apply('D:\\out\\clip_裁剪.mp4', 1764137437000)
    expect(applied).toEqual({ ok: true, error: '' })
    const passed = mockedRecover.mock.calls[0][0]
    expect(passed.targetDate).toBe(1764137437000)
    expect(passed.checked).toBe(true)
    expect(mockedRecover.mock.calls[0][1]).toMatchObject({ tools: expect.any(Object) })
  })

  it('apply 把 recoverAItem 的失败原因原样带回', async () => {
    mockedAnalyze.mockResolvedValue(item({ targetDate: 1 }))
    mockedRecover.mockResolvedValue(recoveryResult(false, '系统时间同步失败'))
    const restore = modeADateRestore()
    await expect(restore.apply('a.mp4', 2)).resolves.toEqual({
      ok: false,
      error: '系统时间同步失败'
    })
  })

  it('syncSystemTime 只同步文件时间：不分析、不重封装（带封面成品收尾用）', async () => {
    const syncFileTimes = vi.fn(async () => ({
      ok: true,
      creationOk: true,
      modifyOk: true,
      error: '',
      ctime: null,
      mtime: null
    }))
    const restore = modeADateRestore({ fileTimes: { syncFileTimes } as never })
    const synced = await restore.syncSystemTime?.('D:\\out\\clip_封面.mp4', 1764137437000)
    expect(synced).toEqual({ ok: true, error: '' })
    expect(syncFileTimes).toHaveBeenCalledWith('D:\\out\\clip_封面.mp4', 1764137437000)
    expect(mockedAnalyze).not.toHaveBeenCalled()
    expect(mockedRecover).not.toHaveBeenCalled()
  })

  it('syncSystemTime 失败时把原因带回去', async () => {
    const restore = modeADateRestore({
      fileTimes: {
        syncFileTimes: async () => ({
          ok: false,
          creationOk: false,
          modifyOk: true,
          error: '创建时间写入失败',
          ctime: null,
          mtime: null
        })
      } as never
    })
    await expect(restore.syncSystemTime?.('a.mp4', 1)).resolves.toEqual({
      ok: false,
      error: '系统时间同步失败：创建时间写入失败'
    })
  })
})
