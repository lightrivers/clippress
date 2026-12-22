import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 任务锁回归：压制/恢复的 async 任务体无论因何抛错（典型是 webContents.send
 * 在窗口销毁瞬间抛错），finally 都必须释放压缩锁，否则 App 会永久提示
 * 「已有任务正在运行」，只能重启。这里 mock 掉 electron 与真正的引擎。
 */
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
let failChannel: string | null = null

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  BrowserWindow: class {},
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
  },
  shell: { showItemInFolder: () => undefined, openPath: async () => '' }
}))

vi.mock('../src/core/compress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/compress')>()
  return { ...actual, compressFile: vi.fn() }
})

vi.mock('../src/core/recovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/recovery')>()
  return { ...actual, recoverAItem: vi.fn(), recoverBItem: vi.fn() }
})

import type { CompressResult } from '../src/core/compress'
import { compressFile } from '../src/core/compress'
import type { RecoveryResult } from '../src/core/recovery'
import { recoverAItem, recoverBItem } from '../src/core/recovery'
import { registerIpc } from '../src/main/ipc'
import { normalizeParams } from '../src/core/presets'
import { IPC } from '../src/shared/ipc'

const mockedCompress = vi.mocked(compressFile)
const mockedRecoverA = vi.mocked(recoverAItem)
const mockedRecoverB = vi.mocked(recoverBItem)

const DATE_MS = Date.parse('2026-11-24T08:39:11Z')
const dirs: string[] = []

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-ipc-compress-'))
  dirs.push(dir)
  return dir
}

function compressPayload(dir: string): Record<string, unknown> {
  return {
    items: [{ id: 'C1', path: path.join(dir, 'clip.mp4'), date: DATE_MS, name: 'clip.mp4' }],
    params: normalizeParams({ encoder: 'libx265', bit_depth: '10bit', crf: 30 }),
    settings: {
      outputMode: 'custom',
      customDir: dir,
      subdir: '',
      suffix: '',
      openFolder: false,
      protectOriginal: true
    }
  }
}

function cannedCompress(overrides: Partial<CompressResult> = {}): CompressResult {
  return {
    ok: true,
    src: 'D:\\in\\clip.mp4',
    dst: 'D:\\out\\clip.mp4',
    error: '',
    beforeSize: 1000,
    afterSize: 500,
    remuxed: false,
    timeSync: { ok: true, creationOk: true, modifyOk: true, error: '', ctime: DATE_MS, mtime: DATE_MS },
    command: [],
    ...overrides
  }
}

function cannedRecovery(overrides: Partial<RecoveryResult> = {}): RecoveryResult {
  return {
    ok: true,
    path: 'D:\\in\\clip.mp4',
    error: '',
    remuxed: false,
    elapsed: 0.1,
    timeSync: { ok: true, creationOk: true, modifyOk: true, error: '', ctime: DATE_MS, mtime: DATE_MS },
    beforeSize: 1000,
    afterSize: 900,
    ...overrides
  }
}

function invoke(channel: string, ...args: unknown[]): unknown {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`未注册通道：${channel}`)
  return fn({}, ...args)
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 1))
}

function sentFor(channel: string): Array<Record<string, unknown>> {
  return sent.filter((item) => item.channel === channel).map((item) => item.payload)
}

beforeAll(() => {
  registerIpc({
    win: {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: Record<string, unknown>) => {
          // 模拟窗口销毁瞬间 webContents.send 抛错（P1-5 的触发条件）。
          if (failChannel === channel) throw new Error('Object has been destroyed')
          sent.push({ channel, payload })
        }
      }
    },
    store: {},
    tools: async () => ({ ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }),
    whenFfmpegReady: async () => ({
      status: { ready: true, pending: false, message: '' },
      tools: { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
    }),
    ffmpeg: () => ({ ready: true, message: '' })
  } as unknown as Parameters<typeof registerIpc>[0])
})

beforeEach(() => {
  sent.length = 0
  failChannel = null
  mockedCompress.mockReset()
  mockedRecoverA.mockReset()
  mockedRecoverB.mockReset()
})

afterEach(() => {
  failChannel = null
})

afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('压制任务锁（compressAbort）', () => {
  it('任务中途 send 抛错后 finally 释放锁，后续任务可正常启动', async () => {
    const dir = tmpDir()
    mockedCompress.mockResolvedValue(cannedCompress({ dst: path.join(dir, 'clip.mp4') }))
    failChannel = IPC.compressProgress

    const first = await invoke(IPC.startCompress, compressPayload(dir))
    expect(first).toMatchObject({ ok: true, total: 1 })
    await flush()

    // 异常被兜住并补发 finished，任务锁必须已释放。
    const finished = sentFor(IPC.compressFinished)
    expect(finished).toHaveLength(1)
    expect(finished[0].fail).toBe(1)
    expect(String((finished[0].errors as string[])?.[0])).toContain('压制任务异常')

    failChannel = null
    const second = await invoke(IPC.startCompress, compressPayload(dir))
    expect(second).toMatchObject({ ok: true, total: 1 })
    await flush()
  })

  it('timeSync 失败会进入 IPC 载荷：进度事件带 timeSync、完成事件带 dateWarnings', async () => {
    const dir = tmpDir()
    mockedCompress.mockResolvedValue(
      cannedCompress({
        ok: false,
        dst: path.join(dir, 'clip.mp4'),
        error: '容器日期已写入，但文件系统时间同步失败：EPERM: SetFileTime 被拒绝',
        timeSync: {
          ok: false,
          creationOk: false,
          modifyOk: true,
          error: 'EPERM: SetFileTime 被拒绝',
          ctime: null,
          mtime: DATE_MS
        }
      })
    )

    const started = await invoke(IPC.startCompress, compressPayload(dir))
    expect(started).toMatchObject({ ok: true, total: 1 })
    await flush()

    const progress = sentFor(IPC.compressProgress)
    const last = progress[progress.length - 1]
    expect(last.phase).toBe('error')
    expect(last.timeSync).toEqual({ ok: false, error: 'EPERM: SetFileTime 被拒绝' })

    const finished = sentFor(IPC.compressFinished)
    expect(finished).toHaveLength(1)
    expect(finished[0].fail).toBe(1)
    expect((finished[0].dateWarnings as string[])[0]).toContain('clip.mp4')
    expect(String(finished[0].errors)).toContain('文件系统时间同步失败')
  })
})

describe('恢复任务锁（recoveryAbort）', () => {
  it('恢复任务中途 send 抛错后 finally 释放锁，后续恢复可再次启动', async () => {
    mockedRecoverA.mockResolvedValue(cannedRecovery())
    failChannel = IPC.recoveryProgress
    const items = [
      {
        id: 'R1',
        path: 'D:\\in\\clip.mp4',
        display: 'clip.mp4',
        action: 'sync',
        needsRemux: false,
        targetDate: DATE_MS
      }
    ]

    const first = await invoke(IPC.startRecovery, items, 'A')
    expect(first).toMatchObject({ ok: true, total: 1 })
    await flush()

    const finished = sentFor(IPC.recoveryFinished)
    expect(finished).toHaveLength(1)
    expect(finished[0].fail).toBe(1)
    expect(String((finished[0].errors as string[])?.[0])).toContain('恢复任务异常')

    failChannel = null
    const second = await invoke(IPC.startRecovery, items, 'A')
    expect(second).toMatchObject({ ok: true, total: 1 })
    await flush()
  })
})
