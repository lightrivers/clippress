import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildCompressCommand,
  buildSampleCommand,
  videoEncodeArgs
} from '../src/core/ffmpeg-cmd'
import { gpuFailureText, validateOutputProbe } from '../src/core/compress'
import { detectGpuEncoders } from '../src/core/gpu'
import {
  loadPresetsFromFile,
  normalizeParams,
  reencodeRisk,
  savePresetsToFile
} from '../src/core/presets'
import { estimateOutputMB, formatParamSummary } from '../src/shared/ui-data'
import {
  GPU_H264_SIZE_RATIO,
  GPU_PRESET_OVERRIDES,
  GPU_SIZE_RATIO_TABLE,
  gpuEncoderList,
  gpuEncoderName,
  gpuParamsForPreset,
  gpuPresetOverride,
  gpuPresetSummary,
  gpuVideoArgs,
  hevcAmfSizeRatio
} from '../src/shared/gpu-profiles'
import type { CaptureResult } from '../src/core/runner'
import type { CompressParams } from '../src/shared/types'
import { makeProbe } from './helpers'

const TOOLS = { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
const DATE = Date.UTC(2026, 10, 24, 8, 39, 11)

function ok(code = 0): CaptureResult {
  return { code, stdout: '', stderr: code === 0 ? '' : 'boom' }
}

type Support = Record<string, { ok: boolean; tenBit?: boolean }>

/** 按命令里的 -c:v 与是否带 p010le 判定成功，模拟不同显卡组合。 */
function fakeRunner(
  support: Support,
  calls: string[][] = []
): (cmd: string[], timeoutMs?: number) => Promise<CaptureResult> {
  return async (cmd, _timeoutMs) => {
    calls.push(cmd)
    const flag = cmd.indexOf('-c:v')
    const encoder = flag >= 0 ? cmd[flag + 1] : ''
    const tenBit = cmd.includes('p010le')
    const entry = support[encoder]
    const works = Boolean(entry?.ok) && (!tenBit || entry?.tenBit !== false)
    return ok(works ? 0 : 1)
  }
}

const NVIDIA_ALL: Support = {
  hevc_nvenc: { ok: true, tenBit: true },
  h264_nvenc: { ok: true }
}
const AMD_ALL: Support = {
  hevc_amf: { ok: true, tenBit: true },
  h264_amf: { ok: true }
}

describe('显卡编码器检测', () => {
  it('N 卡与 A 卡都可用时优先 NVIDIA', async () => {
    const calls: string[][] = []
    const gpu = await detectGpuEncoders(TOOLS, {
      platform: 'win32',
      run: fakeRunner({ ...NVIDIA_ALL, ...AMD_ALL }, calls)
    })
    expect(gpu.vendor).toBe('nvidia')
    expect(gpu.hevc).toBe(true)
    expect(gpu.hevc10).toBe(true)
    expect(gpu.h264).toBe(true)
    expect(gpu.label).toContain('NVIDIA')
    // 6 个检测项各自独立跑一次测试编码
    expect(calls).toHaveLength(6)
    for (const cmd of calls) {
      expect(cmd.join(' ')).toContain('s=640x360')
      expect(cmd.join(' ')).toContain('-frames:v 3')
      expect(cmd[cmd.length - 1]).toBe('-')
      expect(cmd[cmd.length - 2]).toBe('null')
      expect(cmd[cmd.length - 3]).toBe('-f')
    }
  })

  it('只有 AMD 可用时返回 AMD，并区分 H.265 / 10bit / H.264', async () => {
    const gpu = await detectGpuEncoders(TOOLS, {
      platform: 'win32',
      run: fakeRunner(AMD_ALL)
    })
    expect(gpu).toMatchObject({
      vendor: 'amd',
      hevc: true,
      hevc10: true,
      h264: true
    })
    expect(gpu.label).toContain('AMD')
  })

  it('AMD HEVC 可用但 10bit 失败时 hevc10=false', async () => {
    const gpu = await detectGpuEncoders(TOOLS, {
      platform: 'win32',
      run: fakeRunner({
        hevc_amf: { ok: true, tenBit: false },
        h264_amf: { ok: true }
      })
    })
    expect(gpu.vendor).toBe('amd')
    expect(gpu.hevc).toBe(true)
    expect(gpu.hevc10).toBe(false)
    expect(gpu.h264).toBe(true)
  })

  it('全都不行时 vendor=null 且给出中文 label', async () => {
    const gpu = await detectGpuEncoders(TOOLS, {
      platform: 'win32',
      run: fakeRunner({})
    })
    expect(gpu).toEqual({
      vendor: null,
      hevc: false,
      hevc10: false,
      h264: false,
      label: '无显卡编码'
    })
  })

  it('非 Windows（macOS）直接返回不可用，不跑测试命令', async () => {
    const calls: string[][] = []
    const gpu = await detectGpuEncoders(TOOLS, {
      platform: 'darwin',
      run: fakeRunner({ ...NVIDIA_ALL, ...AMD_ALL }, calls)
    })
    expect(gpu.vendor).toBeNull()
    expect(calls).toHaveLength(0)
    expect(gpu.label).toContain('不支持')
  })

  it('某一项抛错/超时不影响其他项', async () => {
    const runner = async (cmd: string[]): Promise<CaptureResult> => {
      const index = cmd.indexOf('-c:v')
      if (cmd[index + 1] === 'hevc_amf' && !cmd.includes('p010le')) throw new Error('超时')
      if (cmd[index + 1] === 'h264_amf') return ok(0)
      return ok(1)
    }
    const gpu = await detectGpuEncoders(TOOLS, { platform: 'win32', run: runner })
    expect(gpu.vendor).toBe('amd')
    expect(gpu.hevc).toBe(false)
    expect(gpu.h264).toBe(true)
    expect(gpu.label).toContain('仅 H.264')
  })

  it('10bit 检测命令带 p010le + main10，8bit 检测不带', async () => {
    const calls: string[][] = []
    await detectGpuEncoders(TOOLS, {
      platform: 'win32',
      run: fakeRunner({ ...NVIDIA_ALL, ...AMD_ALL }, calls)
    })
    const tenBitCalls = calls.filter((cmd) => cmd.includes('p010le'))
    expect(tenBitCalls).toHaveLength(2)
    for (const cmd of tenBitCalls) {
      expect(cmd[cmd.indexOf('-profile:v') + 1]).toBe('main10')
    }
  })

  it('把超时时间透传给每项检测', async () => {
    const spy = vi.fn(async (_cmd: string[], _timeoutMs?: number) => ok(0))
    await detectGpuEncoders(TOOLS, { platform: 'win32', run: spy, timeoutMs: 4321 })
    expect(spy).toHaveBeenCalledTimes(6)
    for (const call of spy.mock.calls) expect(call[1]).toBe(4321)
  })
})

describe('gpuVideoArgs', () => {
  it('AMD HEVC 10bit 不限速：cqp + QP=CRF+7（I 帧再 -2）+ hvc1', () => {
    expect(
      gpuVideoArgs({
        vendor: 'amd',
        codec: 'hevc',
        crf: 30,
        bitDepth: '10bit',
        speed: 'medium',
        maxrateMbps: null
      })
    ).toEqual([
      '-c:v', 'hevc_amf',
      '-pix_fmt', 'p010le',
      '-profile:v', 'main10',
      '-quality', 'quality',
      '-rc', 'cqp',
      '-qp_i', '35',
      '-qp_p', '37',
      '-tag:v', 'hvc1'
    ])
  })

  it('AMD HEVC 8bit 用 yuv420p 且不写 main10', () => {
    const args = gpuVideoArgs({
      vendor: 'amd',
      codec: 'hevc',
      crf: 26,
      bitDepth: '8bit',
      speed: 'slow',
      maxrateMbps: null
    })
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('yuv420p')
    expect(args).not.toContain('-profile:v')
    expect(args[args.indexOf('-quality') + 1]).toBe('high_quality')
    expect(args[args.indexOf('-qp_i') + 1]).toBe('31')
    expect(args[args.indexOf('-qp_p') + 1]).toBe('33')
    expect(args[args.indexOf('-tag:v') + 1]).toBe('hvc1')
  })

  it('AMD 限速走 vbr_peak + 目标码率 + maxrate/bufsize，且不再写 cqp', () => {
    const args = gpuVideoArgs({
      vendor: 'amd',
      codec: 'hevc',
      crf: 30,
      bitDepth: '10bit',
      speed: 'fast',
      maxrateMbps: 4.5
    })
    expect(args[args.indexOf('-rc') + 1]).toBe('vbr_peak')
    expect(args[args.indexOf('-b:v') + 1]).toBe('4.5M')
    expect(args[args.indexOf('-maxrate') + 1]).toBe('4.5M')
    expect(args[args.indexOf('-bufsize') + 1]).toBe('9M')
    expect(args).not.toContain('-qp_i')
    expect(args[args.indexOf('-quality') + 1]).toBe('balanced')
  })

  it('AMD H.264 限速同样是 vbr_peak + 目标码率（qvbr 不遵守 maxrate）', () => {
    const args = gpuVideoArgs({
      vendor: 'amd',
      codec: 'h264',
      crf: 24,
      bitDepth: '8bit',
      speed: 'medium',
      maxrateMbps: 5
    })
    expect(args[args.indexOf('-rc') + 1]).toBe('vbr_peak')
    expect(args[args.indexOf('-b:v') + 1]).toBe('5M')
    expect(args[args.indexOf('-maxrate') + 1]).toBe('5M')
    expect(args[args.indexOf('-bufsize') + 1]).toBe('10M')
    expect(args).not.toContain('-qp_i')
    expect(args).not.toContain('-qvbr_quality_level')
  })

  it('H.264 即使传 10bit 也强制 8bit，且不加 hvc1', () => {
    const args = gpuVideoArgs({
      vendor: 'amd',
      codec: 'h264',
      crf: 24,
      bitDepth: '10bit',
      speed: 'medium',
      maxrateMbps: 5
    })
    expect(args[args.indexOf('-c:v') + 1]).toBe('h264_amf')
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('yuv420p')
    expect(args).not.toContain('-profile:v')
    expect(args).not.toContain('-tag:v')
  })

  it('NVIDIA HEVC 10bit 不限速：vbr + cq + b:v 0 + AQ', () => {
    const args = gpuVideoArgs({
      vendor: 'nvidia',
      codec: 'hevc',
      crf: 28,
      bitDepth: '10bit',
      speed: 'medium',
      maxrateMbps: null
    })
    expect(args[args.indexOf('-c:v') + 1]).toBe('hevc_nvenc')
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('p010le')
    expect(args[args.indexOf('-profile:v') + 1]).toBe('main10')
    expect(args[args.indexOf('-preset') + 1]).toBe('p6')
    expect(args[args.indexOf('-tune') + 1]).toBe('hq')
    expect(args[args.indexOf('-rc') + 1]).toBe('vbr')
    expect(args[args.indexOf('-cq') + 1]).toBe('33')
    expect(args[args.indexOf('-b:v') + 1]).toBe('0')
    expect(args[args.indexOf('-spatial-aq') + 1]).toBe('1')
    expect(args[args.indexOf('-aq-strength') + 1]).toBe('8')
    expect(args[args.indexOf('-rc-lookahead') + 1]).toBe('32')
    expect(args[args.indexOf('-multipass') + 1]).toBe('qres')
    expect(args[args.indexOf('-tag:v') + 1]).toBe('hvc1')
  })

  it('NVIDIA 限速在 vbr 上追加 maxrate/bufsize', () => {
    const args = gpuVideoArgs({
      vendor: 'nvidia',
      codec: 'hevc',
      crf: 30,
      bitDepth: '10bit',
      speed: 'veryfast',
      maxrateMbps: 5
    })
    expect(args[args.indexOf('-preset') + 1]).toBe('p1')
    expect(args[args.indexOf('-maxrate') + 1]).toBe('5M')
    expect(args[args.indexOf('-bufsize') + 1]).toBe('10M')
    expect(args[args.indexOf('-rc') + 1]).toBe('vbr')
  })

  it('NVIDIA H.264 8bit 不写 main10 / hvc1，slow 用 p7', () => {
    const args = gpuVideoArgs({
      vendor: 'nvidia',
      codec: 'h264',
      crf: 23,
      bitDepth: '8bit',
      speed: 'slow',
      maxrateMbps: null
    })
    expect(args[args.indexOf('-c:v') + 1]).toBe('h264_nvenc')
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('yuv420p')
    expect(args[args.indexOf('-preset') + 1]).toBe('p7')
    expect(args).not.toContain('-profile:v')
    expect(args).not.toContain('-tag:v')
  })

  it('速度档映射：AMD speed/speed/balanced/quality，NVIDIA p2/p3/p5/p7', () => {
    const amd = (['veryfast', 'fast', 'medium', 'slow'] as const).map(
      (speed) =>
        gpuVideoArgs({
          vendor: 'amd',
          codec: 'h264',
          crf: 24,
          bitDepth: '8bit',
          speed,
          maxrateMbps: null
        })[
          gpuVideoArgs({
            vendor: 'amd',
            codec: 'h264',
            crf: 24,
            bitDepth: '8bit',
            speed,
            maxrateMbps: null
          }).indexOf('-quality') + 1
        ]
    )
    expect(amd).toEqual(['speed', 'balanced', 'quality', 'high_quality'])
    const nv = (['veryfast', 'fast', 'medium', 'slow'] as const).map((speed) => {
      const args = gpuVideoArgs({
        vendor: 'nvidia',
        codec: 'h264',
        crf: 24,
        bitDepth: '8bit',
        speed,
        maxrateMbps: null
      })
      return args[args.indexOf('-preset') + 1]
    })
    expect(nv).toEqual(['p1', 'p3', 'p6', 'p7'])
  })
})

describe('显卡预设与体积倍率', () => {
  it('NVIDIA / AMD 都提供 daily、wechat 推荐值，archive 不在表里', () => {
    for (const vendor of ['nvidia', 'amd'] as const) {
      expect(gpuPresetOverride(vendor, 'daily')).toMatchObject({
        encoder: 'gpu_hevc',
        bit_depth: '10bit'
      })
      expect(gpuPresetOverride(vendor, 'wechat')).toMatchObject({
        encoder: 'gpu_h264',
        bit_depth: '8bit',
        maxrate_enabled: true
      })
      expect(gpuPresetOverride(vendor, 'archive')).toBeNull()
      expect(GPU_PRESET_OVERRIDES[vendor].daily.badge.length).toBeGreaterThan(0)
    }
  })

  it('gpuParamsForPreset 只换编码相关字段，保留帧率/分辨率/元数据', () => {
    const base = normalizeParams({
      encoder: 'libx265',
      bit_depth: '10bit',
      crf: 28,
      fps: 'half',
      resolution: '1080p',
      preserve_metadata: false,
      anti_reencode: true
    })
    const gpu = gpuParamsForPreset(base, 'amd', 'daily')
    expect(gpu.encoder).toBe('gpu_hevc')
    expect(gpu.crf).toBe(GPU_PRESET_OVERRIDES.amd.daily.crf)
    expect(gpu.fps).toBe('half')
    expect(gpu.resolution).toBe('1080p')
    expect(gpu.preserve_metadata).toBe(false)
    expect(gpu.anti_reencode).toBe(true)
    // archive 是 copy，没有推荐值，原样返回
    expect(gpuParamsForPreset(base, 'amd', 'archive').encoder).toBe('libx265')
  })

  it('gpuPresetSummary 带厂商与编码器信息，copy 显示与显卡无关', () => {
    expect(gpuPresetSummary('amd', normalizeParams({ encoder: 'gpu_hevc', crf: 30, bit_depth: '10bit' }))).toContain(
      'AMD AMF H.265 10bit'
    )
    expect(gpuPresetSummary('nvidia', normalizeParams({ encoder: 'gpu_h264' }))).toContain(
      'NVIDIA NVENC H.264 8bit'
    )
    expect(gpuPresetSummary('amd', normalizeParams({ encoder: 'copy' }))).toContain('与显卡无关')
  })

  it('编码器名、编码器清单与体积倍率表', () => {
    expect(gpuEncoderName('amd', 'hevc')).toBe('hevc_amf')
    expect(gpuEncoderName('nvidia', 'h264')).toBe('h264_nvenc')
    expect(gpuEncoderList('amd')).toContain('hevc_amf')
    expect(gpuEncoderList('nvidia')).toContain('h264_nvenc')
    // 实测表（2026-12-01）：CRF28 → 0.988，CRF26 → 0.929，中间线性插值
    expect(hevcAmfSizeRatio(28)).toBeCloseTo(0.988, 3)
    expect(hevcAmfSizeRatio(26)).toBeCloseTo(0.929, 3)
    expect(hevcAmfSizeRatio(27)).toBeCloseTo((0.929 + 0.988) / 2, 3)
    // 表外做线性外推并有上下限
    expect(hevcAmfSizeRatio(15)).toBeGreaterThanOrEqual(0.75)
    expect(hevcAmfSizeRatio(40)).toBeLessThanOrEqual(1.2)
    expect(GPU_H264_SIZE_RATIO).toBeCloseTo(1.057, 3)
    expect(GPU_SIZE_RATIO_TABLE[0]).toEqual([22, 0.847])
  })
})

describe('参数规范化、预估与摘要覆盖显卡编码', () => {
  it('normalizeParams 接受 gpu_hevc / gpu_h264，H.264 强制 8bit', () => {
    expect(normalizeParams({ encoder: 'gpu_hevc', bit_depth: '10bit' })).toMatchObject({
      encoder: 'gpu_hevc',
      bit_depth: '10bit'
    })
    expect(normalizeParams({ encoder: 'gpu_h264', bit_depth: '10bit' })).toMatchObject({
      encoder: 'gpu_h264',
      bit_depth: '8bit'
    })
  })

  it('微信预设配显卡 H.264 不触发防误二压', () => {
    expect(reencodeRisk({ isH264: true, bitRate: 8_000_000 }, 'wechat', 'gpu_h264')).toBe(false)
    expect(reencodeRisk({ isH264: true, bitRate: 8_000_000 }, 'daily', 'gpu_hevc')).toBe(true)
  })

  it('公式粗估乘以显卡体积倍率', () => {
    const item = {
      sizeMB: 234.7,
      isH264: false,
      fps: 50,
      hasTrashStreams: false,
      durationSec: 54.8,
      width: 1920,
      height: 1080,
      hasAudio: true,
      audioKbps: 128
    }
    const cpuHevc = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', crf: 30 }))
    const gpuHevc = estimateOutputMB(item, normalizeParams({ encoder: 'gpu_hevc', crf: 30 }))
    expect(gpuHevc / cpuHevc).toBeCloseTo(hevcAmfSizeRatio(30), 1)
    const cpuH264 = estimateOutputMB(item, normalizeParams({ encoder: 'libx264', crf: 23 }))
    const gpuH264 = estimateOutputMB(item, normalizeParams({ encoder: 'gpu_h264', crf: 23 }))
    expect(gpuH264 / cpuH264).toBeCloseTo(GPU_H264_SIZE_RATIO, 1)
  })

  it('显卡粗估不受速度档影响（AMF 同 QP 下体积几乎不变），CPU 仍受 preset 影响', () => {
    const item = {
      sizeMB: 234.7,
      isH264: false,
      fps: 50,
      hasTrashStreams: false,
      durationSec: 54.8,
      width: 1920,
      height: 1080,
      hasAudio: true,
      audioKbps: 128
    }
    const gpuFast = estimateOutputMB(item, normalizeParams({ encoder: 'gpu_hevc', crf: 28, speed: 'veryfast' }))
    const gpuSlow = estimateOutputMB(item, normalizeParams({ encoder: 'gpu_hevc', crf: 28, speed: 'slow' }))
    expect(gpuFast).toBeCloseTo(gpuSlow, 3)
    const cpuFast = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', crf: 28, speed: 'veryfast' }))
    const cpuSlow = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', crf: 28, speed: 'slow' }))
    expect(cpuFast).toBeGreaterThan(cpuSlow)
  })

  it('formatParamSummary 显示「显卡 H.265 · AMD」', () => {
    const text = formatParamSummary(
      normalizeParams({ encoder: 'gpu_hevc', bit_depth: '10bit', crf: 30 }),
      { mode: 'source', subdir: '_output', suffix: '_REC' },
      'amd'
    )
    expect(text).toContain('显卡 H.265 · AMD')
    expect(text).toContain('10bit')
    expect(text).toContain('CRF 30')
    const nv = formatParamSummary(
      normalizeParams({ encoder: 'gpu_h264', crf: 24 }),
      { mode: 'custom', subdir: '', suffix: '' },
      'nvidia'
    )
    expect(nv).toContain('显卡 H.264 · NVIDIA')
    // 没有厂商信息时仍然明确是显卡编码，不冒充 CPU
    const unknown = formatParamSummary(normalizeParams({ encoder: 'gpu_hevc' }), {
      mode: 'source',
      subdir: '_output',
      suffix: ''
    })
    expect(unknown).toContain('显卡 H.265')
    expect(unknown).not.toContain('x265')
  })
})

describe('显卡命令构建', () => {
  const AMD_TOOLS = { ...TOOLS, gpuVendor: 'amd' as const }
  const NV_TOOLS = { ...TOOLS, gpuVendor: 'nvidia' as const }

  it('AMD gpu_hevc 10bit：hevc_amf + cqp + hvc1，且没有 x265 参数', () => {
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.MP4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe: makeProbe(),
      params: normalizeParams({ encoder: 'gpu_hevc', bit_depth: '10bit', crf: 30 }),
      dateMs: DATE,
      tools: AMD_TOOLS
    })
    expect(cmd[cmd.indexOf('-c:v') + 1]).toBe('hevc_amf')
    expect(cmd[cmd.indexOf('-pix_fmt') + 1]).toBe('p010le')
    expect(cmd[cmd.indexOf('-profile:v') + 1]).toBe('main10')
    expect(cmd[cmd.indexOf('-tag:v') + 1]).toBe('hvc1')
    expect(cmd[cmd.indexOf('-rc') + 1]).toBe('cqp')
    expect(cmd).not.toContain('-x265-params')
    expect(cmd).not.toContain('-crf')
    expect(cmd.join(' ')).toContain('creation_time=2026-11-24T08:39:11.000000Z')
  })

  it('NVIDIA gpu_h264 微信限速：h264_nvenc + vbr + maxrate，无 hvc1', () => {
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.MP4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe: makeProbe(),
      params: normalizeParams({
        encoder: 'gpu_h264',
        crf: 24,
        maxrate_enabled: true,
        maxrate_mbps: 5,
        audio: 'aac128'
      }),
      dateMs: DATE,
      tools: NV_TOOLS
    })
    expect(cmd[cmd.indexOf('-c:v') + 1]).toBe('h264_nvenc')
    expect(cmd[cmd.indexOf('-rc') + 1]).toBe('vbr')
    expect(cmd[cmd.indexOf('-maxrate') + 1]).toBe('5M')
    expect(cmd[cmd.indexOf('-bufsize') + 1]).toBe('10M')
    expect(cmd).not.toContain('-tag:v')
    expect(cmd[cmd.indexOf('-c:a') + 1]).toBe('aac')
  })

  it('没有显卡厂商时明确报中文错误，绝不悄悄退回 CPU', () => {
    const params = normalizeParams({ encoder: 'gpu_hevc' })
    expect(() => videoEncodeArgs(params, makeProbe(), TOOLS)).toThrow(/未检测到可用的显卡编码器/)
    expect(() =>
      buildCompressCommand({
        src: 'a.mp4',
        tempOut: 'o.mp4',
        probe: makeProbe(),
        params,
        dateMs: DATE,
        tools: TOOLS
      })
    ).toThrow(/改用 CPU 编码/)
  })

  it('抽样试压与压制共用同一套显卡参数，输出裸码流格式正确', () => {
    const params = normalizeParams({ encoder: 'gpu_h264', crf: 24, maxrate_enabled: true })
    const cmd = buildSampleCommand({
      src: 'a.mp4',
      out: 'seg0.h264',
      startSec: 3,
      seconds: 3,
      probe: makeProbe(),
      params,
      tools: AMD_TOOLS
    })
    expect(cmd.join(' ')).toContain(videoEncodeArgs(params, makeProbe(), AMD_TOOLS).join(' '))
    expect(cmd[cmd.indexOf('-f') + 1]).toBe('h264')
    const hevc = buildSampleCommand({
      src: 'a.mp4',
      out: 'seg0.hevc',
      startSec: 3,
      seconds: 3,
      probe: makeProbe(),
      params: normalizeParams({ encoder: 'gpu_hevc' }),
      tools: AMD_TOOLS
    })
    expect(hevc[hevc.indexOf('-f') + 1]).toBe('hevc')
  })

  it('显卡失败文案带具体编码器名和改用 CPU 的提示', () => {
    const text = gpuFailureText(
      normalizeParams({ encoder: 'gpu_hevc' }),
      AMD_TOOLS,
      1,
      'encoder error'
    )
    expect(text).toContain('显卡编码失败（hevc_amf）')
    expect(text).toContain('encoder error')
    expect(text).toContain('改用 CPU 编码')
    expect(gpuFailureText(normalizeParams({ encoder: 'libx265' }), AMD_TOOLS, 1, 'x')).toBe(
      'ffmpeg 失败（1）：x'
    )
  })
})

describe('成品校验覆盖显卡编码', () => {
  const sourceProbe = makeProbe()
  const gpuHevc10 = normalizeParams({ encoder: 'gpu_hevc', bit_depth: '10bit' })
  const gpuHevc8 = normalizeParams({ encoder: 'gpu_hevc', bit_depth: '8bit' })
  const gpuH264 = normalizeParams({ encoder: 'gpu_h264', bit_depth: '8bit' })

  it('gpu_hevc 10bit 成品（hevc/p010le/hvc1）通过', () => {
    const out = makeProbe()
    expect(validateOutputProbe({ out, params: gpuHevc10, sourceProbe, dateMs: null })).toEqual({
      ok: true,
      reason: ''
    })
  })

  it('gpu_hevc 8bit 遇到 10bit 成品会被拒绝', () => {
    const out = makeProbe()
    const check = validateOutputProbe({ out, params: gpuHevc8, sourceProbe, dateMs: null })
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('位深')
  })

  it('gpu_hevc 成品编码不是 hevc 会被拒绝', () => {
    const out = makeProbe()
    out.video = { ...out.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    const check = validateOutputProbe({ out, params: gpuHevc10, sourceProbe, dateMs: null })
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('hevc')
  })

  it('gpu_hevc 缺少 hvc1 tag 会被拒绝', () => {
    const out = makeProbe()
    out.video = { ...out.video, codec_tag_string: 'hev1' }
    const check = validateOutputProbe({ out, params: gpuHevc10, sourceProbe, dateMs: null })
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('hvc1')
  })

  it('gpu_h264 必须是 h264 8bit yuv420p', () => {
    const out = makeProbe()
    out.video = { ...out.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    expect(validateOutputProbe({ out, params: gpuH264, sourceProbe, dateMs: null }).ok).toBe(true)
    out.video = { ...out.video, pix_fmt: 'yuv420p10le' }
    expect(validateOutputProbe({ out, params: gpuH264, sourceProbe, dateMs: null }).ok).toBe(false)
  })

  it('显卡成品同样校验三层拍摄日期', () => {
    const tags = {
      creation_time: '2026-11-24T08:39:11.000000Z',
      'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00'
    }
    const out = makeProbe({ formatTags: tags })
    const check = validateOutputProbe({ out, params: gpuHevc10, sourceProbe, dateMs: DATE })
    expect(check.ok).toBe(true)
    const wrong = makeProbe({
      formatTags: { ...tags, creation_time: '2026-11-24T08:39:20.000000Z' }
    })
    const bad = validateOutputProbe({ out: wrong, params: gpuHevc10, sourceProbe, dateMs: DATE })
    expect(bad.ok).toBe(false)
    expect(bad.reason).toContain('creation_time')
  })
})

describe('预设文件保留显卡参数', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('savePresetsToFile / loadPresetsFromFile 原样保留 gpu_params', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-gpu-'))
    dirs.push(dir)
    const file = path.join(dir, 'presets.json')
    const params = normalizeParams({
      encoder: 'gpu_hevc',
      bit_depth: '10bit',
      crf: 31,
      maxrate_enabled: true,
      maxrate_mbps: 12
    })
    savePresetsToFile(file, [
      {
        id: 'daily',
        name: '日常记录·高压缩',
        suggest_subdir: '_output',
        suggest_suffix: '_REC',
        params: normalizeParams({ encoder: 'libx265' }),
        gpu_params: params
      }
    ])
    const loaded = loadPresetsFromFile(file)
    expect(loaded.repaired).toBe(false)
    const daily = loaded.presets.find((p) => p.id === 'daily')
    expect(daily?.gpu_params).toMatchObject({
      encoder: 'gpu_hevc',
      crf: 31,
      maxrate_enabled: true,
      maxrate_mbps: 12
    })
    // 缺省且文件里没有 gpu_params 的预设不应凭空多出该字段
    const wechat = loaded.presets.find((p) => p.id === 'wechat')
    expect(wechat?.gpu_params).toBeUndefined()
  })
})
