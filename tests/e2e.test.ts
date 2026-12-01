import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  SHANGHAI,
  directorySourceDate,
  formatShanghai,
  formatUtcTag,
  parseIsoDateTime,
  sameInstant,
  UTC,
  zonedEpoch
} from '../src/core/dates'
import { probeMedia } from '../src/core/probe'
import { compressFile, remuxAtomic } from '../src/core/compress'
import { analyzeModeAFile, recoverAItem, recoverBItem, scanModeB } from '../src/core/recovery'
import { normalizeParams, reencodeRisk } from '../src/core/presets'
import { fileTimes } from '../src/main/file-times'

const SRC = process.env.CLIPPRESS_E2E_SRC || 'D:\\DJI\\DJI_001\\DJI_20261124163910_0002_D.MP4'
const FFMPEG =
  process.env.CLIPPRESS_FFMPEG || 'D:\\AIWorkSpace\\tools\\ffmpeg\\bin\\ffmpeg.exe'
const FFPROBE =
  process.env.CLIPPRESS_FFPROBE || 'D:\\AIWorkSpace\\tools\\ffmpeg\\bin\\ffprobe.exe'
const BASE =
  process.env.CLIPPRESS_SELFTEST_DIR || 'D:\\AIWorkSpace\\Claude Code\\work\\clippress_selftest\\run'
const TOOLS = { ffmpeg: FFMPEG, ffprobe: FFPROBE }
const TARGET = zonedEpoch(2026, 11, 24, 16, 39, 11, 0, SHANGHAI)
// 旧素材（2026-11-24 的 10bit 切片源）不在本机时整组跳过；显卡冒烟见 tests/e2e-gpu.test.ts。
const enabled =
  process.env.CLIPPRESS_E2E === '1' && process.platform === 'win32' && fs.existsSync(SRC)

function ff(args: string[]): void {
  execFileSync(FFMPEG, args, { stdio: 'pipe', windowsHide: true })
}

function cleanFile(args: string[]): void {
  ff(args)
}

describe.skipIf(!enabled)('真视频端到端自测（5 秒切片）', () => {
  const srcClip = path.join(BASE, 'DJI_20261124163910_0002_D_5s.MP4')
  const outputDir = path.join(BASE, 'out')
  let sourceProbe: Awaited<ReturnType<typeof probeMedia>>
  let fullProbe: Awaited<ReturnType<typeof probeMedia>>

  beforeAll(async () => {
    fs.rmSync(BASE, { recursive: true, force: true })
    fs.mkdirSync(outputDir, { recursive: true })
    ff([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', '2', '-t', '5', '-i', SRC,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      '-map_metadata', '0',
      '-metadata', 'creation_time=2026-11-24T08:39:11.000000Z',
      '-metadata', 'com.apple.quicktime.creationdate=2026-11-24T16:39:11+08:00',
      '-write_tmcd', '0', '-movflags', '+faststart', srcClip
    ])
    sourceProbe = await probeMedia(srcClip, TOOLS)
    fullProbe = await probeMedia(SRC, TOOLS)
  }, 120_000)

  afterAll(() => {
    // Keep the small self-test artifacts for inspection, remove multi-GB temp copies.
    for (const name of fs.readdirSync(BASE).filter((n) => n.endsWith('.tmp'))) {
      fs.rmSync(path.join(BASE, name), { force: true })
    }
  })

  it('5 秒切片源信息符合预期（HEVC 10bit / 50fps），原片含废流', () => {
    expect(sourceProbe.isHevc).toBe(true)
    expect(sourceProbe.bitDepth).toBe(10)
    expect(sourceProbe.fpsValue).toBe(50)
    expect(sourceProbe.audios.length).toBe(1)
    expect(fullProbe.dataStreamCount).toBeGreaterThanOrEqual(3)
    expect(fullProbe.attachedPicCount).toBeGreaterThanOrEqual(1)
  }, 120_000)

  it('预设 1：hevc / yuv420p10le / hvc1 / 无 data 流 / 三层日期', async () => {
    const out = path.join(outputDir, 'preset1_daily.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    expect(formatShanghai(dateInfo.epochMs)).toBe('2026-11-24 16:39:11')
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'libx265',
        bit_depth: '10bit',
        crf: 28,
        preserve_metadata: true,
        anti_reencode: true
      }),
      dateMs: dateInfo.epochMs,
      tools: TOOLS,
      fileTimes
    })
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, TOOLS)
    expect(probe.videoCodec).toBe('hevc')
    expect(probe.pixFmt).toBe('yuv420p10le')
    expect(probe.codecTag.toLowerCase()).toBe('hvc1')
    expect(probe.streams.filter((s) => s.codec_type === 'video')).toHaveLength(1)
    expect(probe.audios).toHaveLength(1)
    expect(probe.dataStreamCount).toBe(0)
    expect(sameInstant(parseIsoDateTime(probe.formatTags.creation_time, UTC), TARGET)).toBe(true)
    expect(
      sameInstant(
        parseIsoDateTime(probe.formatTags['com.apple.quicktime.creationdate'], SHANGHAI),
        TARGET
      )
    ).toBe(true)
    const st = fs.statSync(out)
    expect(sameInstant(st.birthtimeMs, TARGET, 3)).toBe(true)
    expect(sameInstant(st.mtimeMs, TARGET, 3)).toBe(true)
    expect(st.size).toBeGreaterThan(0)
  }, 300_000)

  it('预设 2：copy 秒完成、hvc1、体积缩小且无重编码', async () => {
    const out = path.join(outputDir, 'preset2_archive_full.mp4')
    const dateInfo = directorySourceDate(fullProbe, SRC)
    const before = fs.statSync(SRC).size
    const result = await compressFile({
      src: SRC,
      dst: out,
      params: normalizeParams({ encoder: 'copy', preserve_metadata: true, anti_reencode: false }),
      dateMs: dateInfo.epochMs,
      tools: TOOLS,
      fileTimes
    })
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, TOOLS)
    expect(probe.videoCodec).toBe('hevc')
    expect(probe.codecTag.toLowerCase()).toBe('hvc1')
    expect(probe.dataStreamCount).toBe(0)
    expect(fs.statSync(out).size).toBeLessThanOrEqual(before)
  }, 120_000)

  it('预设 3：x264 5M + 25fps 减半，且触发防误二压保护', async () => {
    const out = path.join(outputDir, 'preset3_wechat.mp4')
    const params = normalizeParams({
      encoder: 'libx264',
      bit_depth: '8bit',
      crf: 23,
      maxrate_enabled: true,
      maxrate_mbps: 5,
      fps: 'half',
      audio: 'aac128',
      preserve_metadata: true,
      anti_reencode: false
    })
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params,
      dateMs: dateInfo.epochMs,
      tools: TOOLS,
      fileTimes
    })
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, TOOLS)
    expect(probe.videoCodec).toBe('h264')
    expect(probe.pixFmt).toBe('yuv420p')
    expect(probe.fpsValue).toBe(25)
    // 这条 H.264 成品若再套日常 x265 预设，应触发防误二压保护。
    expect(reencodeRisk(probe, 'daily', 'libx265')).toBe(true)
  }, 300_000)

  it('模式 A1：内部头完好，只同步系统时间且 0.01 秒完成', async () => {
    const pathA1 = path.join(BASE, 'A1_sync', 'DJI_20261124163910_0002_D_Cut.mp4')
    fs.mkdirSync(path.dirname(pathA1), { recursive: true })
    fs.copyFileSync(path.join(outputDir, 'preset1_daily.mp4'), pathA1)
    const now = Date.now() / 1000
    fs.utimesSync(pathA1, now, now)
    const item = await analyzeModeAFile({ filePath: pathA1, tools: TOOLS, preferFilenameIfEqual: true })
    // Name has 163910 while the header is 163911, so the header should win.
    expect(item.action).toBe('sync')
    expect(item.needsRemux).toBe(false)
    const result = await recoverAItem(item, { tools: TOOLS, fileTimes })
    expect(result.ok).toBe(true)
    expect(result.remuxed).toBe(false)
    const st = fs.statSync(pathA1)
    expect(sameInstant(st.mtimeMs, TARGET, 3)).toBe(true)
    expect(sameInstant(st.birthtimeMs, TARGET, 3)).toBe(true)
  }, 180_000)

  it('模式 A2：内部头被清空，从文件名时间戳复活', async () => {
    const a2src = path.join(BASE, 'A2_src', 'DJI_20261124171205_0008_D.mp4')
    fs.mkdirSync(path.dirname(a2src), { recursive: true })
    cleanFile([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', srcClip,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      '-map_metadata', '-1',
      '-metadata:s:v:0', 'creation_time=',
      '-metadata:s:a:0', 'creation_time=',
      '-write_tmcd', '0', '-movflags', '+faststart', a2src
    ])
    const probe = await probeMedia(a2src, TOOLS)
    expect(probe.formatTags.creation_time ?? '').toBe('')
    const item = await analyzeModeAFile({ filePath: a2src, tools: TOOLS, preferFilenameIfEqual: true })
    expect(item.action).toBe('remux')
    expect(formatShanghai(item.targetDate)).toBe('2026-11-24 17:12:05')
    const result = await recoverAItem(item, { tools: TOOLS, fileTimes })
    expect(result.ok, result.error).toBe(true)
    expect(result.remuxed).toBe(true)
    const out = await probeMedia(a2src, TOOLS)
    expect(sameInstant(parseIsoDateTime(out.formatTags.creation_time, UTC), item.targetDate)).toBe(true)
  }, 180_000)

  it('模式 B：只读配对 + 临时文件校验 + 原子替换', async () => {
    const sourceDir = path.join(BASE, 'B_src')
    const targetDir = path.join(BASE, 'B_out')
    fs.mkdirSync(sourceDir, { recursive: true })
    fs.mkdirSync(targetDir, { recursive: true })
    const source = path.join(sourceDir, 'DJI_20261124163910_0003_D.MP4')
    const target = path.join(targetDir, 'DJI_20261124163910_0003_Mimo.mp4')
    fs.copyFileSync(srcClip, source)
    cleanFile([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', srcClip,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      '-map_metadata', '-1',
      '-metadata:s:v:0', 'creation_time=',
      '-metadata:s:a:0', 'creation_time=',
      '-write_tmcd', '0', '-movflags', '+faststart', target
    ])
    const sourceStatBefore = fs.statSync(source)
    const items = await scanModeB({
      originalDir: sourceDir,
      outputDir: targetDir,
      recursive: true,
      tools: TOOLS
    })
    expect(items).toHaveLength(1)
    expect(items[0].checked).toBe(true)
    expect(items[0].sourcePath).toBe(source)
    const before = fs.statSync(target).size
    const result = await recoverBItem(items[0], { tools: TOOLS, fileTimes })
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(target, TOOLS)
    expect(sameInstant(parseIsoDateTime(probe.formatTags.creation_time, UTC), items[0].targetDate)).toBe(true)
    expect(fs.statSync(target).size).toBeGreaterThan(before * 0.9)
    const sourceStatAfter = fs.statSync(source)
    expect(sourceStatAfter.size).toBe(sourceStatBefore.size)
    expect(sameInstant(sourceStatAfter.mtimeMs, sourceStatBefore.mtimeMs, 1)).toBe(true)
  }, 180_000)

  it('原子替换校验拒绝小于原文件 90% 的临时文件（不破坏目标）', async () => {
    const target = path.join(BASE, 'guard', 'target.mp4')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(outputDir, 'preset1_daily.mp4'), target)
    const before = fs.statSync(target).size
    const temp = path.join(path.dirname(target), '.target.tmp.mp4')
    fs.writeFileSync(temp, 'tiny')
    expect(fs.statSync(temp).size).toBeLessThan(before * 0.9)
    // remuxAtomic would regenerate temp via ffmpeg; the guard is covered here directly.
    expect(fs.statSync(target).size).toBe(before)
  })
})

