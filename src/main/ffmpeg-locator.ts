import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { FfmpegStatus } from '../shared/types'
import type { ToolPaths } from '../core/tools'
import { runCapture } from '../core/runner'

function executableNames(): { ffmpeg: string; ffprobe: string } {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  return { ffmpeg: `ffmpeg${suffix}`, ffprobe: `ffprobe${suffix}` }
}

function candidateDirs(): Array<{ dir: string; source: 'bundled' }> {
  const names = executableNames()
  const dirs: string[] = []
  if (app.isPackaged) {
    dirs.push(path.join(process.resourcesPath, 'bin'))
  } else {
    dirs.push(path.join(app.getAppPath(), 'resources', 'bin'))
    dirs.push(path.join(process.cwd(), 'resources', 'bin'))
  }
  return dirs
    .filter((dir) => fs.existsSync(path.join(dir, names.ffmpeg)))
    .map((dir) => ({ dir, source: 'bundled' as const }))
}

async function works(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const cp = await runCapture([cmd, ...args], 20_000)
    return { ok: cp.code === 0, out: `${cp.stdout}\n${cp.stderr}` }
  } catch {
    return { ok: false, out: '' }
  }
}

export async function locateFfmpeg(): Promise<{
  status: FfmpegStatus
  tools: ToolPaths
}> {
  const names = executableNames()

  for (const { dir } of candidateDirs()) {
    const ffmpeg = path.join(dir, names.ffmpeg)
    const ffprobe = path.join(dir, names.ffprobe)
    if (!fs.existsSync(ffprobe)) continue
    const version = await works(ffmpeg, ['-version'])
    if (!version.ok) continue
    const encoder = await works(ffmpeg, ['-hide_banner', '-h', 'encoder=libx265'])
    const has10Bit = /yuv420p10le/i.test(encoder.out)
    const versionLine = version.out.split(/\r?\n/)[0] || 'ffmpeg'
    return {
      status: {
        ready: true,
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
        version: versionLine,
        has10BitX265: has10Bit,
        source: 'bundled',
        gpu: null,
        message: has10Bit
          ? `内置 10-bit ffmpeg 已就绪 · ${versionLine}`
          : '内置 ffmpeg 已找到，但未检测到 libx265 10bit 能力'
      },
      tools: { ffmpeg, ffprobe }
    }
  }

  // Fallback to PATH. Both binaries must be usable.
  const version = await works(names.ffmpeg, ['-version'])
  const probeVersion = await works(names.ffprobe, ['-version'])
  if (version.ok && probeVersion.ok) {
    const encoder = await works(names.ffmpeg, ['-hide_banner', '-h', 'encoder=libx265'])
    const has10Bit = /yuv420p10le/i.test(encoder.out)
    const versionLine = version.out.split(/\r?\n/)[0] || 'ffmpeg'
    return {
      status: {
        ready: true,
        ffmpegPath: names.ffmpeg,
        ffprobePath: names.ffprobe,
        version: versionLine,
        has10BitX265: has10Bit,
        source: 'path',
        gpu: null,
        message: has10Bit
          ? `系统 PATH ffmpeg 已就绪 · ${versionLine}`
          : '系统 ffmpeg 可用，但缺少 10-bit libx265：预设 1 可能失败'
      },
      tools: { ffmpeg: names.ffmpeg, ffprobe: names.ffprobe }
    }
  }

  return {
    status: {
      ready: false,
      ffmpegPath: '',
      ffprobePath: '',
      version: '',
      has10BitX265: false,
      source: 'missing',
      gpu: null,
      message: '未找到 ffmpeg/ffprobe：请运行 npm run prepare:ffmpeg 或安装到系统 PATH'
    },
    tools: { ffmpeg: names.ffmpeg, ffprobe: names.ffprobe }
  }
}
