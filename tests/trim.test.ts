import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildTrimCommand, formatSecondsArg } from '../src/core/ffmpeg-cmd'
import { parseProbeJson } from '../src/core/probe'
import {
  buildTrimOutputPath,
  durationToleranceSec,
  mainVideoStreamIndex,
  resolveTrimRange,
  TRIM_SUBDIR,
  trimOutDirFor,
  uniqueTrimPath
} from '../src/core/trim'
import { makeProbe } from './helpers'

const TOOLS = { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }
const DATE = Date.UTC(2026, 10, 24, 8, 39, 11)
const KFS = [
  { timeSec: 10.126783 },
  { timeSec: 11.127783 },
  { timeSec: 12.128783 }
]

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-trim-test-'))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function trimCommand(overrides: Partial<Parameters<typeof buildTrimCommand>[0]> = {}) {
  return buildTrimCommand({
    src: 'D:\\in\\a.MP4',
    tempOut: 'D:\\out\\.a_裁剪.tmp.MP4',
    probe: makeProbe(),
    startSec: 10.126783,
    endSec: 15.3,
    tools: TOOLS,
    ...overrides
  })
}

describe('输出命名与去重', () => {
  it('默认输出到原片同级的 _裁剪 子目录，文件名加 _裁剪', () => {
    // 用绝对临时路径，Windows / macOS / Linux CI 都成立（'D:' 在非 Windows 上不是绝对路径）
    const dir = tempDir()
    const src = path.join(dir, 'DJI_0001.MP4')
    const out = buildTrimOutputPath({ src })
    expect(out).toBe(path.join(dir, TRIM_SUBDIR, 'DJI_0001_裁剪.MP4'))
    expect(trimOutDirFor(src)).toBe(path.join(dir, TRIM_SUBDIR))
  })

  it('可以自定义输出目录，扩展名不变', () => {
    const dir = tempDir()
    const out = buildTrimOutputPath({
      src: path.join(dir, 'a.mov'),
      outDir: path.join(dir, 'out')
    })
    expect(out).toBe(path.join(dir, 'out', 'a_裁剪.mov'))
  })

  it('重名依次加 _2、_3，绝不覆盖已有文件', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    const first = buildTrimOutputPath({ src })
    fs.mkdirSync(path.dirname(first), { recursive: true })
    fs.writeFileSync(first, 'first')
    const second = buildTrimOutputPath({ src })
    expect(path.basename(second)).toBe('a_裁剪_2.mp4')
    fs.writeFileSync(second, 'second')
    const third = buildTrimOutputPath({ src })
    expect(path.basename(third)).toBe('a_裁剪_3.mp4')
  })

  it('同一个 reserved 集合内连续取多个路径也不会互相撞名', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    const bag = new Set<string>()
    const first = buildTrimOutputPath({ src, reserved: bag })
    const second = buildTrimOutputPath({ src, reserved: bag })
    expect(path.basename(first)).toBe('a_裁剪.mp4')
    expect(path.basename(second)).toBe('a_裁剪_2.mp4')
  })

  it('候选路径正好等于原片时也继续顺延（兜底绝不覆盖原片）', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a_裁剪.mp4')
    fs.writeFileSync(src, 'x')
    const out = uniqueTrimPath(src, undefined, src)
    expect(out).not.toBe(src)
    expect(path.basename(out)).toBe('a_裁剪_2.mp4')
  })
})

describe('裁剪区间吸附', () => {
  it('prev 吸附到前一个关键帧，时长按「出点 − 吸附后入点」', () => {
    const range = resolveTrimRange({
      startSec: 10.3,
      endSec: 15.3,
      snap: 'prev',
      keyframes: KFS,
      durationSec: 20
    })
    expect(range.startSec).toBeCloseTo(10.126783, 6)
    expect(range.durationSec).toBeCloseTo(5.173217, 6)
    expect(range.snapped).toBe(true)
    expect(range.keyframeSec).toBeCloseTo(10.126783, 6)
  })

  it('入点正好落在关键帧上时不算吸附', () => {
    const range = resolveTrimRange({
      startSec: 10.126783,
      endSec: 15,
      snap: 'prev',
      keyframes: KFS,
      durationSec: 20
    })
    expect(range.startSec).toBeCloseTo(10.126783, 6)
    expect(range.snapped).toBe(false)
  })

  it('next 吸附到后一个关键帧，入点之前的画面被丢掉', () => {
    const range = resolveTrimRange({
      startSec: 10.3,
      endSec: 15.3,
      snap: 'next',
      keyframes: KFS,
      durationSec: 20
    })
    expect(range.startSec).toBeCloseTo(11.127783, 6)
    expect(range.durationSec).toBeCloseTo(4.172217, 6)
  })

  it('入点早于首个关键帧时 prev 从文件头 0 开始（负时间戳也不例外）', () => {
    const range = resolveTrimRange({
      startSec: 0,
      endSec: 5,
      snap: 'prev',
      keyframes: [{ timeSec: -0.884217 }, { timeSec: 0.116783 }],
      durationSec: 20
    })
    expect(range.startSec).toBe(0)
    expect(range.keyframeSec).toBeCloseTo(-0.884217, 6)
    expect(range.durationSec).toBe(5)
  })

  it('出点超过源时长时夹到时长', () => {
    const range = resolveTrimRange({
      startSec: 18,
      endSec: 30,
      snap: 'prev',
      keyframes: KFS,
      durationSec: 20
    })
    expect(range.endSec).toBe(20)
  })

  it('非法区间报中文错', () => {
    const base = { keyframes: KFS, durationSec: 20, snap: 'prev' as const, endSec: 15 }
    expect(() => resolveTrimRange({ ...base, startSec: -1 })).toThrow(/入点不能小于 0/)
    expect(() => resolveTrimRange({ ...base, startSec: 16 })).toThrow(/出点必须大于入点/)
    expect(() => resolveTrimRange({ ...base, startSec: Number.NaN })).toThrow(/必须是数字/)
  })

  it('next 找不到后续关键帧或吸附后越过出点时拒绝裁剪', () => {
    expect(() =>
      resolveTrimRange({
        startSec: 12.5,
        endSec: 13,
        snap: 'next',
        keyframes: KFS,
        durationSec: 20
      })
    ).toThrow(/没有可用的关键帧/)
    expect(() =>
      resolveTrimRange({
        startSec: 10.3,
        endSec: 11,
        snap: 'next',
        keyframes: KFS,
        durationSec: 20
      })
    ).toThrow(/已超过出点/)
  })
})

describe('裁剪命令数组', () => {
  it('-ss 在 -i 之前，值是吸附后的入点，-t 是「出点 − 入点」', () => {
    const cmd = trimCommand()
    const ss = cmd.indexOf('-ss')
    const input = cmd.indexOf('-i')
    expect(ss).toBeGreaterThan(0)
    expect(ss).toBeLessThan(input)
    expect(cmd[ss + 1]).toBe('10.126783')
    expect(cmd[input + 1]).toBe('D:\\in\\a.MP4')
    expect(cmd[cmd.indexOf('-t') + 1]).toBe('5.173217')
    expect(cmd.indexOf('-t')).toBeGreaterThan(input)
  })

  it('流拷贝：-c copy，绝不出现编码参数', () => {
    const cmd = trimCommand()
    expect(cmd[cmd.indexOf('-c') + 1]).toBe('copy')
    for (const forbidden of ['-c:v', '-c:a', '-crf', '-x265-params', '-pix_fmt', '-preset', '-maxrate', '-b:v', '-vf']) {
      expect(cmd, forbidden).not.toContain(forbidden)
    }
    expect(cmd.join(' ')).not.toContain('libx265')
  })

  it('显式 map 0:v:0 + 0:a?，剥离封面附图与 djmd/dbgi 数据流', () => {
    const cmd = trimCommand()
    const maps = cmd.reduce<string[]>((acc, token, index) => {
      if (token === '-map') acc.push(cmd[index + 1])
      return acc
    }, [])
    expect(maps).toEqual(['0:v:0', '0:a?'])
    expect(cmd).not.toContain('0:d?')
    expect(cmd).not.toContain('-dn')
  })

  it('负时间戳归零：-avoid_negative_ts make_zero 与 muxpreload/muxdelay 0', () => {
    const cmd = trimCommand()
    expect(cmd[cmd.indexOf('-avoid_negative_ts') + 1]).toBe('make_zero')
    expect(cmd[cmd.indexOf('-muxpreload') + 1]).toBe('0')
    expect(cmd[cmd.indexOf('-muxdelay') + 1]).toBe('0')
  })

  it('保留元数据：-map_metadata 0 + hvc1 + 现有 copy 预设同款 faststart', () => {
    const cmd = trimCommand()
    expect(cmd[cmd.indexOf('-map_metadata') + 1]).toBe('0')
    expect(cmd[cmd.indexOf('-tag:v') + 1]).toBe('hvc1')
    expect(cmd[cmd.indexOf('-movflags') + 1]).toBe('+faststart+use_metadata_tags')
    expect(cmd[cmd.indexOf('-write_tmcd') + 1]).toBe('0')
  })

  it('进度走 -progress pipe:1 并用 -nostats 压 stderr', () => {
    const cmd = trimCommand()
    expect(cmd[cmd.indexOf('-progress') + 1]).toBe('pipe:1')
    expect(cmd).toContain('-nostats')
    expect(cmd[cmd.length - 1]).toBe('D:\\out\\.a_裁剪.tmp.MP4')
  })

  it('显式传 dateMs 时补写三层日期（可选的日期恢复用）', () => {
    const cmd = trimCommand({ dateMs: DATE })
    expect(cmd).toContain('creation_time=2026-11-24T08:39:11.000000Z')
    expect(cmd).toContain('com.apple.quicktime.creationdate=2026-11-24T16:39:11+08:00')
    expect(cmd).toContain('-metadata:s:v:0')
    expect(trimCommand()).not.toContain('creation_time=2026-11-24T08:39:11.000000Z')
  })

  it('preserveMetadata=false 时写 -map_metadata -1 且不写日期', () => {
    const cmd = trimCommand({ preserveMetadata: false, dateMs: DATE })
    expect(cmd[cmd.indexOf('-map_metadata') + 1]).toBe('-1')
    expect(cmd.join(' ')).not.toContain('creation_time=')
  })

  it('H.264 源不写 hvc1；非 MP4 容器不写 faststart/movflags', () => {
    const probe = makeProbe()
    probe.video = { ...probe.video, codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p' }
    expect(trimCommand({ probe })).not.toContain('hvc1')
    const mkv = trimCommand({ tempOut: 'D:\\out\\a.tmp.mkv' })
    expect(mkv).not.toContain('-movflags')
    expect(mkv).not.toContain('-write_tmcd')
    expect(mkv).not.toContain('hvc1')
  })

  it('入点/出点非法时拒绝构造命令', () => {
    expect(() => trimCommand({ startSec: 16, endSec: 15 })).toThrow(/出点必须大于/)
    expect(() => trimCommand({ startSec: Number.NaN, endSec: 15 })).toThrow(/必须是数字/)
  })

  it('秒数文本最多 6 位小数且去掉尾零', () => {
    expect(formatSecondsArg(10.3)).toBe('10.3')
    expect(formatSecondsArg(10.126783)).toBe('10.126783')
    expect(formatSecondsArg(5)).toBe('5')
    expect(formatSecondsArg(0)).toBe('0')
    expect(formatSecondsArg(5.173217000000001)).toBe('5.173217')
  })
})

describe('辅助判断', () => {
  it('时长容差覆盖 B 帧重排延迟，且不超过 0.6 秒', () => {
    expect(durationToleranceSec(0)).toBeCloseTo(0.25, 6)
    // 59.94fps：0.15 + 8 帧 ≈ 0.283s，能容下 make_zero 带来的重排偏移
    expect(durationToleranceSec(60)).toBeCloseTo(0.283, 2)
    expect(durationToleranceSec(25)).toBeCloseTo(0.47, 2)
    expect(durationToleranceSec(1)).toBe(0.6)
  })

  it('主视频轨不是第一个视频流时才返回显式索引', () => {
    expect(mainVideoStreamIndex(makeProbe())).toBeUndefined()
    const probe = parseProbeJson(
      'C:\\in\\cover-first.mp4',
      JSON.stringify({
        streams: [
          { index: 0, codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
          { index: 1, codec_type: 'audio', codec_name: 'aac' },
          { index: 2, codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080 }
        ],
        format: { format_name: 'mov,mp4', duration: '10', size: '1000', bit_rate: '8000' }
      })
    )
    expect(mainVideoStreamIndex(probe)).toBe(2)
  })
})
