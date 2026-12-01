import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bundledBinDirs,
  executableNames,
  findBundledLocation,
  missingStatus,
  pathLocation,
  preliminaryStatus,
  probeBundled,
  probePath,
  toolsOf,
  type FfmpegLocation,
  type LocateEnv,
  type LocateRun
} from '../src/main/ffmpeg-locator'
import type { CaptureResult } from '../src/core/runner'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-loc-'))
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

function env(overrides: Partial<LocateEnv> = {}): LocateEnv {
  return {
    platform: 'win32',
    isPackaged: false,
    resourcesPath: path.join('C:', 'res'),
    appPath: path.join('C:', 'app'),
    cwd: path.join('C:', 'cwd'),
    ...overrides
  }
}

const VERSION_OK = 'ffmpeg version 9.0-essentials_build Copyright (c) 2000-2026'
const VERSION_NO_10BIT = 'Supported pixel formats: yuv420p yuv422p'

function capture(stdout: string, code = 0): CaptureResult {
  return { code, stdout, stderr: '' }
}

/** 按命令内容回放的假 runCapture。 */
function fakeRun(options: {
  version?: CaptureResult
  ffprobeVersion?: CaptureResult
  encoder?: CaptureResult
  calls?: string[][]
}): LocateRun {
  return async (cmd) => {
    options.calls?.push(cmd)
    if (cmd.includes('-version')) {
      const isProbe = path.basename(cmd[0]).startsWith('ffprobe')
      if (isProbe) return options.ffprobeVersion ?? options.version ?? capture(VERSION_OK)
      return options.version ?? capture(VERSION_OK)
    }
    if (cmd.some((part) => part === 'encoder=libx265')) {
      return options.encoder ?? capture('Supported pixel formats: yuv420p yuv420p10le')
    }
    return capture('', 1)
  }
}

describe('executableNames', () => {
  it('Windows 带 .exe，其它平台不带', () => {
    expect(executableNames('win32')).toEqual({ ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe' })
    expect(executableNames('darwin')).toEqual({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
  })
})

describe('bundledBinDirs', () => {
  it('打包后只看 process.resourcesPath/bin', () => {
    expect(bundledBinDirs(env({ isPackaged: true }))).toEqual([path.join('C:', 'res', 'bin')])
  })

  it('开发时依次看 appPath/resources/bin 与 cwd/resources/bin', () => {
    expect(bundledBinDirs(env())).toEqual([
      path.join('C:', 'app', 'resources', 'bin'),
      path.join('C:', 'cwd', 'resources', 'bin')
    ])
  })
})

describe('findBundledLocation（同步、不跑子进程）', () => {
  it('ffmpeg 与 ffprobe 都在时返回内置路径', () => {
    const dir = tempDir()
    touch(path.join(dir, 'resources', 'bin', 'ffmpeg.exe'))
    touch(path.join(dir, 'resources', 'bin', 'ffprobe.exe'))
    const found = findBundledLocation(env({ appPath: dir, cwd: dir }))
    expect(found).toEqual({
      ffmpegPath: path.join(dir, 'resources', 'bin', 'ffmpeg.exe'),
      ffprobePath: path.join(dir, 'resources', 'bin', 'ffprobe.exe'),
      source: 'bundled'
    })
  })

  it('只有 ffmpeg 缺 ffprobe 时不算可用（保持原行为）', () => {
    const dir = tempDir()
    touch(path.join(dir, 'resources', 'bin', 'ffmpeg.exe'))
    expect(findBundledLocation(env({ appPath: dir, cwd: dir }))).toBeNull()
  })

  it('打包模式用 resourcesPath/bin', () => {
    const dir = tempDir()
    touch(path.join(dir, 'bin', 'ffmpeg.exe'))
    touch(path.join(dir, 'bin', 'ffprobe.exe'))
    expect(findBundledLocation(env({ isPackaged: true, resourcesPath: dir }))?.source).toBe('bundled')
  })

  it('两个候选目录都空时返回 null', () => {
    const dir = tempDir()
    expect(findBundledLocation(env({ appPath: dir, cwd: dir }))).toBeNull()
  })
})

describe('preliminaryStatus / missingStatus', () => {
  it('初步状态：ready=true 但 pending=true，不声称 10bit', () => {
    const status = preliminaryStatus(pathLocation('win32'))
    expect(status.ready).toBe(true)
    expect(status.pending).toBe(true)
    expect(status.has10BitX265).toBe(false)
    expect(status.version).toBe('')
    expect(status.message).toContain('正在后台校验')
    expect(status.source).toBe('path')
  })

  it('内置候选的初步文案区分「内置」', () => {
    const location: FfmpegLocation = {
      ffmpegPath: 'C:\\bin\\ffmpeg.exe',
      ffprobePath: 'C:\\bin\\ffprobe.exe',
      source: 'bundled'
    }
    expect(preliminaryStatus(location).message).toContain('已找到内置 ffmpeg')
  })

  it('缺失状态沿用原有中文提示，且不是 pending', () => {
    const status = missingStatus()
    expect(status.ready).toBe(false)
    expect(status.pending).toBe(false)
    expect(status.source).toBe('missing')
    expect(status.message).toBe('未找到 ffmpeg/ffprobe：请运行 npm run prepare:ffmpeg 或安装到系统 PATH')
  })

  it('toolsOf 只取路径', () => {
    expect(toolsOf(pathLocation('linux'))).toEqual({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
  })
})

describe('probeBundled', () => {
  const location: FfmpegLocation = {
    ffmpegPath: 'C:\\bin\\ffmpeg.exe',
    ffprobePath: 'C:\\bin\\ffprobe.exe',
    source: 'bundled'
  }

  it('版本 + 10bit 都通过时给出最终状态', async () => {
    const status = await probeBundled(location, fakeRun({}))
    expect(status).not.toBeNull()
    expect(status?.ready).toBe(true)
    expect(status?.pending).toBe(false)
    expect(status?.version).toBe(VERSION_OK)
    expect(status?.has10BitX265).toBe(true)
    expect(status?.source).toBe('bundled')
    expect(status?.message).toBe(`内置 10-bit ffmpeg 已就绪 · ${VERSION_OK}`)
  })

  it('没有 yuv420p10le 时标记缺 10bit', async () => {
    const status = await probeBundled(location, fakeRun({ encoder: capture(VERSION_NO_10BIT) }))
    expect(status?.has10BitX265).toBe(false)
    expect(status?.message).toBe('内置 ffmpeg 已找到，但未检测到 libx265 10bit 能力')
  })

  it('-version 失败时返回 null，且不再探测编码器', async () => {
    const calls: string[][] = []
    const status = await probeBundled(
      location,
      fakeRun({ version: capture('', 1), calls })
    )
    expect(status).toBeNull()
    expect(calls.some((cmd) => cmd.includes('encoder=libx265'))).toBe(false)
  })

  it('子进程抛错时返回 null（不冒泡异常）', async () => {
    const status = await probeBundled(location, async () => {
      throw new Error('spawn ENOENT')
    })
    expect(status).toBeNull()
  })
})

describe('probePath', () => {
  it('ffmpeg 与 ffprobe 都能跑才算可用', async () => {
    const status = await probePath('win32', fakeRun({}))
    expect(status?.source).toBe('path')
    expect(status?.ready).toBe(true)
    expect(status?.ffmpegPath).toBe('ffmpeg.exe')
    expect(status?.message).toContain('系统 PATH ffmpeg 已就绪')
  })

  it('ffprobe 不可用时返回 null', async () => {
    const status = await probePath(
      'win32',
      fakeRun({ ffprobeVersion: capture('', 1) })
    )
    expect(status).toBeNull()
  })

  it('缺 10bit 时给出「预设 1 可能失败」的提示', async () => {
    const status = await probePath('win32', fakeRun({ encoder: capture(VERSION_NO_10BIT) }))
    expect(status?.has10BitX265).toBe(false)
    expect(status?.message).toBe('系统 ffmpeg 可用，但缺少 10-bit libx265：预设 1 可能失败')
  })
})
