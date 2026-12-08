import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { probeMedia } from '../src/core/probe'
import { exportVideoFrame, setVideoCover } from '../src/core/trim-frame'
import { trimFile } from '../src/core/trim'
import { modeADateRestore } from '../src/core/trim-date'
import { fileTimes } from '../src/main/file-times'

/**
 * 1.2.8 / 1.2.9 的真 ffmpeg 集成测试（自造素材，不依赖任何测试样本视频）：
 * - 导出当前帧：JPG + PNG 都能落盘、尺寸正确、片尾时间点不翻车；
 * - 仅设封面并另存：`attached_pic === 1`、原片一字节没动；
 * - 原地更新封面（1.2.9）：同名覆盖、无 .tmp/.bak 残留、日期秒级不变毫秒微调；
 * - 裁剪 + 封面：封面保住、hvc1 标签保住、拍摄日期还在。
 *
 * 只测 10bit HEVC 源（手机/相机最常见的 `yuv420p10le`），正好覆盖 JPG/PNG 的像素格式兜底。
 * 找不到 ffmpeg 时整组跳过。
 */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-frame-e2e-'))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!ENABLED)('真 ffmpeg：导出当前帧 / 封面（10bit HEVC 源）', () => {
  const root = tempDir()
  const src = path.join(root, '20261128_source.mp4')
  let srcProbe: Awaited<ReturnType<typeof probeMedia>>
  let srcStat: fs.Stats

  beforeAll(() => {
    fs.mkdirSync(root, { recursive: true })
    const gen = spawnSync(
      TOOLS.ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x240:rate=25:duration=4',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=4',
        '-c:v',
        'libx265',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p10le',
        '-g',
        '25',
        '-tag:v',
        'hvc1',
        '-c:a',
        'aac',
        '-shortest',
        '-metadata',
        'creation_time=2026-11-24T08:39:11Z',
        src
      ],
      { windowsHide: true, encoding: 'utf8' }
    )
    if (gen.status !== 0) throw new Error(`生成测试素材失败：${gen.stderr}`)
  }, 180_000)

  it('素材是 10bit HEVC，带音轨与拍摄日期', async () => {
    srcProbe = await probeMedia(src, TOOLS)
    srcStat = fs.statSync(src)
    expect(srcProbe.videoCodec).toBe('hevc')
    expect(srcProbe.pixFmt).toBe('yuv420p10le')
    expect(srcProbe.attachedPicCount).toBe(0)
    expect(srcProbe.audios.length).toBe(1)
    expect(srcProbe.formatTags.creation_time).toContain('2026-11-24')
  })

  it('导出当前帧 JPG：10bit 源也能稳定出图，尺寸正确', async () => {
    const result = await exportVideoFrame({
      inputPath: src,
      timeSec: 1.5,
      format: 'jpg',
      outDir: path.join(root, 'frames'),
      customBaseName: '晨跑',
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.format).toBe('jpg')
    expect(path.basename(result.outputPath as string)).toBe('晨跑_00m01s.jpg')
    expect(result.sizeBytes as number).toBeGreaterThan(0)
    expect(result.width).toBe(320)
    expect(result.height).toBe(240)
    const stat = fs.statSync(result.outputPath as string)
    expect(stat.size).toBe(result.sizeBytes)
  }, 60_000)

  it('导出当前帧 PNG：无损 rgb24，同秒重名自动 _2', async () => {
    const framesDir = path.join(root, 'frames')
    const first = await exportVideoFrame({
      inputPath: src,
      timeSec: 1.5,
      format: 'png',
      outDir: framesDir,
      tools: TOOLS
    })
    expect(first.ok, first.error).toBe(true)
    expect(first.format).toBe('png')
    expect(path.basename(first.outputPath as string)).toBe('20261128_source_00m01s.png')
    expect(first.width).toBe(320)

    const second = await exportVideoFrame({
      inputPath: src,
      timeSec: 1.55,
      format: 'png',
      outDir: framesDir,
      tools: TOOLS
    })
    expect(second.ok, second.error).toBe(true)
    // 同一秒的两帧靠 _2 区分，互不覆盖
    expect(path.basename(second.outputPath as string)).toBe('20261128_source_00m01s_2.png')
  }, 60_000)

  it('片尾时间点被钳位到片长前 0.05 秒，仍能出图', async () => {
    const result = await exportVideoFrame({
      inputPath: src,
      timeSec: 999,
      format: 'jpg',
      outDir: path.join(root, 'frames'),
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(path.basename(result.outputPath as string)).toBe('20261128_source_00m03s.jpg')
    expect(fs.statSync(result.outputPath as string).size).toBeGreaterThan(0)
  }, 60_000)

  it('仅设封面并另存：attached_pic = 1，原片一点没动', async () => {
    const beforeSize = srcStat.size
    const beforeMtime = srcStat.mtimeMs
    const result = await setVideoCover({
      inputPath: src,
      coverTimeSec: 2,
      outDir: path.join(root, 'cover'),
      restoreDate: true,
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(path.basename(result.outputPath as string)).toBe('20261128_source_封面.mp4')
    expect(result.dateRestored).toBe(true)

    const out = await probeMedia(result.outputPath as string, TOOLS)
    expect(out.attachedPicCount).toBe(1)
    expect(out.streams.filter((s) => s.codec_type === 'video')).toHaveLength(2)
    expect(out.videoCodec).toBe('hevc')
    expect(out.codecTag.toLowerCase()).toBe('hvc1')
    expect(out.audios).toHaveLength(1)
    expect(out.formatTags.creation_time).toContain('2026-11-24')

    const after = fs.statSync(src)
    expect(after.size).toBe(beforeSize)
    expect(after.mtimeMs).toBe(beforeMtime)
  }, 120_000)

  it('原地更新封面：文件名不变、无 .tmp/.bak 残留、封面 1 条、日期秒级不变且毫秒已微调', async () => {
    const inplaceDir = path.join(root, 'inplace')
    fs.mkdirSync(inplaceDir, { recursive: true })
    const target = path.join(inplaceDir, '20261128_source.mp4')
    fs.copyFileSync(src, target)
    // 先把 mtime 设成明显过去的时间：只有原地覆盖后真的还原并微调，断言才有意义
    const past = new Date('2024-05-06T07:08:09.000Z')
    fs.utimesSync(target, past, past)
    const before = fs.statSync(target)

    const result = await setVideoCover({
      inputPath: target,
      coverTimeSec: 2,
      restoreDate: true,
      inPlace: true,
      dateRestore: modeADateRestore({ tools: TOOLS, fileTimes }),
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.inPlace).toBe(true)
    expect(result.dateRestored).toBe(true)
    expect(result.outputPath).toBe(target)
    expect(path.basename(target)).toBe('20261128_source.mp4')
    expect(fs.existsSync(target)).toBe(true)

    // 同目录只剩原视频本身：临时封面 JPG / .tmp 成品 / .bak 备份都已清理
    expect(fs.readdirSync(inplaceDir)).toEqual(['20261128_source.mp4'])

    const out = await probeMedia(target, TOOLS)
    expect(out.attachedPicCount).toBe(1)
    expect(out.streams.filter((s) => s.codec_type === 'video')).toHaveLength(2)
    expect(out.videoCodec).toBe('hevc')
    expect(out.pixFmt).toBe('yuv420p10le')
    expect(out.codecTag.toLowerCase()).toBe('hvc1')
    expect(out.audios).toHaveLength(1)
    expect(out.formatTags.creation_time).toContain('2026-11-24')

    const after = fs.statSync(target)
    // 秒级日期不变（资源管理器里显示的拍摄日期一秒不差）
    expect(Math.floor(after.mtimeMs / 1000)).toBe(Math.floor(before.mtimeMs / 1000))
    if (process.platform === 'win32') {
      // 毫秒位已微调：FILETIME 变化，缩略图缓存立即失效
      expect(after.mtimeMs).not.toBe(before.mtimeMs)
      const subMs = after.mtimeMs - Math.floor(after.mtimeMs / 1000) * 1000
      expect(subMs).toBeGreaterThanOrEqual(1)
      expect(subMs).toBeLessThanOrEqual(99)
    }
  }, 180_000)

  it('原地更新封面：没注入 dateRestore 时也兜底把 mtime 还原到原秒级', async () => {
    const dir = path.join(root, 'inplace-default-hook')
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, '20261128_source.mp4')
    fs.copyFileSync(src, target)
    // 明显过去的 mtime：没有兜底时会被 ffmpeg 写成“现在”，秒级断言必然失败
    const past = new Date('2024-05-06T07:08:09.000Z')
    fs.utimesSync(target, past, past)
    const before = fs.statSync(target)

    // 不传 dateRestore：核心默认适配器是空操作，验证 mtime 兜底仍然生效
    const result = await setVideoCover({
      inputPath: target,
      coverTimeSec: 2,
      restoreDate: false,
      inPlace: true,
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.inPlace).toBe(true)

    const out = await probeMedia(target, TOOLS)
    expect(out.attachedPicCount).toBe(1)
    expect(fs.readdirSync(dir)).toEqual(['20261128_source.mp4'])

    const after = fs.statSync(target)
    expect(Math.floor(after.mtimeMs / 1000)).toBe(Math.floor(before.mtimeMs / 1000))
    if (process.platform === 'win32') {
      expect(after.mtimeMs).not.toBe(before.mtimeMs)
    }
  }, 180_000)

  it('裁剪 + 封面：attached_pic = 1，hvc1 与拍摄日期都保住', async () => {
    const result = await trimFile({
      src,
      startSec: 0,
      endSec: 2,
      snap: 'prev',
      outDir: path.join(root, 'trim-cover'),
      customBaseName: '带封面片段',
      coverTimeSec: 1,
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(path.basename(result.outPath)).toBe('带封面片段.mp4')

    const out = await probeMedia(result.outPath, TOOLS)
    expect(out.attachedPicCount).toBe(1)
    expect(out.videoCodec).toBe('hevc')
    expect(out.pixFmt).toBe('yuv420p10le')
    expect(out.codecTag.toLowerCase()).toBe('hvc1')
    expect(out.dataStreamCount).toBe(0)
    expect(out.formatTags.creation_time).toContain('2026-11-24')
    expect(out.duration).toBeGreaterThan(1.5)
  }, 180_000)
})
