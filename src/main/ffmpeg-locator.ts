import fs from 'node:fs'
import path from 'node:path'
import type { FfmpegStatus } from '../shared/types'
import type { ToolPaths } from '../core/tools'
import { runCapture, type CaptureResult } from '../core/runner'

/**
 * ffmpeg / ffprobe 定位。
 *
 * 启动路径分两步，目标是「窗口不等定位」：
 * 1. `findBundledLocation()`：只做 existsSync，同步、不跑子进程，用来立刻给出初步状态；
 * 2. `probeBundled()` / `probePath()`：后台跑 `-version` 与 `-h encoder=libx265` 补全版本与 10bit 能力。
 *
 * 本模块刻意不 import electron：候选目录通过 `LocateEnv` 注入，便于单元测试。
 */

export type LocateRun = (cmd: string[], timeoutMs?: number) => Promise<CaptureResult>

export interface LocateEnv {
  platform: string
  isPackaged: boolean
  /** 打包后 ffmpeg 在 process.resourcesPath\bin。 */
  resourcesPath: string
  /** 开发时 ffmpeg 在 <appPath>\resources\bin。 */
  appPath: string
  /** 兜底：从 cwd 找 <cwd>\resources\bin。 */
  cwd: string
}

export interface FfmpegLocation {
  ffmpegPath: string
  ffprobePath: string
  source: 'bundled' | 'path'
}

const PROBE_TIMEOUT_MS = 20_000

export function executableNames(platform: string = process.platform): {
  ffmpeg: string
  ffprobe: string
} {
  const suffix = platform === 'win32' ? '.exe' : ''
  return { ffmpeg: `ffmpeg${suffix}`, ffprobe: `ffprobe${suffix}` }
}

/** 内置 ffmpeg 的候选目录（按优先级），不检查文件是否存在。 */
export function bundledBinDirs(env: LocateEnv): string[] {
  if (env.isPackaged) return [path.join(env.resourcesPath, 'bin')]
  return [path.join(env.appPath, 'resources', 'bin'), path.join(env.cwd, 'resources', 'bin')]
}

/**
 * 同步定位内置 ffmpeg：只看 ffmpeg/ffprobe 两个文件是否存在。
 * 这是「窗口先出来」的关键——不 spawn 任何子进程，通常 <1ms。
 */
export function findBundledLocation(env: LocateEnv): FfmpegLocation | null {
  const names = executableNames(env.platform)
  for (const dir of bundledBinDirs(env)) {
    const ffmpegPath = path.join(dir, names.ffmpeg)
    const ffprobePath = path.join(dir, names.ffprobe)
    try {
      if (fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath)) {
        return { ffmpegPath, ffprobePath, source: 'bundled' }
      }
    } catch {
      /* 权限等问题当作这个候选不可用 */
    }
  }
  return null
}

/** PATH 回退：只给命令名，是否真的可用由 probePath() 验证。 */
export function pathLocation(platform: string = process.platform): FfmpegLocation {
  const names = executableNames(platform)
  return { ffmpegPath: names.ffmpeg, ffprobePath: names.ffprobe, source: 'path' }
}

export function toolsOf(location: FfmpegLocation): ToolPaths {
  return { ffmpeg: location.ffmpegPath, ffprobe: location.ffprobePath }
}

/** 初步状态：路径已确定，但版本 / 10bit 还没测。`ready` 表示「初步可用」。 */
export function preliminaryStatus(location: FfmpegLocation): FfmpegStatus {
  return {
    ready: true,
    ffmpegPath: location.ffmpegPath,
    ffprobePath: location.ffprobePath,
    version: '',
    has10BitX265: false,
    source: location.source,
    pending: true,
    gpu: null,
    message:
      location.source === 'bundled'
        ? '已找到内置 ffmpeg，正在后台校验版本与 10bit 能力…'
        : '正在后台校验系统 PATH 中的 ffmpeg…'
  }
}

/** 找不到 ffmpeg 时的状态（沿用原有中文提示）。 */
export function missingStatus(): FfmpegStatus {
  return {
    ready: false,
    ffmpegPath: '',
    ffprobePath: '',
    version: '',
    has10BitX265: false,
    source: 'missing',
    pending: false,
    gpu: null,
    message: '未找到 ffmpeg/ffprobe：请运行 npm run prepare:ffmpeg 或安装到系统 PATH'
  }
}

async function works(
  run: LocateRun,
  cmd: string,
  args: string[]
): Promise<{ ok: boolean; out: string }> {
  try {
    const cp = await run([cmd, ...args], PROBE_TIMEOUT_MS)
    return { ok: cp.code === 0, out: `${cp.stdout}\n${cp.stderr}` }
  } catch {
    return { ok: false, out: '' }
  }
}

function statusFromProbe(
  location: FfmpegLocation,
  versionOut: string,
  encoderOut: string
): FfmpegStatus {
  const has10Bit = /yuv420p10le/i.test(encoderOut)
  const versionLine = versionOut.split(/\r?\n/)[0] || 'ffmpeg'
  if (location.source === 'bundled') {
    return {
      ready: true,
      ffmpegPath: location.ffmpegPath,
      ffprobePath: location.ffprobePath,
      version: versionLine,
      has10BitX265: has10Bit,
      source: 'bundled',
      pending: false,
      gpu: null,
      message: has10Bit
        ? `内置 10-bit ffmpeg 已就绪 · ${versionLine}`
        : '内置 ffmpeg 已找到，但未检测到 libx265 10bit 能力'
    }
  }
  return {
    ready: true,
    ffmpegPath: location.ffmpegPath,
    ffprobePath: location.ffprobePath,
    version: versionLine,
    has10BitX265: has10Bit,
    source: 'path',
    pending: false,
    gpu: null,
    message: has10Bit
      ? `系统 PATH ffmpeg 已就绪 · ${versionLine}`
      : '系统 ffmpeg 可用，但缺少 10-bit libx265：预设 1 可能失败'
  }
}

/**
 * 后台校验内置 ffmpeg：`-version` 必须成功，再测 libx265 是否支持 10bit。
 * 返回 null 表示这个候选不可用（调用方继续尝试 PATH）。
 */
export async function probeBundled(
  location: FfmpegLocation,
  run: LocateRun = runCapture
): Promise<FfmpegStatus | null> {
  const version = await works(run, location.ffmpegPath, ['-version'])
  if (!version.ok) return null
  const encoder = await works(run, location.ffmpegPath, ['-hide_banner', '-h', 'encoder=libx265'])
  return statusFromProbe(location, version.out, encoder.out)
}

/**
 * 后台校验 PATH 里的 ffmpeg/ffprobe：两个都必须能跑，再测 10bit。
 * 返回 null 表示 PATH 也不可用。
 */
export async function probePath(
  platform: string = process.platform,
  run: LocateRun = runCapture
): Promise<FfmpegStatus | null> {
  const location = pathLocation(platform)
  const version = await works(run, location.ffmpegPath, ['-version'])
  if (!version.ok) return null
  const probeVersion = await works(run, location.ffprobePath, ['-version'])
  if (!probeVersion.ok) return null
  const encoder = await works(run, location.ffmpegPath, ['-hide_banner', '-h', 'encoder=libx265'])
  return statusFromProbe(location, version.out, encoder.out)
}
