import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 1.2.8 新功能的纯逻辑单测：
 * - 自定义文件名清理 / 四种输出命名（裁剪、封面、导出帧）+ 防重名；
 * - 导出帧 / 抽封面 / 内嵌封面的 ffmpeg 命令数组（重点：HDR/10bit 像素格式、hvc1 流标签、
 *   attached_pic 的 map 与 disposition）；
 * - `validateTrimOutput` 在 `expectAttachedPic` 开 / 关两种口径下的放行与拒绝。
 *
 * 这里把 `probeMedia` 与 `runCapture` 换成假实现，只验证判断逻辑；
 * 真 ffmpeg 的抽帧 / 封装在 `tests/trim-frame-e2e.test.ts`。
 */
vi.mock('../src/core/probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/probe')>()
  return { ...actual, probeMedia: vi.fn() }
})

vi.mock('../src/core/runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/runner')>()
  return {
    ...actual,
    runCapture: vi.fn(async () => ({
      code: 0,
      stdout: JSON.stringify({ packets: [{ pts_time: '0.000000' }], format: { start_time: '0.000000' } }),
      stderr: ''
    }))
  }
})

import {
  buildCoverExtractArgs,
  buildEmbedCoverArgs,
  buildExportFrameArgs,
  clampFrameTimeSec
} from '../src/core/ffmpeg-cmd'
import { parseProbeJson, probeMedia } from '../src/core/probe'
import {
  buildCoverOutputPath,
  buildFrameOutputPath,
  buildTrimOutputPath,
  COVER_SUFFIX,
  formatFrameTimeTag,
  sanitizeCustomBaseName,
  TRIM_SUBDIR,
  validateTrimOutput
} from '../src/core/trim'
import { makeProbe } from './helpers'

const TOOLS = { ffmpeg: 'ffmpeg-bin', ffprobe: 'ffprobe-bin' }

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-trim-frame-'))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('自定义文件名清理 sanitizeCustomBaseName', () => {
  it('空 / 纯空白返回空串（调用方回退默认名）', () => {
    expect(sanitizeCustomBaseName(undefined, '.mp4')).toBe('')
    expect(sanitizeCustomBaseName('', '.mp4')).toBe('')
    expect(sanitizeCustomBaseName('   ', '.mp4')).toBe('')
  })

  it('末尾已带同名扩展名时剥掉，避免 test.mp4.mp4', () => {
    expect(sanitizeCustomBaseName('test.mp4', '.mp4')).toBe('test')
    expect(sanitizeCustomBaseName('TEST.MP4', '.mp4')).toBe('TEST')
    expect(sanitizeCustomBaseName(' clip.mov ', '.mov')).toBe('clip')
  })

  it('不匹配的扩展名保留（不同容器不瞎剥）', () => {
    expect(sanitizeCustomBaseName('clip.mov', '.mp4')).toBe('clip.mov')
    expect(sanitizeCustomBaseName('clip_2026', '.mp4')).toBe('clip_2026')
  })

  it('非法字符换成下划线，末尾的点与空格去掉', () => {
    expect(sanitizeCustomBaseName('a/b\\c:d*e?f"g<h>i|j', '.mp4')).toBe('a_b_c_d_e_f_g_h_i_j')
    expect(sanitizeCustomBaseName('name. ', '.mp4')).toBe('name')
    expect(sanitizeCustomBaseName('tab\tname', '.mp4')).toBe('tab_name')
  })

  it('清理后为空返回空串', () => {
    expect(sanitizeCustomBaseName('.mp4', '.mp4')).toBe('')
    expect(sanitizeCustomBaseName('...  ', '.mp4')).toBe('')
  })
})

describe('四种输出命名', () => {
  it('裁剪：自定义名用 <customBaseName><ext>', () => {
    const dir = tempDir()
    const src = path.join(dir, 'DJI_0001.MP4')
    const out = buildTrimOutputPath({ src, customBaseName: '20261128_晨跑' })
    expect(out).toBe(path.join(dir, TRIM_SUBDIR, '20261128_晨跑.MP4'))
  })

  it('裁剪：自定义名带后缀时自动剥离，不出现双后缀', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    expect(path.basename(buildTrimOutputPath({ src, customBaseName: 'test.mp4' }))).toBe('test.mp4')
    expect(
      path.basename(buildTrimOutputPath({ src, customBaseName: '测试.mp4' }))
    ).toBe('测试.mp4')
  })

  it('裁剪：留空 / 只有非法字符时回退 <原名>_裁剪', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    expect(path.basename(buildTrimOutputPath({ src }))).toBe('a_裁剪.mp4')
    expect(path.basename(buildTrimOutputPath({ src, customBaseName: '  ' }))).toBe('a_裁剪.mp4')
    expect(path.basename(buildTrimOutputPath({ src, customBaseName: '.mp4' }))).toBe('a_裁剪.mp4')
  })

  it('裁剪：自定义名重名依次 _2、_3，绝不覆盖已有文件', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    const first = buildTrimOutputPath({ src, customBaseName: 'clip' })
    fs.mkdirSync(path.dirname(first), { recursive: true })
    fs.writeFileSync(first, 'first')
    expect(path.basename(first)).toBe('clip.mp4')
    expect(path.basename(buildTrimOutputPath({ src, customBaseName: 'clip' }))).toBe('clip_2.mp4')
  })

  it('裁剪：自定义名正好是原片名时也顺延，绝不覆盖原片', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    // 输出目录就是原片目录 + 自定义名 = 原片名：必须顺延成 a_2.mp4
    const out = buildTrimOutputPath({ src, outDir: dir, customBaseName: 'a' })
    expect(path.basename(out)).toBe('a_2.mp4')
    expect(out).not.toBe(src)
    // 默认输出到 _裁剪 子目录时，同名也不会碰原片
    const sub = buildTrimOutputPath({ src, customBaseName: 'a' })
    expect(path.dirname(sub)).toBe(path.join(dir, TRIM_SUBDIR))
    expect(sub).not.toBe(src)
  })

  it('仅设封面：默认 <原名>_封面，自定义名优先', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mov')
    expect(COVER_SUFFIX).toBe('_封面')
    expect(path.basename(buildCoverOutputPath({ src }))).toBe('a_封面.mov')
    expect(path.basename(buildCoverOutputPath({ src, customBaseName: '封面帧' }))).toBe(
      '封面帧.mov'
    )
    expect(path.basename(buildCoverOutputPath({ src, customBaseName: 'b.mov' }))).toBe('b.mov')
    expect(path.basename(buildCoverOutputPath({ src, customBaseName: 'c' }))).toBe('c.mov')
  })

  it('导出帧：<原名|自定义名>_<时间标签>.<jpg|png>，同秒重名递增', () => {
    const dir = tempDir()
    const src = path.join(dir, 'DJI_0001.mp4')
    fs.writeFileSync(src, 'x')
    const first = buildFrameOutputPath({ src, timeSec: 41.4, format: 'jpg' })
    expect(path.basename(first)).toBe('DJI_0001_00m41s.jpg')
    fs.mkdirSync(path.dirname(first), { recursive: true })
    fs.writeFileSync(first, 'x')
    expect(path.basename(buildFrameOutputPath({ src, timeSec: 41.9, format: 'jpg' }))).toBe(
      'DJI_0001_00m41s_2.jpg'
    )
    expect(
      path.basename(buildFrameOutputPath({ src, timeSec: 41.4, format: 'png', customBaseName: '封面' }))
    ).toBe('封面_00m41s.png')
  })

  it('时间标签：mm ss 两位，超 1 小时带小时', () => {
    expect(formatFrameTimeTag(0)).toBe('00m00s')
    expect(formatFrameTimeTag(41.4)).toBe('00m41s')
    expect(formatFrameTimeTag(59.99)).toBe('00m59s')
    expect(formatFrameTimeTag(61)).toBe('01m01s')
    expect(formatFrameTimeTag(3725)).toBe('1h02m05s')
    expect(formatFrameTimeTag(-3)).toBe('00m00s')
    expect(formatFrameTimeTag(Number.NaN)).toBe('00m00s')
  })
})

describe('导出当前帧的命令数组', () => {
  it('JPG：yuvj420p + -q:v 2，-ss 在 -i 之前，-frames:v 1 -update 1', () => {
    const cmd = buildExportFrameArgs({
      inputPath: 'D:\\in\\a.MP4',
      outPath: 'D:\\out\\.clippress-frame-abc.tmp.jpg',
      timeSec: 41.4,
      format: 'jpg',
      tools: TOOLS
    })
    expect(cmd[0]).toBe('ffmpeg-bin')
    expect(cmd.indexOf('-ss')).toBeGreaterThan(0)
    expect(cmd.indexOf('-ss')).toBeLessThan(cmd.indexOf('-i'))
    expect(cmd[cmd.indexOf('-ss') + 1]).toBe('41.4')
    expect(cmd[cmd.indexOf('-frames:v') + 1]).toBe('1')
    expect(cmd[cmd.indexOf('-update') + 1]).toBe('1')
    expect(cmd[cmd.indexOf('-vf') + 1]).toBe('format=yuvj420p')
    expect(cmd[cmd.indexOf('-q:v') + 1]).toBe('2')
    expect(cmd).not.toContain('-compression_level')
    // 临时文件必须保留 .jpg 后缀，否则 ffmpeg 认不出输出格式
    expect(cmd[cmd.length - 1].endsWith('.tmp.jpg')).toBe(true)
  })

  it('PNG：rgb24 + -compression_level 3，不写 jpg 的 -q:v', () => {
    const cmd = buildExportFrameArgs({
      inputPath: 'D:\\in\\a.MP4',
      outPath: 'D:\\out\\.clippress-frame-abc.tmp.png',
      timeSec: 41.4,
      format: 'png',
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-vf') + 1]).toBe('format=rgb24')
    expect(cmd[cmd.indexOf('-compression_level') + 1]).toBe('3')
    expect(cmd).not.toContain('-q:v')
    expect(cmd[cmd.length - 1].endsWith('.tmp.png')).toBe(true)
  })

  it('时间点非法时拒绝构造命令', () => {
    expect(() =>
      buildExportFrameArgs({
        inputPath: 'a.mp4',
        outPath: 'a.jpg',
        timeSec: Number.NaN,
        format: 'jpg'
      })
    ).toThrow(/时间点必须是数字/)
  })

  it('时间点钳位：负数归零，片尾留 0.05 秒余量，片长未知只保证非负', () => {
    expect(clampFrameTimeSec(-2, 10)).toBe(0)
    expect(clampFrameTimeSec(5.5, 10)).toBe(5.5)
    expect(clampFrameTimeSec(10, 10)).toBe(9.95)
    expect(clampFrameTimeSec(30, 0)).toBe(30)
    expect(clampFrameTimeSec(Number.NaN, 10)).toBe(0)
  })
})

describe('封面命令数组', () => {
  it('抽封面：scale min(1920,iw):-2 + yuvj420p + q 2，单帧落盘', () => {
    const cmd = buildCoverExtractArgs({
      inputPath: 'D:\\in\\a.MP4',
      outPath: 'D:\\out\\.clippress-cover-x.tmp.jpg',
      timeSec: 12.5,
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-ss') + 1]).toBe('12.5')
    expect(cmd.indexOf('-ss')).toBeLessThan(cmd.indexOf('-i'))
    expect(cmd[cmd.indexOf('-frames:v') + 1]).toBe('1')
    expect(cmd[cmd.indexOf('-update') + 1]).toBe('1')
    expect(cmd[cmd.indexOf('-vf') + 1]).toBe("scale='min(1920,iw)':-2,format=yuvj420p")
    expect(cmd[cmd.indexOf('-q:v') + 1]).toBe('2')
  })

  it('HEVC 主轨：必须 -tag:v:0 hvc1，严禁裸 -tag:v hvc1', () => {
    const cmd = buildEmbedCoverArgs({
      videoPath: 'D:\\in\\a.mp4',
      coverJpgPath: 'D:\\in\\c.jpg',
      outPath: 'D:\\out\\a_封面.mp4',
      isHevc: true,
      tools: TOOLS
    })
    expect(cmd[cmd.indexOf('-tag:v:0') + 1]).toBe('hvc1')
    expect(cmd).not.toContain('-tag:v')
    expect(cmd.join(' ')).not.toContain('-tag:v hvc1')
  })

  it('H.264 主轨不写 hvc1 标签', () => {
    const cmd = buildEmbedCoverArgs({
      videoPath: 'D:\\in\\a.mp4',
      coverJpgPath: 'D:\\in\\c.jpg',
      outPath: 'D:\\out\\a_封面.mp4',
      isHevc: false,
      tools: TOOLS
    })
    expect(cmd.join(' ')).not.toContain('hvc1')
  })

  it('流映射与 disposition：主画面 + 音轨 + 新封面，封面直接 copy（不二次压缩）', () => {
    const cmd = buildEmbedCoverArgs({
      videoPath: 'D:\\in\\a.mp4',
      coverJpgPath: 'D:\\in\\c.jpg',
      outPath: 'D:\\out\\a_封面.mp4',
      tools: TOOLS
    })
    const maps = cmd.reduce<string[]>((acc, token, index) => {
      if (token === '-map') acc.push(cmd[index + 1])
      return acc
    }, [])
    expect(maps).toEqual(['0:v:0', '0:a?', '1:v:0'])
    expect(cmd[cmd.indexOf('-c') + 1]).toBe('copy')
    // 1.2.9：抽出来的 JPG 已经是 yuvj420p 高质量图，直接 -c:v:1 copy 零二次压缩；
    // 1.2.8 的 mjpeg 重编码会把 1.2MB 压成 350KB，正是要修的画质损失。
    expect(cmd[cmd.indexOf('-c:v:1') + 1]).toBe('copy')
    expect(cmd).not.toContain('mjpeg')
    expect(cmd).not.toContain('-q:v:1')
    expect(cmd[cmd.indexOf('-disposition:v:1') + 1]).toBe('attached_pic')
    expect(cmd[cmd.indexOf('-map_metadata') + 1]).toBe('0')
    expect(cmd[cmd.indexOf('-write_tmcd') + 1]).toBe('0')
    // 封面这一趟绝不能带 use_metadata_tags：ffmpeg 写 mdta 标签时会把 attached_pic 流丢掉
    expect(cmd[cmd.indexOf('-movflags') + 1]).toBe('+faststart')
    expect(cmd).not.toContain('use_metadata_tags')
  })

  it('非 MP4 / MOV / M4V 容器直接给中文错误', () => {
    expect(() =>
      buildEmbedCoverArgs({
        videoPath: 'D:\\in\\a.mkv',
        coverJpgPath: 'D:\\in\\c.jpg',
        outPath: 'D:\\out\\a_封面.mkv',
        tools: TOOLS
      })
    ).toThrow(/仅支持 MP4 \/ MOV \/ M4V/)
  })
})

/* ------------------------------------------------------------------ */
/* validateTrimOutput：expectAttachedPic 开 / 关                         */
/* ------------------------------------------------------------------ */

const DATE_TAGS = {
  creation_time: '2026-11-24T08:39:11.000000Z',
  'com.apple.quicktime.creationdate': '2026-11-24T16:39:11+08:00'
}

function outputProbe(options: { cover?: boolean; covers?: number; dataStream?: boolean } = {}) {
  const streams: Array<Record<string, unknown>> = [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'hevc',
      codec_tag_string: 'hvc1',
      pix_fmt: 'yuv420p10le',
      width: 1920,
      height: 1080,
      avg_frame_rate: '50/1',
      r_frame_rate: '50/1',
      disposition: {}
    },
    { index: 1, codec_type: 'audio', codec_name: 'aac', disposition: {} }
  ]
  const covers = options.covers ?? (options.cover ? 1 : 0)
  for (let i = 0; i < covers; i++) {
    streams.push({
      index: 2 + i,
      codec_type: 'video',
      codec_name: 'mjpeg',
      width: 1280,
      height: 720,
      disposition: { attached_pic: 1 }
    })
  }
  if (options.dataStream) {
    streams.push({ index: 9, codec_type: 'data', codec_name: 'none', disposition: {} })
  }
  return parseProbeJson(
    'C:\\out\\clip.mp4',
    JSON.stringify({
      streams,
      format: {
        format_name: 'mov,mp4',
        duration: '10',
        size: '1000',
        bit_rate: '8000000',
        tags: DATE_TAGS
      }
    })
  )
}

const mockedProbe = vi.mocked(probeMedia)

function setUpOutput(out: ReturnType<typeof outputProbe>): void {
  mockedProbe.mockReset()
  mockedProbe.mockImplementation(async (filePath: string) =>
    path.basename(filePath).includes('source') ? makeProbe() : out
  )
}

describe('validateTrimOutput 的封面口径', () => {
  const sourceProbe = makeProbe()

  beforeEach(() => {
    mockedProbe.mockReset()
  })

  it('不启用封面时（默认）带 attached_pic 的成品被拒绝', async () => {
    setUpOutput(outputProbe({ cover: true }))
    const check = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      tools: TOOLS
    })
    expect(check.ok).toBe(false)
    expect(check.reason).toMatch(/视频流|封面/)
  })

  it('expectAttachedPic=true 时放行「主视频流 1 条 + attached_pic 1 条」', async () => {
    setUpOutput(outputProbe({ cover: true }))
    const check = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      expectAttachedPic: true,
      tools: TOOLS
    })
    expect(check.ok, check.reason).toBe(true)
    expect(check.probe?.attachedPicCount).toBe(1)
    expect(check.probe?.videoCodec).toBe('hevc')
  })

  it('expectAttachedPic=true 但仍要求封面恰好 1 条', async () => {
    setUpOutput(outputProbe({ covers: 0 }))
    const none = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      expectAttachedPic: true,
      tools: TOOLS
    })
    expect(none.ok).toBe(false)
    expect(none.reason).toMatch(/封面附图数量异常：0/)
    expect(none.reason).not.toMatch(/主视频流数量异常：1/)

    setUpOutput(outputProbe({ covers: 2 }))
    const twice = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      expectAttachedPic: true,
      tools: TOOLS
    })
    expect(twice.ok).toBe(false)
    expect(twice.reason).toMatch(/封面附图数量异常：2/)
  })

  it('expectAttachedPic=true 仍拒绝多出来的主视频流与 data 流', async () => {
    const twoMain = outputProbe({ cover: true })
    twoMain.streams.push({
      index: 7,
      codec_type: 'video',
      codec_name: 'hevc',
      codec_tag_string: 'hvc1',
      pix_fmt: 'yuv420p10le',
      width: 1920,
      height: 1080,
      disposition: {}
    })
    setUpOutput(twoMain)
    const dup = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      expectAttachedPic: true,
      tools: TOOLS
    })
    expect(dup.ok).toBe(false)
    expect(dup.reason).toMatch(/主视频流数量异常：2/)

    setUpOutput(outputProbe({ cover: true, dataStream: true }))
    const data = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      expectAttachedPic: true,
      tools: TOOLS
    })
    expect(data.ok).toBe(false)
    expect(data.reason).toMatch(/data 流/)
  })

  it('未启用封面时保持原校验：单视频流 + 无封面 + 无 data 流才放行', async () => {
    setUpOutput(outputProbe())
    const clean = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      tools: TOOLS
    })
    expect(clean.ok, clean.reason).toBe(true)

    setUpOutput(outputProbe({ dataStream: true }))
    const dirty = await validateTrimOutput({
      outPath: 'C:\\out\\clip.mp4',
      sourceProbe,
      expectedDurationSec: 10,
      tools: TOOLS
    })
    expect(dirty.ok).toBe(false)
  })
})
