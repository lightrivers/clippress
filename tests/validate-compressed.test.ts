import { describe, expect, it, vi } from 'vitest'
import { validateCompressed } from '../src/core/compress'
import { normalizeParams } from '../src/core/presets'
import { makeProbe } from './helpers'

/**
 * validateCompressed 会先跑 ffprobe 再判断。这里 mock 掉 probeMedia，
 * 直接验证「成品探测结果 + gpu_* 参数」这条完整路径。
 */
const mocks = vi.hoisted(() => ({ probe: null as unknown }))

vi.mock('../src/core/probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/probe')>()
  return {
    ...actual,
    probeMedia: vi.fn(async () => mocks.probe)
  }
})

const sourceProbe = makeProbe()

describe('validateCompressed 显卡成品判断', () => {
  it('gpu_hevc 10bit 成品通过', async () => {
    mocks.probe = makeProbe()
    const result = await validateCompressed({
      tempPath: 'D:\\out\\gpu_hevc.mp4',
      params: normalizeParams({ encoder: 'gpu_hevc', bit_depth: '10bit', crf: 30 }),
      sourceProbe,
      dateMs: null
    })
    expect(result.ok, result.reason).toBe(true)
  })

  it('gpu_hevc 位深不符时拒绝', async () => {
    mocks.probe = makeProbe()
    const result = await validateCompressed({
      tempPath: 'D:\\out\\gpu_hevc_8.mp4',
      params: normalizeParams({ encoder: 'gpu_hevc', bit_depth: '8bit' }),
      sourceProbe,
      dateMs: null
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('位深')
  })

  it('gpu_hevc 编码不是 hevc 时拒绝', async () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    mocks.probe = probe
    const result = await validateCompressed({
      tempPath: 'D:\\out\\gpu_hevc_wrong.mp4',
      params: normalizeParams({ encoder: 'gpu_hevc' }),
      sourceProbe,
      dateMs: null
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('hevc')
  })

  it('gpu_h264 正常通过，10bit 成品拒绝', async () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    mocks.probe = probe
    const params = normalizeParams({ encoder: 'gpu_h264', bit_depth: '8bit' })
    const ok = await validateCompressed({
      tempPath: 'D:\\out\\gpu_h264.mp4',
      params,
      sourceProbe,
      dateMs: null
    })
    expect(ok.ok, ok.reason).toBe(true)

    const tenBit = makeProbe()
    tenBit.video = {
      ...tenBit.video,
      codec_name: 'h264',
      codec_tag_string: 'avc1',
      pix_fmt: 'yuv420p10le'
    }
    mocks.probe = tenBit
    const bad = await validateCompressed({
      tempPath: 'D:\\out\\gpu_h264_10.mp4',
      params,
      sourceProbe,
      dateMs: null
    })
    expect(bad.ok).toBe(false)
    expect(bad.reason).toContain('yuv420p')
  })
})
