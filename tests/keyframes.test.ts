import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/core/runner', () => ({ runCapture: vi.fn() }))

import { runCapture } from '../src/core/runner'
import {
  KeyframeIndex,
  listKeyframes,
  nearestKeyframe,
  parseKeyframeJson,
  snapNextKeyframe,
  snapPrevKeyframe,
  snapToKeyframe,
  type Keyframe
} from '../src/core/keyframes'

const TOOLS = { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
const mockedCapture = vi.mocked(runCapture)

function packetJson(packets: Array<{ pts_time?: string; flags?: string }>): string {
  return JSON.stringify({ packets })
}

describe('关键帧解析（ffprobe packet=pts_time,flags）', () => {
  it('只保留 flags 以 K 开头的包，并按时间升序', () => {
    const list = parseKeyframeJson(
      packetJson([
        { pts_time: '2.100000', flags: 'K__' },
        { pts_time: '0.100000', flags: '___' },
        { pts_time: '0.200000', flags: 'K__' },
        { pts_time: '0.300000', flags: '___' },
        { pts_time: '1.900000', flags: 'K__' }
      ])
    )
    expect(list.map((k) => k.timeSec)).toEqual([0.2, 1.9, 2.1])
  })

  it('flags 只有 "K" 或 "K_" 也算关键帧', () => {
    const list = parseKeyframeJson(
      packetJson([
        { pts_time: '1.000000', flags: 'K' },
        { pts_time: '2.000000', flags: 'K_' }
      ])
    )
    expect(list.map((k) => k.timeSec)).toEqual([1, 2])
  })

  it('跳过 N/A / 缺失 pts_time 的包，重复时间只留一个', () => {
    const list = parseKeyframeJson(
      packetJson([
        { pts_time: 'N/A', flags: 'K__' },
        { flags: 'K__' },
        { pts_time: '1.000000', flags: 'K__' },
        { pts_time: '1.000000', flags: 'K__' }
      ])
    )
    expect(list).toEqual([{ timeSec: 1 }])
  })

  it('负时间戳（部分相机从 -0.88s 起录）原样保留', () => {
    const list = parseKeyframeJson(packetJson([{ pts_time: '-0.884217', flags: 'K__' }]))
    expect(list[0].timeSec).toBeCloseTo(-0.884217, 6)
  })

  it('没有 packets / 空输出返回空表，坏 JSON 报中文错', () => {
    expect(parseKeyframeJson('{}')).toEqual([])
    expect(parseKeyframeJson('')).toEqual([])
    expect(() => parseKeyframeJson('not json')).toThrow(/无法解析/)
  })
})

describe('入点吸附', () => {
  const kfs: Keyframe[] = [
    { timeSec: 0.116783 },
    { timeSec: 1.117783 },
    { timeSec: 2.118783 }
  ]

  it('prev 取不晚于入点的最近关键帧', () => {
    expect(snapPrevKeyframe(kfs, 1.5)?.timeSec).toBeCloseTo(1.117783, 6)
    expect(snapPrevKeyframe(kfs, 1.117783)?.timeSec).toBeCloseTo(1.117783, 6)
  })

  it('next 取不早于入点的最近关键帧', () => {
    expect(snapNextKeyframe(kfs, 1.5)?.timeSec).toBeCloseTo(2.118783, 6)
    expect(snapNextKeyframe(kfs, 1.117783)?.timeSec).toBeCloseTo(1.117783, 6)
  })

  it('第一个关键帧之前没有 prev / 最后一个之后没有 next', () => {
    expect(snapPrevKeyframe(kfs, 0)).toBeNull()
    expect(snapNextKeyframe(kfs, 9)).toBeNull()
    // 入点早于首个关键帧时 next 就取首个
    expect(snapNextKeyframe(kfs, 0)?.timeSec).toBeCloseTo(0.116783, 6)
  })

  it('snapToKeyframe 按方向分派，非法秒数返回 null', () => {
    expect(snapToKeyframe(kfs, 1.5, 'prev')?.timeSec).toBeCloseTo(1.117783, 6)
    expect(snapToKeyframe(kfs, 1.5, 'next')?.timeSec).toBeCloseTo(2.118783, 6)
    expect(snapToKeyframe(kfs, Number.NaN, 'prev')).toBeNull()
    expect(snapToKeyframe([], 1, 'prev')).toBeNull()
  })
})

describe('nearestKeyframe 与 KeyframeIndex', () => {
  const kfs: Keyframe[] = [{ timeSec: 0 }, { timeSec: 1 }, { timeSec: 2 }]

  it('取前后最近的一个', () => {
    expect(nearestKeyframe(kfs, 1.4)?.timeSec).toBe(1)
    expect(nearestKeyframe(kfs, 1.6)?.timeSec).toBe(2)
  })

  it('同距离取靠前的关键帧，避免丢入点内容', () => {
    expect(nearestKeyframe(kfs, 0.5)?.timeSec).toBe(0)
    expect(nearestKeyframe(kfs, 1.5)?.timeSec).toBe(1)
  })

  it('KeyframeIndex 提供 snapToKeyframe(seconds, dir) / nearestKeyframe(seconds)', () => {
    const index = new KeyframeIndex([{ timeSec: 2 }, { timeSec: 0.5 }, { timeSec: 1.25 }])
    expect(index.count).toBe(3)
    expect(index.times).toEqual([0.5, 1.25, 2])
    expect(index.snapToKeyframe(1.3, 'prev')?.timeSec).toBe(1.25)
    expect(index.snapToKeyframe(1.3, 'next')?.timeSec).toBe(2)
    expect(index.nearestKeyframe(1.2)?.timeSec).toBe(1.25)
  })
})

describe('listKeyframes 调用 ffprobe 的方式', () => {
  beforeEach(() => {
    mockedCapture.mockReset()
  })

  it('只探测视频主轨的 packet 时间戳与 flags，输出 JSON', async () => {
    mockedCapture.mockResolvedValue({
      code: 0,
      stdout: packetJson([{ pts_time: '0.5', flags: 'K__' }]),
      stderr: ''
    })
    const list = await listKeyframes('D:\\in\\a.mp4', TOOLS)
    expect(list).toEqual([{ timeSec: 0.5 }])
    const cmd = mockedCapture.mock.calls[0][0]
    expect(cmd[0]).toBe('ffprobe-bin')
    expect(cmd).toContain('-select_streams')
    expect(cmd[cmd.indexOf('-select_streams') + 1]).toBe('v:0')
    expect(cmd).toContain('-show_entries')
    expect(cmd[cmd.indexOf('-show_entries') + 1]).toBe('packet=pts_time,flags')
    expect(cmd[cmd.indexOf('-of') + 1]).toBe('json')
    expect(cmd[cmd.length - 1]).toBe('D:\\in\\a.mp4')
  })

  it('封面排在主轨之前时按流索引探测，不读封面', async () => {
    mockedCapture.mockResolvedValue({ code: 0, stdout: '{}', stderr: '' })
    await listKeyframes('a.mp4', TOOLS, { streamIndex: 2 })
    const cmd = mockedCapture.mock.calls[0][0]
    expect(cmd[cmd.indexOf('-select_streams') + 1]).toBe('0:2')
  })

  it('ffprobe 失败时抛中文错误', async () => {
    mockedCapture.mockResolvedValue({ code: 1, stdout: '', stderr: 'Invalid data found' })
    await expect(listKeyframes('a.mp4', TOOLS)).rejects.toThrow(/关键帧探测失败/)
  })
})
