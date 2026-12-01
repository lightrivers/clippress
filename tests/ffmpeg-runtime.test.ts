import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  commandBlockReason,
  createFfmpegRuntime,
  DEFAULT_READY_TIMEOUT_MS,
  type FfmpegRuntimeDeps
} from '../src/main/ffmpeg-runtime'
import { missingStatus, preliminaryStatus, pathLocation } from '../src/main/ffmpeg-locator'
import type { LocateEnv, LocateRun } from '../src/main/ffmpeg-locator'
import type { CaptureResult } from '../src/core/runner'
import type { GpuInfo } from '../src/shared/types'
import type { ToolPaths } from '../src/core/tools'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-rt-'))
  tempDirs.push(dir)
  return dir
}

function touch(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const VERSION_OK = 'ffmpeg version 9.0-test Copyright (c) 2000-2026'
const ENCODER_10BIT = 'Supported pixel formats: yuv420p yuv420p10le'

function capture(stdout: string, code = 0): CaptureResult {
  return { code, stdout, stderr: '' }
}

/** 一个只认内置目录的假 runCapture：内置成功、PATH 也成功。 */
function okRun(bundledDir?: string): LocateRun {
  return async (cmd) => {
    if (cmd.includes('-version')) return capture(VERSION_OK)
    if (cmd.some((part) => part === 'encoder=libx265')) return capture(ENCODER_10BIT)
    return capture('', 1)
  }
}

function envWithBundled(dir: string): LocateEnv {
  return {
    platform: 'win32',
    isPackaged: false,
    resourcesPath: path.join(dir, 'res'),
    appPath: dir,
    cwd: dir
  }
}

function makeBundled(dir: string): { ffmpeg: string; ffprobe: string } {
  const bin = path.join(dir, 'resources', 'bin')
  const ffmpeg = path.join(bin, 'ffmpeg.exe')
  const ffprobe = path.join(bin, 'ffprobe.exe')
  touch(ffmpeg)
  touch(ffprobe)
  return { ffmpeg, ffprobe }
}

function emptyEnv(dir: string): LocateEnv {
  return {
    platform: 'win32',
    isPackaged: false,
    resourcesPath: path.join(dir, 'res'),
    appPath: dir,
    cwd: dir
  }
}

async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const NVIDIA: GpuInfo = { vendor: 'nvidia', hevc: true, hevc10: true, h264: true, label: '显卡 NVIDIA · HEVC 10bit' }

describe('createFfmpegRuntime · 初步状态', () => {
  it('start() 之前就有可用的初步状态，指向内置目录', () => {
    const dir = tempDir()
    const bundled = makeBundled(dir)
    const runtime = createFfmpegRuntime({ env: envWithBundled(dir), run: okRun() })
    const status = runtime.status()
    expect(status.ready).toBe(true)
    expect(status.pending).toBe(true)
    expect(status.source).toBe('bundled')
    expect(runtime.tools()).toEqual({ ffmpeg: bundled.ffmpeg, ffprobe: bundled.ffprobe })
    expect(runtime.isSettled()).toBe(false)
  })

  it('探测完成后推送一次最终状态，pending 变 false 且带真实版本', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const pushed: string[] = []
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: okRun(),
      onStatus: (status) => pushed.push(`${status.source}:${status.pending}:${status.version}`)
    })
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.pending).toBe(false)
    expect(snapshot.status.version).toBe(VERSION_OK)
    expect(snapshot.status.has10BitX265).toBe(true)
    expect(pushed).toEqual([`bundled:false:${VERSION_OK}`])
    expect(runtime.isSettled()).toBe(true)
  })

  it('没有内置目录时先给 PATH 初步状态，再校验 PATH', async () => {
    const dir = tempDir()
    const runtime = createFfmpegRuntime({ env: emptyEnv(dir), run: okRun() })
    expect(runtime.status().source).toBe('path')
    expect(runtime.status().pending).toBe(true)
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.source).toBe('path')
    expect(snapshot.status.ready).toBe(true)
    expect(snapshot.status.pending).toBe(false)
    expect(snapshot.tools).toEqual({ ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe' })
  })
})

describe('createFfmpegRuntime · 回退与失败', () => {
  it('内置 ffmpeg 跑不起来时回退 PATH', async () => {
    const dir = tempDir()
    const bundled = makeBundled(dir)
    const run: LocateRun = async (cmd) => {
      if (cmd[0] === bundled.ffmpeg) return capture('', 1)
      if (cmd.includes('-version')) return capture(VERSION_OK)
      if (cmd.some((part) => part === 'encoder=libx265')) return capture(ENCODER_10BIT)
      return capture('', 1)
    }
    const runtime = createFfmpegRuntime({ env: envWithBundled(dir), run })
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.source).toBe('path')
    expect(snapshot.status.ready).toBe(true)
    expect(snapshot.tools.ffmpeg).toBe('ffmpeg.exe')
  })

  it('内置和 PATH 都不可用 → 缺失状态（ready=false、pending=false、沿用中文提示）', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const pushed: string[] = []
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: async () => capture('', 1),
      onStatus: (status) => pushed.push(status.message)
    })
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.ready).toBe(false)
    expect(snapshot.status.pending).toBe(false)
    expect(snapshot.status.source).toBe('missing')
    expect(snapshot.status.message).toBe(
      '未找到 ffmpeg/ffprobe：请运行 npm run prepare:ffmpeg 或安装到系统 PATH'
    )
    // 工具路径回退成 PATH 命令名（与原实现一致）
    expect(snapshot.tools).toEqual({ ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe' })
    expect(pushed).toEqual([snapshot.status.message])
  })

  it('探测过程中抛异常也会收敛成缺失状态，不会留下未处理异常', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: async () => {
        throw new Error('spawn 失败')
      }
    })
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.ready).toBe(false)
    expect(snapshot.status.pending).toBe(false)
  })

  it('whenReady 超时返回当前（pending）快照，不会无限等待', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: () => new Promise<CaptureResult>(() => undefined)
    })
    runtime.start()
    const snapshot = await runtime.whenReady(20)
    expect(snapshot.status.pending).toBe(true)
    expect(snapshot.status.ready).toBe(true)
  })

  it('未调用 start() 时 whenReady 会按需启动（不会干等超时）', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({ env: envWithBundled(dir), run: okRun() })
    expect(runtime.isSettled()).toBe(false)
    const snapshot = await runtime.whenReady(2000)
    expect(runtime.isSettled()).toBe(true)
    expect(snapshot.status.pending).toBe(false)
    expect(snapshot.status.ready).toBe(true)
  })

  it('默认超时是 10 秒', () => {
    expect(DEFAULT_READY_TIMEOUT_MS).toBe(10_000)
  })
})

describe('createFfmpegRuntime · 显卡', () => {
  it('显卡检测等窗口门放行后才开始，并合并进状态与 tools.gpuVendor', async () => {
    const dir = tempDir()
    makeBundled(dir)
    let releaseGate: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const detectedTools: ToolPaths[] = []
    const pushedGpu: GpuInfo[] = []
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: okRun(),
      waitForWindow: () => gate,
      detectGpu: async (tools) => {
        detectedTools.push(tools)
        return NVIDIA
      },
      onGpu: (gpu) => pushedGpu.push(gpu)
    })
    runtime.start()
    await runtime.ready()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(detectedTools).toEqual([])

    releaseGate()
    await until(() => pushedGpu.length === 1)
    expect(pushedGpu[0]).toEqual(NVIDIA)
    expect(runtime.status().gpu).toEqual(NVIDIA)
    expect(runtime.tools().gpuVendor).toBe('nvidia')
  })

  it('ffmpeg 缺失时不跑显卡检测，直接给出「缺少 ffmpeg」', async () => {
    const dir = tempDir()
    const gpuCalls: number[] = []
    const pushedGpu: GpuInfo[] = []
    const runtime = createFfmpegRuntime({
      env: emptyEnv(dir),
      run: async () => capture('', 1),
      detectGpu: async () => {
        gpuCalls.push(1)
        return NVIDIA
      },
      onGpu: (gpu) => pushedGpu.push(gpu)
    })
    runtime.start()
    await runtime.ready()
    await until(() => pushedGpu.length === 1)
    expect(gpuCalls).toEqual([])
    expect(pushedGpu[0].label).toBe('缺少 ffmpeg，无法检测显卡')
    expect(pushedGpu[0].vendor).toBeNull()
  })

  it('探测结束后再 setGpu 也不会丢掉探测结果，并保留 gpuVendor', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({ env: envWithBundled(dir), run: okRun(), waitForWindow: async () => undefined, detectGpu: async () => NVIDIA })
    runtime.start()
    await runtime.ready()
    await until(() => runtime.status().gpu !== null)
    runtime.setGpu({ vendor: 'amd', hevc: true, hevc10: false, h264: true, label: '显卡 AMD · HEVC 8bit' })
    expect(runtime.status().ready).toBe(true)
    expect(runtime.status().has10BitX265).toBe(true)
    expect(runtime.tools().gpuVendor).toBe('amd')
  })

  it('探测前拿到的 gpuVendor 会在探测结束后保留', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({ env: envWithBundled(dir), run: okRun() })
    runtime.setGpu(NVIDIA)
    expect(runtime.status().pending).toBe(true)
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.gpu).toEqual(NVIDIA)
    expect(snapshot.tools.gpuVendor).toBe('nvidia')
  })

  it('推送回调抛异常不会打断状态机（不留未处理 rejection）', async () => {
    const dir = tempDir()
    makeBundled(dir)
    const runtime = createFfmpegRuntime({
      env: envWithBundled(dir),
      run: okRun(),
      waitForWindow: async () => undefined,
      detectGpu: async () => NVIDIA,
      onStatus: () => {
        throw new Error('窗口已销毁')
      },
      onGpu: () => {
        throw new Error('窗口已销毁')
      }
    })
    runtime.start()
    const snapshot = await runtime.ready()
    expect(snapshot.status.pending).toBe(false)
    expect(snapshot.status.ready).toBe(true)
    // 显卡结果仍然并入了状态（推送失败不影响合并）
    await until(() => runtime.status().gpu !== null)
    expect(runtime.status().gpu).toEqual(NVIDIA)
  })
})

describe('commandBlockReason（危险操作安全门）', () => {
  it('pending 时拦截', () => {
    expect(commandBlockReason(preliminaryStatus(pathLocation('win32')))).toBe('正在定位 ffmpeg，请稍候再试')
  })

  it('缺失时把原有中文提示当原因返回', () => {
    const status = missingStatus()
    expect(commandBlockReason(status)).toBe(status.message)
  })

  it('就绪且探测完成时放行', () => {
    expect(
      commandBlockReason({
        ready: true,
        pending: false,
        ffmpegPath: 'ffmpeg.exe',
        ffprobePath: 'ffprobe.exe',
        version: VERSION_OK,
        has10BitX265: true,
        source: 'bundled',
        message: 'ok',
        gpu: null
      })
    ).toBeNull()
  })
})

describe('FfmpegRuntimeDeps 类型可用', () => {
  it('deps 可只给 env（其余全部可选）', () => {
    const dir = tempDir()
    const deps: FfmpegRuntimeDeps = { env: emptyEnv(dir) }
    expect(createFfmpegRuntime(deps).status().pending).toBe(true)
  })
})
