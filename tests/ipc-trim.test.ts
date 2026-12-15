import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * IPC 层单测：mock 掉 electron 与真正跑 ffmpeg 的 trimFile，
 * 验证主进程注册的通道、参数校验、进度/完成事件，以及停止与互斥。
 * 媒体执行本身由 tests/e2e-trim.test.ts 负责。
 */
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []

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

vi.mock('../src/core/trim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/trim')>()
  return { ...actual, trimFile: vi.fn() }
})

vi.mock('../src/core/trim-frame', () => ({
  exportVideoFrame: vi.fn(),
  setVideoCover: vi.fn()
}))

vi.mock('../src/core/trim-preview', () => ({
  createTrimPreview: vi.fn(),
  cleanupPreviewCache: vi.fn()
}))

import type { TrimResult } from '../src/core/trim'
import { trimFile } from '../src/core/trim'
import { exportVideoFrame, setVideoCover } from '../src/core/trim-frame'
import { createTrimPreview } from '../src/core/trim-preview'
import { registerIpc } from '../src/main/ipc'
import { IPC } from '../src/shared/ipc'

const mockedTrimFile = vi.mocked(trimFile)
const mockedExportFrame = vi.mocked(exportVideoFrame)
const mockedSetCover = vi.mocked(setVideoCover)
const mockedCreatePreview = vi.mocked(createTrimPreview)

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-ipc-trim-'))
  tempDirs.push(dir)
  return dir
}

function canned(overrides: Partial<TrimResult> = {}): TrimResult {
  return {
    ok: true,
    src: 'D:\\in\\clip.mp4',
    outPath: 'D:\\in\\_裁剪\\clip_裁剪.mp4',
    error: '',
    requestedStartSec: 1.5,
    startSec: 1.1,
    endSec: 11.5,
    durationSec: 10.4,
    snapped: true,
    keyframeSec: 1.1,
    keyframeCount: 42,
    beforeSize: 1000,
    afterSize: 500,
    outputDurationSec: 10.41,
    firstPtsSec: 0,
    elapsed: 0.3,
    dateRestore: { attempted: false, ok: false, dateMs: null, error: '' },
    command: ['ffmpeg-bin'],
    ...overrides
  }
}

function invoke(channel: string, ...args: unknown[]): unknown {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`未注册通道：${channel}`)
  return fn({}, ...args)
}

async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 1))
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
          sent.push({ channel, payload })
        }
      }
    },
    store: {},
    // 启动改造后 Context.tools 是异步解析函数，whenFfmpegReady 给就绪快照
    tools: async () => ({ ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }),
    whenFfmpegReady: async () => ({
      status: { ready: true, pending: false, message: '' },
      tools: { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
    }),
    ffmpeg: { ready: true, message: '' }
  } as unknown as Parameters<typeof registerIpc>[0])
})

beforeEach(() => {
  sent.length = 0
  mockedTrimFile.mockReset()
})

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('裁剪 IPC 通道', () => {
  it('注册 trim:keyframes / trim:start / trim:stop 与进度、完成事件名', () => {
    expect(handlers.has(IPC.trimKeyframes)).toBe(true)
    expect(handlers.has(IPC.startTrim)).toBe(true)
    expect(handlers.has(IPC.stopTrim)).toBe(true)
    expect(IPC.trimProgress).toBe('trim:progress')
    expect(IPC.trimFinished).toBe('trim:finished')
  })

  it('参数不合法时不启动任务、不推送 start 事件', async () => {
    expect(await invoke(IPC.startTrim, { src: '', startSec: 0, endSec: 1, snap: 'prev' })).toEqual({
      ok: false,
      error: '没有指定要裁剪的文件'
    })
    const missing = path.join(tempDir(), 'nope.mp4')
    expect(
      await invoke(IPC.startTrim, { src: missing, startSec: 0, endSec: 1, snap: 'prev' })
    ).toMatchObject({ ok: false })
    expect(
      await invoke(IPC.startTrim, {
        src: path.join(tempDir(), 'a.mp4'),
        startSec: Number.NaN,
        endSec: 1,
        snap: 'prev'
      })
    ).toEqual({ ok: false, error: '入点/出点必须是数字' })
    const file = path.join(tempDir(), 'b.mp4')
    fs.writeFileSync(file, 'x')
    expect(
      await invoke(IPC.startTrim, { src: file, startSec: 0, endSec: 1, snap: 'middle' })
    ).toEqual({ ok: false, error: '吸附方向只能是 prev 或 next' })
    expect(sentFor(IPC.trimProgress)).toHaveLength(0)
    expect(mockedTrimFile).not.toHaveBeenCalled()
  })

  it('成功后推送 start→done 进度与 finished，并把引擎结果原样带回', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'clip.mp4')
    fs.writeFileSync(src, 'x')
    mockedTrimFile.mockImplementation(async (options) =>
      canned({ src, outPath: options.dst ?? canned().outPath })
    )

    const started = await invoke(IPC.startTrim, {
      src,
      startSec: 1.5,
      endSec: 11.5,
      snap: 'prev'
    })
    expect(started).toMatchObject({ ok: true })
    const outPath = (started as { outPath: string }).outPath
    expect(path.basename(outPath)).toBe('clip_裁剪.mp4')
    expect(path.dirname(outPath)).toBe(path.join(dir, '_裁剪'))

    await flush()
    const progress = sentFor(IPC.trimProgress)
    expect(progress[0].phase).toBe('start')
    expect(progress[progress.length - 1].phase).toBe('done')
    expect(progress[progress.length - 1].percent).toBe(100)

    const finished = sentFor(IPC.trimFinished)
    expect(finished).toHaveLength(1)
    expect(finished[0]).toMatchObject({
      ok: true,
      stopped: false,
      src,
      outPath,
      requestedStartSec: 1.5,
      startSec: 1.1,
      endSec: 11.5,
      outputDurationSec: 10.41,
      firstPtsSec: 0
    })
    // 引擎拿到的输出名与 startTrim 返回的一致，且入点/出点/吸附方向原样传入
    const passed = mockedTrimFile.mock.calls[0][0]
    expect(passed.dst).toBe(outPath)
    expect(passed.snap).toBe('prev')
    expect(passed.startSec).toBe(1.5)
    expect(passed.endSec).toBe(11.5)
  })

  it('停止时把 abort 传给引擎，finished 标记 stopped 并带错误原因', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'stop.mp4')
    fs.writeFileSync(src, 'x')
    mockedTrimFile.mockImplementation(
      (options) =>
        new Promise((resolve) => {
          const timer = setInterval(() => {
            if (options.signal?.aborted) {
              clearInterval(timer)
              resolve(canned({ src, ok: false, error: '已停止' }))
            }
          }, 5)
        })
    )

    await invoke(IPC.startTrim, { src, startSec: 0, endSec: 10, snap: 'prev' })
    await invoke(IPC.stopTrim)
    await flush(10)

    const finished = sentFor(IPC.trimFinished)
    expect(finished).toHaveLength(1)
    expect(finished[0]).toMatchObject({ ok: false, stopped: true, error: '已停止' })
    expect(sentFor(IPC.trimProgress).some((event) => event.phase === 'stopped')).toBe(true)
  })

  it('同一条任务未结束时拒绝第二条', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'busy.mp4')
    fs.writeFileSync(src, 'x')
    const gate: { release: (() => void) | null } = { release: null }
    mockedTrimFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(canned({ src }))
        })
    )

    const first = await invoke(IPC.startTrim, { src, startSec: 0, endSec: 5, snap: 'prev' })
    expect(first).toMatchObject({ ok: true })
    const second = await invoke(IPC.startTrim, { src, startSec: 0, endSec: 5, snap: 'prev' })
    expect(second).toEqual({ ok: false, error: '已有裁剪任务正在运行' })
    gate.release?.()
    await flush()
  })

  it('keyframes 通道在探测失败时返回中文错误而不是抛出', async () => {
    const missing = path.join(tempDir(), 'missing.mp4')
    expect(await invoke(IPC.trimKeyframes, missing)).toMatchObject({
      keyframes: [],
      error: expect.stringContaining('文件不存在')
    } as unknown as Record<string, unknown>)
  })

  /* ---- 1.2.8：导出当前帧 / 设封面 ---- */

  it('注册 trim:exportFrame / trim:setCover 两个新通道', () => {
    expect(IPC.exportTrimFrame).toBe('trim:exportFrame')
    expect(IPC.setTrimCover).toBe('trim:setCover')
    expect(handlers.has(IPC.exportTrimFrame)).toBe(true)
    expect(handlers.has(IPC.setTrimCover)).toBe(true)
  })

  it('导出当前帧：参数不合法时直接给中文错误，不调用引擎', async () => {
    expect(await invoke(IPC.exportTrimFrame, null)).toMatchObject({
      ok: false,
      format: 'jpg',
      error: '导出参数不合法'
    })
    expect(await invoke(IPC.exportTrimFrame, { src: '  ', timeSec: 1, format: 'jpg' })).toEqual({
      ok: false,
      format: 'jpg',
      error: '没有指定要导出的视频'
    })
    expect(
      await invoke(IPC.exportTrimFrame, { src: 'a.mp4', timeSec: Number.NaN, format: 'png' })
    ).toEqual({ ok: false, format: 'png', error: '当前时间点不合法' })
    expect(mockedExportFrame).not.toHaveBeenCalled()
  })

  it('导出当前帧：合法参数转成引擎入参（inputPath/tools），结果原样返回', async () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    mockedExportFrame.mockResolvedValue({
      ok: true,
      outputPath: path.join(dir, '_裁剪', 'a_00m01s.jpg'),
      format: 'jpg',
      width: 1920,
      height: 1080,
      sizeBytes: 1234
    })
    const result = await invoke(IPC.exportTrimFrame, {
      src,
      timeSec: 1.5,
      format: 'jpg',
      outDir: dir,
      customBaseName: '晨跑'
    })
    expect(result).toMatchObject({ ok: true, format: 'jpg', width: 1920, sizeBytes: 1234 })
    const passed = mockedExportFrame.mock.calls[0][0]
    expect(passed.inputPath).toBe(src)
    expect(passed.timeSec).toBe(1.5)
    expect(passed.format).toBe('jpg')
    expect(passed.outDir).toBe(dir)
    expect(passed.customBaseName).toBe('晨跑')
    expect(passed.tools).toEqual({ ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' })
  })

  it('设封面：非法参数不落地，合法参数带上日期恢复钩子', async () => {
    expect(await invoke(IPC.setTrimCover, null)).toEqual({ ok: false, error: '封面参数不合法' })
    expect(await invoke(IPC.setTrimCover, { src: '', coverTimeSec: 1 })).toEqual({
      ok: false,
      error: '没有指定要设封面的视频'
    })
    expect(
      await invoke(IPC.setTrimCover, { src: 'a.mp4', coverTimeSec: Number.NaN })
    ).toEqual({ ok: false, error: '封面时间点不合法' })
    expect(mockedSetCover).not.toHaveBeenCalled()

    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    mockedSetCover.mockResolvedValue({
      ok: true,
      outputPath: path.join(dir, '_裁剪', 'a_封面.mp4'),
      dateRestored: true
    })
    const result = await invoke(IPC.setTrimCover, {
      src,
      coverTimeSec: 12.5,
      outDir: dir,
      customBaseName: '封面帧',
      restoreDate: true
    })
    expect(result).toMatchObject({ ok: true, dateRestored: true })
    const passed = mockedSetCover.mock.calls[0][0]
    expect(passed.inputPath).toBe(src)
    expect(passed.coverTimeSec).toBe(12.5)
    expect(passed.customBaseName).toBe('封面帧')
    expect(passed.restoreDate).toBe(true)
    // 1.2.9 向后兼容：没传 inPlace 时仍是「仅设封面并另存」
    expect(passed.inPlace).toBe(false)
    // 日期恢复钩子由主进程注入（带 fileTimes），封面重封装才不会丢系统时间同步
    expect(passed.dateRestore).toBeTruthy()
  })

  it('兼容预览：注册 createTrimPreview / cancelTrimPreview 通道并校验空路径与传递 AbortSignal', async () => {
    expect(handlers.has(IPC.createTrimPreview)).toBe(true)
    expect(handlers.has(IPC.cancelTrimPreview)).toBe(true)

    expect(await invoke(IPC.createTrimPreview, '  ')).toEqual({
      ok: false,
      previewPath: '',
      cached: false,
      error: '没有指定要预览的视频'
    })
    expect(mockedCreatePreview).not.toHaveBeenCalled()

    mockedCreatePreview.mockResolvedValue({
      ok: true,
      previewPath: 'C:\\tmp\\preview.mp4',
      cached: false
    })
    const res = await invoke(IPC.createTrimPreview, 'D:\\in\\hevc.mp4')
    expect(res).toEqual({
      ok: true,
      previewPath: 'C:\\tmp\\preview.mp4',
      cached: false
    })
    expect(mockedCreatePreview).toHaveBeenCalledWith(
      expect.objectContaining({
        src: 'D:\\in\\hevc.mp4',
        tools: { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' },
        signal: expect.any(AbortSignal)
      })
    )
    await expect(invoke(IPC.cancelTrimPreview)).resolves.toBeUndefined()
  })
})
