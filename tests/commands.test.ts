import { describe, expect, it } from 'vitest'
import {
  buildCompressCommand,
  buildRemuxCommand,
  buildSampleCommand,
  hwDecodeArgs,
  videoEncodeArgs,
  colorArgs,
  fpsOutputFraction,
  isNon709,
  metadataArgs
} from '../src/core/ffmpeg-cmd'
import { normalizeParams } from '../src/core/presets'
import { makeProbe } from './helpers'

const TOOLS = { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
const DATE = Date.UTC(2026, 10, 24, 8, 39, 11)

function dailyCommand(overrides = {}) {
  return buildCompressCommand({
    src: 'D:\\in\\a.MP4',
    tempOut: 'D:\\out\\.a.tmp.MP4',
    probe: makeProbe(),
    params: normalizeParams({ encoder: 'libx265', bit_depth: '10bit', crf: 28, ...overrides }),
    dateMs: DATE,
    tools: TOOLS
  })
}

describe('压制命令固定结构', () => {
  it('使用配置的 ffmpeg 路径与 -nostdin/-y', () => {
    const cmd = dailyCommand()
    expect(cmd[0]).toBe('ffmpeg-bin')
    expect(cmd).toContain('-nostdin')
    expect(cmd).toContain('-y')
  })

  it('流映射固定只保留首视频与可选首音频，剥离附图/data 流', () => {
    const cmd = dailyCommand()
    const mapIndexes = cmd.reduce<number[]>((acc, token, index) => {
      if (token === '-map') acc.push(index)
      return acc
    }, [])
    expect(mapIndexes.map((i) => cmd[i + 1])).toEqual(['0:v:0', '0:a:0?'])
    expect(cmd).not.toContain('0:v?')
  })

  it('MP4 输出写入 -write_tmcd 0 与 faststart+use_metadata_tags', () => {
    const cmd = dailyCommand()
    expect(cmd).toContain('-write_tmcd')
    expect(cmd).toContain('0')
    expect(cmd).toContain('-movflags')
    expect(cmd).toContain('+faststart+use_metadata_tags')
  })

  it('进度通过 -progress pipe:1 输出并用 -nostats 抑制 stderr 噪声', () => {
    const cmd = dailyCommand()
    const idx = cmd.indexOf('-progress')
    expect(cmd[idx + 1]).toBe('pipe:1')
    expect(cmd).toContain('-nostats')
  })

  it('输出目标始终是调用方给的临时文件', () => {
    const cmd = dailyCommand()
    expect(cmd[cmd.length - 1]).toBe('D:\\out\\.a.tmp.MP4')
  })
})

describe('x265 10bit 命令', () => {
  it('包含 libx265 / yuv420p10le / profile=main10:aq-mode=3', () => {
    const cmd = dailyCommand()
    expect(cmd).toContain('-c:v')
    expect(cmd[cmd.indexOf('-c:v') + 1]).toBe('libx265')
    expect(cmd[cmd.indexOf('-pix_fmt') + 1]).toBe('yuv420p10le')
    expect(cmd[cmd.indexOf('-x265-params') + 1]).toBe('profile=main10:aq-mode=3')
  })

  it('强制 hvc1 标签', () => {
    const cmd = dailyCommand()
    expect(cmd[cmd.indexOf('-tag:v') + 1]).toBe('hvc1')
  })

  it('写入 UTC 与 Apple +08:00 三层时间', () => {
    const cmd = dailyCommand()
    expect(cmd).toContain('creation_time=2026-11-24T08:39:11.000000Z')
    expect(cmd).toContain('com.apple.quicktime.creationdate=2026-11-24T16:39:11+08:00')
    expect(cmd).toContain('-metadata:s:v:0')
    expect(cmd).toContain('-metadata:s:a:0')
  })

  it('8bit x265 写 profile=main 与 yuv420p', () => {
    const cmd = dailyCommand({ bit_depth: '8bit' })
    expect(cmd[cmd.indexOf('-pix_fmt') + 1]).toBe('yuv420p')
    expect(cmd[cmd.indexOf('-x265-params') + 1]).toBe('profile=main:aq-mode=3')
  })

  it('CRF 与 preset 参数进入命令', () => {
    const cmd = dailyCommand({ crf: 26, speed: 'slow' })
    expect(cmd[cmd.indexOf('-crf') + 1]).toBe('26')
    expect(cmd[cmd.indexOf('-preset') + 1]).toBe('slow')
  })

  it('开启峰值码率时写 maxrate 与两倍 bufsize', () => {
    const cmd = dailyCommand({ maxrate_enabled: true, maxrate_mbps: 5 })
    expect(cmd[cmd.indexOf('-maxrate') + 1]).toBe('5M')
    expect(cmd[cmd.indexOf('-bufsize') + 1]).toBe('10M')
  })

  it('关闭时完全不出现 maxrate 参数', () => {
    const cmd = dailyCommand({ maxrate_enabled: false })
    expect(cmd).not.toContain('-maxrate')
  })
})

describe('x264 微信轻量命令', () => {
  it('x264 强制 8bit yuv420p，AAC 128k，limit 5M', () => {
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.MP4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe: makeProbe(),
      params: normalizeParams({
        encoder: 'libx264',
        bit_depth: '10bit',
        crf: 23,
        maxrate_enabled: true,
        maxrate_mbps: 5,
        audio: 'aac128'
      }),
      dateMs: DATE,
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-c:v') + 1]).toBe('libx264')
    expect(cmd[cmd.indexOf('-pix_fmt') + 1]).toBe('yuv420p')
    expect(cmd[cmd.indexOf('-c:a') + 1]).toBe('aac')
    expect(cmd[cmd.indexOf('-b:a') + 1]).toBe('128k')
    expect(cmd[cmd.indexOf('-maxrate') + 1]).toBe('5M')
    expect(cmd[cmd.indexOf('-bufsize') + 1]).toBe('10M')
  })

  it('音频直通时写 -c:a copy', () => {
    const cmd = dailyCommand({ audio: 'copy' })
    expect(cmd[cmd.indexOf('-c:a') + 1]).toBe('copy')
  })

  it('去掉音频时写 -an，不写 -c:a', () => {
    const cmd = dailyCommand({ audio: 'none' })
    expect(cmd).toContain('-an')
    expect(cmd).not.toContain('-c:a')
  })
})

describe('copy 无损直通命令', () => {
  it('源为 HEVC 时只 -c copy 并补 hvc1', () => {
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.MP4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe: makeProbe(),
      params: normalizeParams({ encoder: 'copy' }),
      dateMs: DATE,
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-c') + 1]).toBe('copy')
    expect(cmd).not.toContain('-c:v')
    expect(cmd[cmd.indexOf('-tag:v') + 1]).toBe('hvc1')
  })

  it('源为 H.264 时不写 hvc1', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.mp4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe,
      params: normalizeParams({ encoder: 'copy' }),
      dateMs: DATE,
      tools: TOOLS
    })
    expect(cmd).not.toContain('hvc1')
  })

  it('copy 模式不应出现编码器参数', () => {
    const cmd = buildCompressCommand({
      src: 'D:\\in\\a.MP4',
      tempOut: 'D:\\out\\a.tmp.mp4',
      probe: makeProbe(),
      params: normalizeParams({ encoder: 'copy' }),
      dateMs: DATE,
      tools: TOOLS
    })
    expect(cmd).not.toContain('-crf')
    expect(cmd).not.toContain('-x265-params')
    expect(cmd).not.toContain('-pix_fmt')
  })
})

describe('色彩参数', () => {
  it('BT.709 源显式写 bt709/tv', () => {
    const args = colorArgs(makeProbe())
    expect(args).toEqual([
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-colorspace', 'bt709',
      '-color_range', 'tv'
    ])
  })

  it('BT.2020/HLG 源保留原色彩参数而非强转 709', () => {
    const probe = makeProbe()
    probe.video = {
      ...probe.video,
      color_primaries: 'bt2020',
      color_transfer: 'arib-std-b67',
      color_space: 'bt2020nc',
      color_range: 'tv'
    }
    expect(isNon709(probe)).toBe(true)
    expect(colorArgs(probe)).toEqual([
      '-color_primaries', 'bt2020',
      '-color_trc', 'arib-std-b67',
      '-colorspace', 'bt2020nc',
      '-color_range', 'tv'
    ])
  })

  it('PQ / SMPTE2084 也被识别为 HDR', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, color_transfer: 'smpte2084' }
    expect(isNon709(probe)).toBe(true)
  })

  it('空色彩标签按 SDR 处理', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, color_primaries: '', color_transfer: '', color_space: '' }
    expect(isNon709(probe)).toBe(false)
  })
})

describe('帧率与缩放', () => {
  it('50fps 精确减半为 25/1', () => {
    const frac = fpsOutputFraction(makeProbe(), 'half')
    expect(frac).toEqual({ num: 25, den: 1 })
  })

  it('60fps 精确减半为 30/1', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, avg_frame_rate: '60/1', r_frame_rate: '60/1' }
    expect(fpsOutputFraction(probe, 'half')).toEqual({ num: 30, den: 1 })
  })

  it('低于 45fps 时减半不生效', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, avg_frame_rate: '30/1', r_frame_rate: '30/1' }
    expect(fpsOutputFraction(probe, 'half')).toBeNull()
  })

  it('固定 25fps 输出参数正确', () => {
    expect(fpsOutputFraction(makeProbe(), '25')).toEqual({ num: 25, den: 1 })
  })

  it('减半会写入 -r 25 且缩放表达式为 min(W,iw):-2', () => {
    const cmd = dailyCommand({ fps: 'half', resolution: '1080p' })
    expect(cmd[cmd.indexOf('-r') + 1]).toBe('25')
    expect(cmd[cmd.indexOf('-vf') + 1]).toBe("scale='min(1920,iw)':-2:flags=lanczos")
  })

  it('720p 缩放上限为 1280，绝不放大', () => {
    const cmd = dailyCommand({ resolution: '720p' })
    expect(cmd[cmd.indexOf('-vf') + 1]).toContain('min(1280,iw)')
  })
})

describe('显卡解码', () => {
  it('各平台参数', () => {
    expect(hwDecodeArgs('win32')).toEqual(['-hwaccel', 'd3d11va'])
    expect(hwDecodeArgs('darwin')).toEqual(['-hwaccel', 'videotoolbox'])
    expect(hwDecodeArgs('linux')).toEqual([])
  })

  it('压制命令开启时 -hwaccel 在 -i 之前，无损直通不加', () => {
    const on = buildCompressCommand({
      src: 'a.mp4', tempOut: 'o.mp4', probe: makeProbe(), dateMs: DATE, tools: TOOLS, hwDecode: true,
      params: normalizeParams({ encoder: 'libx265' })
    })
    if (process.platform === 'win32' || process.platform === 'darwin') {
      expect(on.indexOf('-hwaccel')).toBeGreaterThan(0)
      expect(on.indexOf('-hwaccel')).toBeLessThan(on.indexOf('-i'))
    }
    const copy = buildCompressCommand({
      src: 'a.mp4', tempOut: 'o.mp4', probe: makeProbe(), dateMs: DATE, tools: TOOLS, hwDecode: true,
      params: normalizeParams({ encoder: 'copy' })
    })
    expect(copy).not.toContain('-hwaccel')
    expect(dailyCommand()).not.toContain('-hwaccel')
  })
})

describe('抽样试压命令', () => {
  const params = normalizeParams({ encoder: 'libx265', crf: 30, resolution: '1080p', fps: 'half' })
  const cmd = buildSampleCommand({
    src: 'D:\in\a.MP4',
    out: 'C:\tmp\seg0.hevc',
    startSec: 12.5,
    seconds: 3,
    probe: makeProbe(),
    params,
    tools: TOOLS
  })

  it('视频编码参数与正式压制完全一致', () => {
    const args = videoEncodeArgs(params, makeProbe())
    const joined = cmd.join(' ')
    expect(joined).toContain(args.join(' '))
  })

  it('输入端快速定位、只压视频、输出裸码流', () => {
    expect(cmd[cmd.indexOf('-ss') + 1]).toBe('12.500')
    expect(cmd.indexOf('-ss')).toBeLessThan(cmd.indexOf('-i'))
    expect(cmd[cmd.indexOf('-t') + 1]).toBe('3.000')
    expect(cmd).toContain('-an')
    expect(cmd[cmd.indexOf('-f') + 1]).toBe('hevc')
    expect(cmd[cmd.length - 1]).toBe('C:\tmp\seg0.hevc')
  })

  it('x264 输出 h264 裸流，copy 拒绝试压', () => {
    const x264 = buildSampleCommand({
      src: 'a.mp4', out: 'o.h264', startSec: 0, seconds: 3, probe: makeProbe(),
      params: normalizeParams({ encoder: 'libx264' }), tools: TOOLS
    })
    expect(x264[x264.indexOf('-f') + 1]).toBe('h264')
    expect(() =>
      buildSampleCommand({
        src: 'a.mp4', out: 'o', startSec: 0, seconds: 3, probe: makeProbe(),
        params: normalizeParams({ encoder: 'copy' }), tools: TOOLS
      })
    ).toThrow()
  })
})

describe('元数据与重封装命令', () => {
  it('metadataArgs 同时写容器、视频流、音频流 creation_time', () => {
    const args = metadataArgs(DATE, 1)
    expect(args).toContain('creation_time=2026-11-24T08:39:11.000000Z')
    expect(args).toContain('com.apple.quicktime.creationdate=2026-11-24T16:39:11+08:00')
    expect(args.join(' ')).toContain('-metadata:s:v:0 creation_time=')
    expect(args.join(' ')).toContain('-metadata:s:a:0 creation_time=')
  })

  it('没有音频流时不写 audio metadata', () => {
    expect(metadataArgs(DATE, 0).join(' ')).not.toContain('-metadata:s:a:0')
  })

  it('重封装命令只 -c copy，不重编码，并写 hvc1/faststart', () => {
    const cmd = buildRemuxCommand({
      target: 'D:\\out\\a.mp4',
      tempOut: 'D:\\out\\.a.tmp.mp4',
      probe: makeProbe(),
      dateMs: DATE,
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-c') + 1]).toBe('copy')
    expect(cmd).not.toContain('-c:v')
    expect(cmd[cmd.indexOf('-tag:v') + 1]).toBe('hvc1')
    expect(cmd).toContain('+faststart+use_metadata_tags')
    expect(cmd).not.toContain('-crf')
  })

  it('重封装拒绝非 MP4/MOV/M4V 临时扩展名', () => {
    expect(() =>
      buildRemuxCommand({
        target: 'D:\\out\\a.mkv',
        tempOut: 'D:\\out\\a.tmp.mkv',
        probe: makeProbe(),
        dateMs: DATE,
        tools: TOOLS
      })
    ).toThrow(/MP4/)
  })
})
