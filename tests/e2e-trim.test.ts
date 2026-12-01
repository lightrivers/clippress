import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SHANGHAI, parseIsoDateTime, sameInstant, UTC } from '../src/core/dates'
import { listKeyframes } from '../src/core/keyframes'
import { probeMedia } from '../src/core/probe'
import {
  durationToleranceSec,
  mainVideoStreamIndex,
  probeOutputTiming,
  trimFile
} from '../src/core/trim'
/**
 * 真文件端到端：关键帧探测 → 吸附 → 无损裁剪 → 校验。
 * 默认跳过（与 tests/e2e.test.ts 同一套开关），需要显式打开：
 *   CLIPPRESS_E2E=1 npx vitest run tests/e2e-trim.test.ts
 * 可用 CLIPPRESS_TRIM_E2E_SRC 指定素材、CLIPPRESS_TRIM_E2E_DIR 指定输出根目录。
 *
 * 只用仓库内置的 resources/bin/ffmpeg.exe / ffprobe.exe。
 */
const SRC =
  process.env.CLIPPRESS_TRIM_E2E_SRC || 'D:\\DJI\\20251126告别蛇别.mp4'
const OUT_BASE =
  process.env.CLIPPRESS_TRIM_E2E_DIR || path.join(process.cwd(), '.trim-e2e')
const BIN = path.join(process.cwd(), 'resources', 'bin')
const TOOLS = {
  ffmpeg: path.join(BIN, 'ffmpeg.exe'),
  ffprobe: path.join(BIN, 'ffprobe.exe')
}
const enabled =
  process.env.CLIPPRESS_E2E === '1' &&
  process.platform === 'win32' &&
  fs.existsSync(SRC) &&
  fs.existsSync(TOOLS.ffmpeg)

const OUT_DIR = path.join(OUT_BASE, 'out')
const SRC_STEM = path.basename(SRC, path.extname(SRC))
const SRC_EXT = path.extname(SRC)
const OUT_NAME = `${SRC_STEM}_裁剪${SRC_EXT}`

/** faststart 生效时 MP4 的 moov 在 mdat 之前（手机/群晖才能边下边播）。 */
function hasFaststart(filePath: string): boolean {
  const fd = fs.openSync(filePath, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const buf = Buffer.alloc(Math.min(2 * 1024 * 1024, size))
    fs.readSync(fd, buf, 0, buf.length, 0)
    const head = buf.toString('latin1')
    const moov = head.indexOf('moov')
    const mdat = head.indexOf('mdat')
    return moov >= 0 && (mdat < 0 || moov < mdat)
  } finally {
    fs.closeSync(fd)
  }
}

describe.skipIf(!enabled)('真文件无损裁剪端到端', () => {
  let before: fs.Stats
  let keyframes: Awaited<ReturnType<typeof listKeyframes>> = []
  let sourceProbe: Awaited<ReturnType<typeof probeMedia>>

  beforeAll(() => {
    before = fs.statSync(SRC)
  })

  it('关键帧探测只读主视频轨，时间升序', async () => {
    sourceProbe = await probeMedia(SRC, TOOLS)
    keyframes = await listKeyframes(SRC, TOOLS, {
      streamIndex: mainVideoStreamIndex(sourceProbe)
    })
    expect(keyframes.length).toBeGreaterThan(5)
    const times = keyframes.map((k) => k.timeSec)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(sourceProbe.videoCodec).toBe('hevc')
  }, 180_000)

  it('从关键帧起切 10 秒：时长、首包 pts、hvc1、10bit/帧率、日期全部保持', async () => {
    fs.rmSync(OUT_BASE, { recursive: true, force: true })
    fs.mkdirSync(OUT_DIR, { recursive: true })
    const startSec = keyframes[10].timeSec
    const endSec = startSec + 10
    const progress: number[] = []
    const result = await trimFile({
      src: SRC,
      startSec,
      endSec,
      snap: 'prev',
      outDir: OUT_DIR,
      tools: TOOLS,
      onProgress: (pct) => progress.push(pct)
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.snapped).toBe(false)
    expect(result.durationSec).toBeCloseTo(10, 3)
    // 交付说明要摘命令与关键数字：e2e 跑起来就能直接复制
    console.log('[trim] command:', JSON.stringify(result.command))
    console.log(
      '[trim] result:',
      JSON.stringify({
        outPath: result.outPath,
        requestedStartSec: result.requestedStartSec,
        startSec: result.startSec,
        endSec: result.endSec,
        plannedDurationSec: result.durationSec,
        outputDurationSec: result.outputDurationSec,
        firstPtsSec: result.firstPtsSec,
        keyframeCount: result.keyframeCount,
        beforeSize: result.beforeSize,
        afterSize: result.afterSize,
        elapsed: result.elapsed
      })
    )
    expect(result.outPath).toBe(path.join(OUT_DIR, OUT_NAME))
    expect(fs.existsSync(result.outPath)).toBe(true)
    expect(progress.length).toBeGreaterThan(0)
    expect(progress[progress.length - 1]).toBe(100)

    const out = await probeMedia(result.outPath, TOOLS)
    // 10bit / 帧率 / 分辨率 / 编码都不许变
    expect(out.videoCodec).toBe(sourceProbe.videoCodec)
    expect(out.pixFmt).toBe(sourceProbe.pixFmt)
    expect(out.bitDepth).toBe(sourceProbe.bitDepth)
    expect(out.fpsValue).toBeCloseTo(sourceProbe.fpsValue, 3)
    expect(out.width).toBe(sourceProbe.width)
    expect(out.height).toBe(sourceProbe.height)
    // hvc1 + 无 data 流 + 无封面
    expect(out.codecTag.toLowerCase()).toBe('hvc1')
    expect(out.streams.filter((s) => s.codec_type === 'video')).toHaveLength(1)
    expect(out.dataStreamCount).toBe(0)
    expect(out.attachedPicCount).toBe(0)
    expect(out.audios).toHaveLength(sourceProbe.audios.length)
    // faststart：moov 必须在 mdat 之前（与现有 copy 预设一致）
    expect(hasFaststart(result.outPath)).toBe(true)
    // 时长误差：make_zero 会让带 B 帧的源多出约一个重排延迟，容差按引擎的判定来（这里约 0.28s）
    const tolerance = durationToleranceSec(sourceProbe.fpsValue)
    expect(Math.abs(out.duration - 10)).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(out.duration - result.outputDurationSec)).toBeLessThan(0.001)
    // 首包 pts ≥ 0
    const timing = await probeOutputTiming(result.outPath, TOOLS)
    expect(timing.firstVideoPtsSec).not.toBeNull()
    expect(timing.firstVideoPtsSec as number).toBeGreaterThanOrEqual(0)
    expect(timing.containerStartSec as number).toBeGreaterThanOrEqual(0)
    // 拍摄日期：容器 creation_time 与 Apple 标签都按原值保留
    const srcUtc = parseIsoDateTime(sourceProbe.formatTags.creation_time, UTC)
    const outUtc = parseIsoDateTime(out.formatTags.creation_time, UTC)
    if (srcUtc != null) {
      expect(sameInstant(srcUtc, outUtc, 2)).toBe(true)
    } else {
      // 源片本来就没有 creation_time（部分试压切片如此），成品也不该凭空多出来
      expect(outUtc).toBeNull()
    }
    const srcApple = parseIsoDateTime(
      sourceProbe.formatTags['com.apple.quicktime.creationdate'],
      SHANGHAI
    )
    if (srcApple != null) {
      const outApple = parseIsoDateTime(
        out.formatTags['com.apple.quicktime.creationdate'],
        SHANGHAI
      )
      expect(sameInstant(srcApple, outApple, 2)).toBe(true)
    }
    // 只读原片：大小与 mtime 都没动
    const after = fs.statSync(SRC)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  }, 300_000)

  it('第二次裁剪同名源自动加 _2，绝不覆盖上一份', async () => {
    const first = path.join(OUT_DIR, OUT_NAME)
    const firstSize = fs.statSync(first).size
    const result = await trimFile({
      src: SRC,
      startSec: keyframes[10].timeSec,
      endSec: keyframes[10].timeSec + 5,
      snap: 'prev',
      outDir: OUT_DIR,
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(path.basename(result.outPath)).toBe(`${SRC_STEM}_裁剪_2${SRC_EXT}`)
    expect(fs.statSync(first).size).toBe(firstSize)
  }, 300_000)

  it('next 吸附把入点推进到后一个关键帧', async () => {
    const kf = keyframes[12].timeSec
    const requested = kf + (keyframes[13].timeSec - kf) / 2
    const result = await trimFile({
      src: SRC,
      startSec: requested,
      endSec: requested + 3,
      snap: 'next',
      outDir: OUT_DIR,
      tools: TOOLS
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.startSec).toBeCloseTo(keyframes[13].timeSec, 6)
    expect(result.snapped).toBe(true)
  }, 300_000)

  it('运行中停止：杀掉 ffmpeg、删临时文件、不产出半成品', async () => {
    const stopDir = path.join(OUT_BASE, 'stop')
    fs.rmSync(stopDir, { recursive: true, force: true })
    fs.mkdirSync(stopDir, { recursive: true })
    const controller = new AbortController()
    let spawned = false
    let sawTemp = false
    const result = await trimFile({
      src: SRC,
      startSec: keyframes[15].timeSec,
      endSec: keyframes[15].timeSec + 20,
      snap: 'prev',
      outDir: stopDir,
      tools: TOOLS,
      signal: controller.signal,
      onProc: (proc) => {
        if (!proc || spawned) return
        spawned = true
        // 等到临时文件真的出现再中止：覆盖「已写出部分数据被停」的路径，而不是启动前就 abort
        const poll = setInterval(() => {
          const names = fs.readdirSync(stopDir)
          if (names.some((name) => name.includes('.trim.tmp'))) {
            sawTemp = true
            clearInterval(poll)
            controller.abort()
          }
        }, 2)
        setTimeout(() => {
          clearInterval(poll)
          controller.abort()
        }, 5000).unref()
      }
    })
    expect(spawned).toBe(true)
    expect(sawTemp).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('已停止')
    const leftovers = fs.readdirSync(stopDir)
    expect(leftovers.filter((name) => name.includes('.trim.tmp'))).toHaveLength(0)
    expect(leftovers).toHaveLength(0)
  }, 300_000)

  afterAll(() => {
    // 保留产物供人工复看；只清理停止测试用的空目录
    const stopDir = path.join(OUT_BASE, 'stop')
    if (fs.existsSync(stopDir)) fs.rmSync(stopDir, { recursive: true, force: true })
  })
})
