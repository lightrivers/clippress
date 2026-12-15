import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildPreviewArgs,
  cleanupPreviewCache,
  createTrimPreview,
  previewCachePath
} from '../src/core/trim-preview'
import { probeMedia } from '../src/core/probe'

const BIN_DIR = path.join(process.cwd(), 'resources', 'bin')
const pick = (name: string): string => {
  const bundled = path.join(BIN_DIR, `${name}.exe`)
  return process.platform === 'win32' && fs.existsSync(bundled) ? bundled : name
}
const TOOLS = { ffmpeg: pick('ffmpeg'), ffprobe: pick('ffprobe') }

function toolReady(bin: string): boolean {
  try {
    const cp = spawnSync(bin, ['-hide_banner', '-version'], { windowsHide: true })
    return cp.status === 0
  } catch {
    return false
  }
}

const ENABLED = toolReady(TOOLS.ffmpeg) && toolReady(TOOLS.ffprobe)

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-preview-test-'))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('兼容预览代理参数与缓存键', () => {
  it('buildPreviewArgs 生成 8bit H.264 偶数尺寸与 faststart 参数', () => {
    const args = buildPreviewArgs('D:\\in\\a.mp4', 'D:\\tmp\\out.mp4')
    expect(args).toContain('libx264')
    expect(args).toContain('yuv420p')
    expect(args).toContain('+faststart')
    expect(args).toContain('0:a:0?')
  })

  it('不同路径或不同 mtime/size 生成不同缓存文件名', () => {
    const a = previewCachePath('D:\\in\\a.mp4', 1000, 500, 'D:\\cache')
    const b = previewCachePath('D:\\in\\a.mp4', 2000, 500, 'D:\\cache')
    const c = previewCachePath('D:\\in\\b.mp4', 1000, 500, 'D:\\cache')
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
  })

  it('文件不存在时返回明确中文错误', async () => {
    const dir = tempDir()
    const res = await createTrimPreview({
      src: path.join(dir, 'missing.mp4'),
      tools: TOOLS,
      cacheDir: path.join(dir, 'cache')
    })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('不存在')
  })
})

describe.skipIf(!ENABLED)('真 ffmpeg：为 10bit HEVC 无音轨 / mpeg2 生成可播 H.264 兼容预览', () => {
  it('生成 8bit H.264 MP4 并命中缓存，随后可彻底清理', async () => {
    const dir = tempDir()
    const cacheDir = path.join(dir, 'cache')
    const src = path.join(dir, '中文 #10bit.mp4')

    const gen = spawnSync(
      TOOLS.ffmpeg,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x180:rate=30',
        '-t',
        '1',
        '-c:v',
        'libx265',
        '-pix_fmt',
        'yuv420p10le',
        '-tag:v',
        'hvc1',
        '-an',
        src
      ],
      { windowsHide: true }
    )
    expect(gen.status).toBe(0)

    const first = await createTrimPreview({ src, tools: TOOLS, cacheDir })
    expect(first.ok).toBe(true)
    expect(first.cached).toBe(false)
    expect(fs.existsSync(first.previewPath)).toBe(true)

    const probed = await probeMedia(first.previewPath, TOOLS)
    expect(probed.videoCodec).toBe('h264')
    expect(probed.pixFmt).toBe('yuv420p')
    expect(probed.width).toBe(320)

    const second = await createTrimPreview({ src, tools: TOOLS, cacheDir })
    expect(second.ok).toBe(true)
    expect(second.cached).toBe(true)
    expect(second.previewPath).toBe(first.previewPath)

    cleanupPreviewCache(cacheDir)
    expect(fs.existsSync(cacheDir)).toBe(false)
  })
})
