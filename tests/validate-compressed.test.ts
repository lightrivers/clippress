import { describe, expect, it, vi } from 'vitest'
import { validateCompressed, validateOutputProbe } from '../src/core/compress'
import { formatAppleTag, formatUtcTag } from '../src/core/dates'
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

/**
 * 无损直通（copy）曾经在编码判断后提前 return，跳过了 hvc1 与三层拍摄日期校验；
 * 而 archive（风景无损）预设恰好就是 copy。这里直接针对纯函数补齐回归。
 */
describe('无损直通 copy 分支的日期/hvc1 校验', () => {
  const DATE_MS = Date.parse('2026-11-24T08:39:11Z')

  function copyOutput(options: {
    creation?: string | null
    apple?: string | null
    codecTag?: string
    codecName?: string
  } = {}) {
    const probe = makeProbe()
    const tags: Record<string, string> = {}
    if (options.creation !== null) tags.creation_time = options.creation ?? formatUtcTag(DATE_MS)
    if (options.apple !== null) {
      tags['com.apple.quicktime.creationdate'] = options.apple ?? formatAppleTag(DATE_MS)
    }
    probe.formatTags = tags
    if (options.codecTag) probe.video = { ...probe.video, codec_tag_string: options.codecTag }
    if (options.codecName) probe.video = { ...probe.video, codec_name: options.codecName }
    return probe
  }

  function check(out: ReturnType<typeof makeProbe>) {
    return validateOutputProbe({
      out,
      params: normalizeParams({ encoder: 'copy' }),
      sourceProbe: makeProbe(),
      dateMs: DATE_MS
    })
  }

  it('日期完全正确时通过', () => {
    const result = check(copyOutput())
    expect(result.ok, result.reason).toBe(true)
  })

  it('creation_time 漂移 60 秒必须被检出（不再提前 return 放行）', () => {
    const result = check(copyOutput({ creation: formatUtcTag(DATE_MS + 60_000) }))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('creation_time')
  })

  it('Apple 拍摄日期缺失必须被检出', () => {
    const result = check(copyOutput({ apple: null }))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Apple')
  })

  it('Apple 拍摄日期漂移必须被检出', () => {
    const result = check(copyOutput({ apple: formatAppleTag(DATE_MS + 60_000) }))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Apple')
  })

  it('HEVC 成品丢失 hvc1 tag 必须被检出', () => {
    const result = check(copyOutput({ codecTag: 'hev1' }))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('hvc1')
  })

  it('copy 仍保留「编码与源片一致」判定', () => {
    const result = check(copyOutput({ codecName: 'h264' }))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('编码')
  })

  it('非 copy 档位的日期校验不回退', () => {
    const result = validateOutputProbe({
      out: copyOutput({ creation: formatUtcTag(DATE_MS + 60_000) }),
      params: normalizeParams({ encoder: 'libx265', bit_depth: '10bit', crf: 30 }),
      sourceProbe: makeProbe(),
      dateMs: DATE_MS
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('creation_time')
  })
})
