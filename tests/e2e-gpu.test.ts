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
import { compressFile } from '../src/core/compress'
import { sampleEstimate } from '../src/core/estimate'
import { detectGpuEncoders } from '../src/core/gpu'
import { probeMedia } from '../src/core/probe'
import { normalizeParams } from '../src/core/presets'
import type { GpuInfo } from '../src/shared/types'
import type { ToolPaths } from '../src/core/tools'
import { fileTimes } from '../src/main/file-times'

/**
 * 显卡编码真机冒烟：用本机 AMD / NVIDIA 显卡压 5 秒切片。
 * 默认源片是 2026-11-30 拍摄的 DJI Action 5 Pro 素材（8bit HEVC 2688x2016 50fps）。
 * 打开方式：PowerShell 里 $env:CLIPPRESS_E2E=1; npm test
 */
const SRC =
  process.env.CLIPPRESS_E2E_SRC || 'D:\\DJI\\DJI_20251214153723_0049_D.MP4'
const FFMPEG =
  process.env.CLIPPRESS_FFMPEG || 'D:\\AIWorkSpace\\tools\\ffmpeg\\bin\\ffmpeg.exe'
const FFPROBE =
  process.env.CLIPPRESS_FFPROBE || 'D:\\AIWorkSpace\\tools\\ffmpeg\\bin\\ffprobe.exe'
const BASE =
  process.env.CLIPPRESS_GPU_E2E_DIR ||
  'D:\\AIWorkSpace\\Claude Code\\work\\clippress_selftest\\gpu-e2e'
const TOOLS = { ffmpeg: FFMPEG, ffprobe: FFPROBE }
const TARGET = zonedEpoch(2025, 12, 14, 15, 37, 23, 0, SHANGHAI)
// 没有默认 DJI 素材的机器整组跳过（可用 CLIPPRESS_E2E_SRC 指定自己的片子）。
const ENABLED =
  process.env.CLIPPRESS_E2E === '1' && process.platform === 'win32' && fs.existsSync(SRC)

function ff(args: string[]): void {
  execFileSync(FFMPEG, args, { stdio: 'pipe', windowsHide: true })
}

function mb(bytes: number): number {
  return Number((bytes / 1024 / 1024).toFixed(2))
}

describe.skipIf(!ENABLED)('显卡编码真机冒烟（5 秒切片）', () => {
  const srcClip = path.join(BASE, 'DJI_20251214153723_0049_D_5s.MP4')
  const outputDir = path.join(BASE, 'out')
  let sourceProbe: Awaited<ReturnType<typeof probeMedia>>
  let gpu: GpuInfo
  let gpuTools: ToolPaths = TOOLS
  const bench: Record<string, { ms: number; bytes: number }> = {}

  beforeAll(async () => {
    fs.rmSync(BASE, { recursive: true, force: true })
    fs.mkdirSync(outputDir, { recursive: true })
    ff([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', '10', '-t', '5', '-i', SRC,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      '-map_metadata', '0',
      '-metadata', `creation_time=${formatUtcTag(TARGET)}`,
      '-metadata', 'com.apple.quicktime.creationdate=2025-12-14T15:37:23+08:00',
      '-write_tmcd', '0', '-movflags', '+faststart', srcClip
    ])
    sourceProbe = await probeMedia(srcClip, TOOLS)
    gpu = await detectGpuEncoders(TOOLS)
    gpuTools = { ...TOOLS, gpuVendor: gpu.vendor }
    console.log(`[gpu-e2e] 检测结果：${gpu.label}`, gpu)
  }, 180_000)

  afterAll(() => {
    for (const name of fs.readdirSync(BASE).filter((n) => n.endsWith('.tmp'))) {
      fs.rmSync(path.join(BASE, name), { force: true })
    }
  })

  it('本机检测到显卡编码器（HEVC / H.264 可用）', () => {
    expect(sourceProbe.isHevc).toBe(true)
    expect(sourceProbe.duration).toBeGreaterThan(4.5)
    expect(gpu.vendor, `未检测到显卡编码器：${gpu.label}`).not.toBeNull()
    expect(gpu.hevc).toBe(true)
    expect(gpu.h264).toBe(true)
    expect(gpu.label).toContain(gpu.vendor === 'amd' ? 'AMD' : 'NVIDIA')
  }, 120_000)

  it('gpu_hevc 10bit：成品 hevc / p010le / hvc1 / 三层日期', async () => {
    const out = path.join(outputDir, 'gpu_hevc_10bit.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    expect(formatShanghai(dateInfo.epochMs)).toBe('2025-12-14 15:37:23')
    const started = Date.now()
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'gpu_hevc',
        bit_depth: '10bit',
        crf: 28,
        speed: 'medium',
        audio: 'copy',
        preserve_metadata: true,
        anti_reencode: false
      }),
      dateMs: dateInfo.epochMs,
      tools: gpuTools,
      fileTimes
    })
    const elapsed = Date.now() - started
    expect(result.ok, result.error).toBe(true)
    bench.gpuHevc10 = { ms: elapsed, bytes: fs.statSync(out).size }
    const probe = await probeMedia(out, gpuTools)
    expect(probe.videoCodec).toBe('hevc')
    // AMF 输入 p010le，ffprobe 解码后一般显示 yuv420p10le；两者都算 10bit
    expect(['p010le', 'yuv420p10le']).toContain(probe.pixFmt)
    expect(probe.bitDepth).toBe(10)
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
    console.log(
      `[gpu-bench] ${gpu.vendor} hevc10 5s：${(elapsed / 1000).toFixed(2)}s · ${mb(st.size)}MB`
    )
  }, 300_000)

  it('gpu_hevc 8bit：成品 hevc / yuv420p / hvc1', async () => {
    const out = path.join(outputDir, 'gpu_hevc_8bit.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    const started = Date.now()
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'gpu_hevc',
        bit_depth: '8bit',
        crf: 28,
        speed: 'medium',
        audio: 'copy',
        preserve_metadata: true,
        anti_reencode: false
      }),
      dateMs: dateInfo.epochMs,
      tools: gpuTools,
      fileTimes
    })
    const elapsed = Date.now() - started
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, gpuTools)
    expect(probe.videoCodec).toBe('hevc')
    expect(probe.pixFmt).toBe('yuv420p')
    expect(probe.bitDepth).toBe(8)
    expect(probe.codecTag.toLowerCase()).toBe('hvc1')
    expect(sameInstant(parseIsoDateTime(probe.formatTags.creation_time, UTC), TARGET)).toBe(true)
    bench.gpuHevc8 = { ms: elapsed, bytes: fs.statSync(out).size }
    console.log(
      `[gpu-bench] ${gpu.vendor} hevc8 5s：${(elapsed / 1000).toFixed(2)}s · ${mb(
        fs.statSync(out).size
      )}MB`
    )
  }, 300_000)

  it('gpu_h264：成品 h264 / yuv420p 8bit', async () => {
    const out = path.join(outputDir, 'gpu_h264_8bit.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    const started = Date.now()
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'gpu_h264',
        bit_depth: '8bit',
        crf: 23,
        speed: 'medium',
        audio: 'copy',
        preserve_metadata: true,
        anti_reencode: false
      }),
      dateMs: dateInfo.epochMs,
      tools: gpuTools,
      fileTimes
    })
    const elapsed = Date.now() - started
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, gpuTools)
    expect(probe.videoCodec).toBe('h264')
    expect(probe.pixFmt).toBe('yuv420p')
    expect(probe.bitDepth).toBe(8)
    expect(sameInstant(parseIsoDateTime(probe.formatTags.creation_time, UTC), TARGET)).toBe(true)
    bench.gpuH264 = { ms: elapsed, bytes: fs.statSync(out).size }
    console.log(
      `[gpu-bench] ${gpu.vendor} h264 5s：${(elapsed / 1000).toFixed(2)}s · ${mb(
        fs.statSync(out).size
      )}MB`
    )
  }, 300_000)

  it('gpu_h264 限速 5M（微信显卡预设路径，AMD vbr_peak / NVIDIA vbr）', async () => {
    const out = path.join(outputDir, 'gpu_h264_5m.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'gpu_h264',
        bit_depth: '8bit',
        crf: 24,
        speed: 'medium',
        maxrate_enabled: true,
        maxrate_mbps: 5,
        audio: 'aac128',
        preserve_metadata: true,
        anti_reencode: false
      }),
      dateMs: dateInfo.epochMs,
      tools: gpuTools,
      fileTimes
    })
    expect(result.ok, result.error).toBe(true)
    const probe = await probeMedia(out, gpuTools)
    expect(probe.videoCodec).toBe('h264')
    expect(probe.pixFmt).toBe('yuv420p')
    // 5 秒 × 5Mbps ≈ 3MB，给封装和音频留余量；不限速时同一片段是 50MB 级
    const size = fs.statSync(out).size
    expect(size).toBeLessThan(12 * 1024 * 1024)
    console.log(`[gpu-bench] ${gpu.vendor} h264 限速 5M 5s：${mb(size)}MB`)
  }, 300_000)

  it('gpu_hevc 抽样试压能出结果', async () => {
    const result = await sampleEstimate({
      src: srcClip,
      params: normalizeParams({
        encoder: 'gpu_hevc',
        bit_depth: '10bit',
        crf: 28,
        audio: 'copy'
      }),
      tools: gpuTools,
      hwDecode: true
    })
    expect(result.ok, result.error).toBe(true)
    expect(result.mb).toBeGreaterThan(0)
    console.log(`[gpu-bench] ${gpu.vendor} 抽样试压预估：${result.mb}MB`)
  }, 300_000)

  it('同参数 libx265 对照（记录耗时与体积，不做速度断言）', async () => {
    const out = path.join(outputDir, 'cpu_x265_10bit.mp4')
    const dateInfo = directorySourceDate(sourceProbe, srcClip)
    const started = Date.now()
    const result = await compressFile({
      src: srcClip,
      dst: out,
      params: normalizeParams({
        encoder: 'libx265',
        bit_depth: '10bit',
        crf: 28,
        speed: 'medium',
        audio: 'copy',
        preserve_metadata: true,
        anti_reencode: false
      }),
      dateMs: dateInfo.epochMs,
      tools: TOOLS,
      fileTimes
    })
    const elapsed = Date.now() - started
    expect(result.ok, result.error).toBe(true)
    bench.cpuX265 = { ms: elapsed, bytes: fs.statSync(out).size }
    console.log(
      `[gpu-bench] libx265 10bit 5s：${(elapsed / 1000).toFixed(2)}s · ${mb(
        fs.statSync(out).size
      )}MB`
    )
    if (bench.gpuHevc10 && bench.cpuX265) {
      console.log(
        `[gpu-bench] 对比：显卡 ${(bench.gpuHevc10.ms / 1000).toFixed(2)}s / ${mb(
          bench.gpuHevc10.bytes
        )}MB vs CPU ${(bench.cpuX265.ms / 1000).toFixed(2)}s / ${mb(bench.cpuX265.bytes)}MB`
      )
    }
  }, 300_000)
})
