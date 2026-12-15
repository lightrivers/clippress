import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ToolPaths } from './tools'
import { runFfmpegProgress } from './runner'

export interface CreatePreviewInput {
  src: string
  tools: ToolPaths
  cacheDir?: string
  signal?: AbortSignal
}

export interface CreatePreviewResult {
  ok: boolean
  previewPath: string
  cached: boolean
  stopped?: boolean
  error?: string
}

const DEFAULT_CACHE_DIR = path.join(os.tmpdir(), 'clippress-preview')

export function defaultPreviewCacheDir(): string {
  return DEFAULT_CACHE_DIR
}

export function previewCachePath(
  src: string,
  mtimeMs: number,
  size: number,
  cacheDir = DEFAULT_CACHE_DIR
): string {
  const normalized = path.resolve(src)
  const key = `${normalized}|${Math.trunc(mtimeMs)}|${size}`
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)
  return path.join(cacheDir, `${hash}.mp4`)
}

/**
 * 构造兼容预览代理的 ffmpeg 参数：
 * 仅用于 Chromium `<video>` 无法直接解码的视频（如无硬解 10bit HEVC、4:2:2、ProRes、AVI/MTS/WMV/FLV 等），
 * 输出轻量 640px 宽 H.264 8bit yuv420p MP4（`-g 30` 密集关键帧确保拖动顺滑，`-movflags +faststart` 便于 Range 起播）。
 */
export function buildPreviewArgs(src: string, outPath: string): string[] {
  return [
    '-y',
    '-hide_banner',
    '-i',
    src,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    "scale='trunc(min(640,iw)/2)*2':-2",
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'fastdecode',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '30',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-progress',
    'pipe:1',
    '-nostats',
    outPath
  ]
}

function summarizeFfmpegError(stderr: string, code: number): string {
  const lines = String(stderr ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const tail = lines.slice(-3).join(' | ')
  return tail || `ffmpeg 退出码 ${code}`
}

async function unlinkQuiet(filePath: string): Promise<void> {
  try {
    await fsp.unlink(filePath)
  } catch {
    /* ignore */
  }
}

/**
 * 为无法在播放器直接解码的视频按需生成轻量 H.264 兼容预览文件并缓存复用。
 * 原片只读不改动，临时文件放在系统 temp 目录下，退出应用时统一清理。
 */
export async function createTrimPreview(input: CreatePreviewInput): Promise<CreatePreviewResult> {
  const src = String(input.src ?? '').trim()
  if (!src) return { ok: false, previewPath: '', cached: false, error: '未指定视频路径' }

  let stat: fs.Stats
  try {
    stat = await fsp.stat(src)
  } catch {
    return { ok: false, previewPath: '', cached: false, error: '原视频文件不存在或无法读取' }
  }
  if (!stat.isFile()) {
    return { ok: false, previewPath: '', cached: false, error: '目标路径不是有效的视频文件' }
  }

  const cacheDir = input.cacheDir ?? DEFAULT_CACHE_DIR
  const outPath = previewCachePath(src, stat.mtimeMs, stat.size, cacheDir)

  try {
    const cachedStat = await fsp.stat(outPath)
    if (cachedStat.isFile() && cachedStat.size > 0) {
      return { ok: true, previewPath: outPath, cached: true }
    }
  } catch {
    /* 未命中缓存，继续生成 */
  }

  await fsp.mkdir(cacheDir, { recursive: true })
  const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp.mp4`
  const cmd = [input.tools.ffmpeg, ...buildPreviewArgs(src, tmpPath)]
  const res = await runFfmpegProgress(cmd, {
    duration: 0,
    signal: input.signal
  })

  if (res.stopped || input.signal?.aborted) {
    await unlinkQuiet(tmpPath)
    return { ok: false, previewPath: '', cached: false, stopped: true, error: '已取消兼容预览生成' }
  }
  if (res.code !== 0) {
    await unlinkQuiet(tmpPath)
    return {
      ok: false,
      previewPath: '',
      cached: false,
      error: summarizeFfmpegError(res.stderr, res.code)
    }
  }

  try {
    const tmpStat = await fsp.stat(tmpPath)
    if (!tmpStat.isFile() || tmpStat.size <= 0) {
      await unlinkQuiet(tmpPath)
      return { ok: false, previewPath: '', cached: false, error: '生成的预览画面为空' }
    }
    await fsp.rename(tmpPath, outPath)
    return { ok: true, previewPath: outPath, cached: false }
  } catch (err) {
    await unlinkQuiet(tmpPath)
    return {
      ok: false,
      previewPath: '',
      cached: false,
      error: `写入兼容预览失败：${(err as Error).message}`
    }
  }
}

/** 清理临时预览目录（建议在应用退出时调用）。 */
export function cleanupPreviewCache(cacheDir = DEFAULT_CACHE_DIR): void {
  try {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}
