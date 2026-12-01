import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import type { AppSettings, CompressStartPayload, FfmpegStatus, RecoveryItem } from '../src/shared/types'
import type { ToolPaths } from '../src/core/tools'
import { normalizeParams } from '../src/core/presets'
import { preliminaryStatus, pathLocation, missingStatus } from '../src/main/ffmpeg-locator'
import type { FfmpegSnapshot } from '../src/main/ffmpeg-runtime'

/**
 * 启动顺序改造后的 IPC 安全门集成测试（electron 用最小桩替换）：
 * tools 未就绪时，压制 / 试压必须被拦截；就绪后同一入口必须能正常进入原有流程。
 */
const stub = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; payload: unknown }>
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0-test', getPath: () => os.tmpdir(), isPackaged: false },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      stub.handlers.set(channel, fn)
    },
    removeHandler: (channel: string): void => {
      stub.handlers.delete(channel)
    }
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {
    openExternal: async () => undefined,
    showItemInFolder: () => undefined,
    openPath: async () => ''
  },
  BrowserWindow: class {}
}))

const { registerIpc } = await import('../src/main/ipc')

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-ipc-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  stub.handlers.clear()
  stub.sent.length = 0
})

const TOOLS: ToolPaths = { ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe' }

const SETTINGS: AppSettings = {
  outputMode: 'custom',
  customDir: '',
  subdir: '_out',
  suffix: '_REC',
  includeSubdir: true,
  openFolder: false,
  preferFilename: true,
  lastManualDate: '',
  accel: 'cpu',
  protectOriginal: true
}

function contextWith(status: FfmpegStatus, customDir: string): Parameters<typeof registerIpc>[0] {
  const snapshot: FfmpegSnapshot = { status, tools: TOOLS }
  return {
    win: {
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => stub.sent.push({ channel, payload }) }
    } as never,
    store: {
      getPresets: () => [],
      getSettings: () => ({ ...SETTINGS, customDir }),
      saveSettings: (patch: AppSettings) => patch,
      savePresets: () => [],
      resetPresets: () => []
    } as never,
    tools: async () => TOOLS,
    ffmpeg: () => status,
    whenFfmpegReady: async () => snapshot
  }
}

function payload(customDir: string): CompressStartPayload {
  return {
    items: [{ id: 'C_1', path: path.join(customDir, 'missing-source.mp4'), date: null, name: 'missing-source.mp4' }],
    params: normalizeParams(null),
    settings: {
      outputMode: 'custom',
      customDir,
      subdir: '_out',
      suffix: '_REC',
      openFolder: false,
      protectOriginal: true
    }
  }
}

function handler(channel: string): (...args: unknown[]) => unknown {
  const fn = stub.handlers.get(channel)
  if (!fn) throw new Error(`没有注册 handler: ${channel}`)
  return fn
}

function recoveryItem(overrides: Partial<RecoveryItem> = {}): RecoveryItem {
  return {
    id: 'R_1',
    path: path.join(os.tmpdir(), 'clippress-missing-recovery.mp4'),
    display: 'clippress-missing-recovery.mp4',
    mode: 'A',
    targetDate: 1_795_000_000_000,
    dateSource: '文件名',
    action: 'sync',
    needsRemux: false,
    checked: true,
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
    detail: '',
    ...overrides
  }
}

async function until(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('IPC 安全门 · tools 未就绪', () => {
  it('pending 时 startCompress 被拦住，且不会产生任何进度事件', async () => {
    const dir = tempDir()
    const pending = preliminaryStatus(pathLocation('win32'))
    registerIpc(contextWith(pending, dir))

    const result = await handler(IPC.startCompress)(undefined, payload(dir))
    expect(result).toEqual({ ok: false, error: '正在定位 ffmpeg，请稍候再试' })
    expect(stub.sent).toEqual([])
    expect(fs.existsSync(path.join(dir, '_out'))).toBe(false)
  })

  it('pending 时 sampleEstimate 被拦住（不跑试压）', async () => {
    const dir = tempDir()
    registerIpc(contextWith(preliminaryStatus(pathLocation('win32')), dir))
    const result = await handler(IPC.sampleEstimate)(undefined, path.join(dir, 'a.mp4'), normalizeParams(null))
    expect(result).toEqual({ ok: false, mb: 0, error: '正在定位 ffmpeg，请稍候再试' })
  })

  it('ffmpeg 缺失时把原有中文提示当错误返回', async () => {
    const dir = tempDir()
    const missing = missingStatus()
    registerIpc(contextWith(missing, dir))
    const result = (await handler(IPC.startCompress)(undefined, payload(dir))) as {
      ok: boolean
      error: string
    }
    expect(result.ok).toBe(false)
    expect(result.error).toBe(missing.message)
    expect(stub.sent).toEqual([])
  })

  it('startup 快照里带 pending，界面据此显示「检测中」', async () => {
    const dir = tempDir()
    const pending = preliminaryStatus(pathLocation('win32'))
    registerIpc(contextWith(pending, dir))
    const state = (await handler(IPC.startup)(undefined)) as { ffmpeg: FfmpegStatus }
    expect(state.ffmpeg.pending).toBe(true)
    expect(state.ffmpeg.ready).toBe(true)
  })

  it('pending 时「需要 remux」的恢复被拦住', async () => {
    const dir = tempDir()
    registerIpc(contextWith(preliminaryStatus(pathLocation('win32')), dir))
    const result = await handler(IPC.startRecovery)(
      undefined,
      [recoveryItem({ needsRemux: true, action: 'remux' })],
      'A'
    )
    expect(result).toEqual({ ok: false, error: '正在定位 ffmpeg，请稍候再试' })
    expect(stub.sent).toEqual([])
  })

  it('pending 时「仅同步系统时间」的恢复不被拦（保持免 ffmpeg 语义）', async () => {
    const dir = tempDir()
    registerIpc(contextWith(preliminaryStatus(pathLocation('win32')), dir))
    const result = (await handler(IPC.startRecovery)(undefined, [recoveryItem()], 'A')) as {
      ok: boolean
      total?: number
    }
    expect(result).toEqual({ ok: true, total: 1 })
    await until(() => stub.sent.some((event) => event.channel === IPC.recoveryFinished))
    const finished = stub.sent.find((event) => event.channel === IPC.recoveryFinished)?.payload as {
      ok: number
      fail: number
      total: number
    }
    expect(finished.total).toBe(1)
    // 文件不存在 → 逐条失败，但流程本身没被安全门拦住
    expect(finished.fail).toBe(1)
  })
})

describe('IPC 安全门 · tools 就绪', () => {
  it('probeFiles 通过延迟解析的 tools 工作（缺文件 → 逐条错误，不抛异常）', async () => {
    const dir = tempDir()
    registerIpc(contextWith(preliminaryStatus(pathLocation('win32')), dir))
    const items = (await handler(IPC.probeFiles)(undefined, [path.join(dir, 'missing.mp4')])) as Array<{
      checked: boolean
      statusState: string
    }>
    expect(items).toHaveLength(1)
    expect(items[0].checked).toBe(false)
    expect(items[0].statusState).toBe('error')
  })

  it('就绪后同一入口能进入原有压制流程（源文件缺失 → 逐条报错而不是被门拦住）', async () => {
    const dir = tempDir()
    const ready: FfmpegStatus = {
      ready: true,
      pending: false,
      ffmpegPath: 'ffmpeg.exe',
      ffprobePath: 'ffprobe.exe',
      version: 'ffmpeg version 9.0-test',
      has10BitX265: true,
      source: 'bundled',
      message: 'ok',
      gpu: null
    }
    registerIpc(contextWith(ready, dir))

    const result = (await handler(IPC.startCompress)(undefined, payload(dir))) as {
      ok: boolean
      total?: number
    }
    expect(result).toEqual({ ok: true, total: 1 })

    await until(() => stub.sent.some((event) => event.channel === IPC.compressFinished))
    const finished = stub.sent.find((event) => event.channel === IPC.compressFinished)?.payload as {
      ok: number
      fail: number
      total: number
    }
    expect(finished.total).toBe(1)
    expect(finished.ok).toBe(0)
    expect(finished.fail).toBe(1)
  })
})
