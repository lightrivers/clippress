import { describe, expect, it } from 'vitest'
import { MediaProbe, fractionText, parseFraction, parseProbeJson } from '../src/core/probe'
import { probeJsonWith } from './helpers'

describe('ffprobe JSON 解析', () => {
  it('识别主视频流并排除 attached_pic 封面', () => {
    const json = JSON.stringify({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'hevc',
          pix_fmt: 'yuv420p10le',
          width: 1920,
          height: 1080,
          avg_frame_rate: '50/1',
          disposition: { attached_pic: 0 }
        },
        {
          index: 5,
          codec_type: 'video',
          codec_name: 'mjpeg',
          disposition: { attached_pic: 1 }
        }
      ],
      format: { duration: '10.0', size: '1000', bit_rate: '800000' }
    })
    const probe = parseProbeJson('/tmp/a.mp4', json)
    expect(probe.video?.codec_name).toBe('hevc')
    expect(probe.attachedPicCount).toBe(1)
  })

  it('格式级 duration / bit_rate 优先，缺失时从容积与时长推算', () => {
    const probe = parseProbeJson(
      '/tmp/a.mp4',
      JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'h264', bit_rate: '1000000' }],
        format: { duration: '2.0', size: '1000000' }
      })
    )
    expect(probe.duration).toBe(2)
    expect(probe.bitRate).toBe(1_000_000)
  })

  it('format_tags key 被转小写并保留', () => {
    const probe = parseProbeJson(
      '/tmp/a.mp4',
      JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'hevc' }],
        format: { tags: { Creation_Time: '2026-11-24T08:39:11Z' } }
      })
    )
    expect(probe.formatTags.creation_time).toBe('2026-11-24T08:39:11Z')
  })

  it('识别 HEVC hvc1 与 H.264', () => {
    expect(probeJsonWith()).toBeTruthy()
    const probe = parseProbeJson('/tmp/a.mp4', probeJsonWith())
    expect(probe.isHevc).toBe(true)
    expect(probe.isH264).toBe(false)
    probe.video = { ...probe.video, codec_name: 'h264', codec_tag_string: 'avc1' }
    expect(probe.isH264).toBe(true)
    expect(probe.isHevc).toBe(false)
  })

  it('从 pix_fmt 推断 10bit / 8bit', () => {
    const probe = parseProbeJson('/tmp/a.mp4', probeJsonWith())
    expect(probe.bitDepth).toBe(10)
    probe.video = { ...probe.video, pix_fmt: 'yuv420p' }
    expect(probe.bitDepth).toBe(8)
  })

  it('统计 data 流与音频流数量', () => {
    const probe = parseProbeJson(
      '/tmp/a.mp4',
      JSON.stringify({
        streams: [
          { codec_type: 'video', codec_name: 'hevc' },
          { codec_type: 'audio', codec_name: 'aac' },
          { codec_type: 'audio', codec_name: 'aac' },
          { codec_type: 'data', codec_tag_string: 'djmd' },
          { codec_type: 'data', codec_tag_string: 'dbgi' }
        ],
        format: {}
      })
    )
    expect(probe.audios.length).toBe(2)
    expect(probe.dataStreamCount).toBe(2)
  })

  it('50/1 帧率解析', () => {
    const probe = parseProbeJson('/tmp/a.mp4', probeJsonWith())
    expect(probe.fpsValue).toBe(50)
    expect(probe.fpsFraction).toEqual({ num: 50, den: 1 })
  })

  it('avg_frame_rate 为 0/0 时回落 r_frame_rate', () => {
    const probe = parseProbeJson(
      '/tmp/a.mp4',
      JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'hevc', avg_frame_rate: '0/0', r_frame_rate: '30000/1001' }],
        format: {}
      })
    )
    expect(probe.fpsValue).toBeCloseTo(29.97, 2)
  })

  it('toInfo 输出可 IPC 序列化结构', () => {
    const info = parseProbeJson('/tmp/a.mp4', probeJsonWith()).toInfo()
    expect(info).toMatchObject({ videoCodec: 'hevc', width: 1920, height: 1080, fps: 50 })
    expect(() => JSON.stringify(info)).not.toThrow()
  })

  it('损坏 JSON 抛出中文错误', () => {
    expect(() => parseProbeJson('/tmp/a.mp4', '{oops')).toThrow(/无法解析/)
  })

  it('MediaProbe 对空视频字段安全', () => {
    const probe = new MediaProbe('/tmp/a.mp4')
    expect(probe.videoCodec).toBe('')
    expect(probe.width).toBe(0)
    expect(probe.fpsValue).toBe(0)
    expect(probe.bitDepth).toBe(8)
  })
})

describe('分数工具', () => {
  it('30000/1001 最简分数', () => {
    expect(parseFraction('30000/1001')).toEqual({ num: 30000, den: 1001 })
  })

  it('50/2 约分为 25/1', () => {
    expect(parseFraction('50/2')).toEqual({ num: 25, den: 1 })
  })

  it('整数与浮点文本', () => {
    expect(parseFraction('25')).toEqual({ num: 25, den: 1 })
  })

  it('非法值返回 0', () => {
    expect(parseFraction('N/A')).toEqual({ num: 0, den: 1 })
    expect(parseFraction('1/0')).toEqual({ num: 0, den: 1 })
  })

  it('fractionText 输出格式化', () => {
    expect(fractionText({ num: 25, den: 1 })).toBe('25')
    expect(fractionText({ num: 30000, den: 1001 })).toBe('30000/1001')
  })
})

