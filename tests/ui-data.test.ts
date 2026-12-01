import { describe, expect, it } from 'vitest'
import {
  crfHint,
  formatDurationShort,
  normalizeParams,
  paramChips,
  presetChips,
  resolutionTag,
  wouldOverwriteSource
} from '../src/shared/ui-data'

describe('配置条参数摘要', () => {
  it('普通压制最多 5 个芯片：编码 / 色深 / 分辨率 / 帧率 / 音频', () => {
    const chips = paramChips(
      normalizeParams({
        encoder: 'libx265',
        bit_depth: '10bit',
        fps: 'half',
        resolution: '1080p',
        audio: 'aac128'
      })
    )
    expect(chips).toEqual(['H.265', '10bit', '上限 1080p', '帧率减半', 'AAC 128k'])
  })

  it('无损直通用大白话，不出现编码器内部名', () => {
    expect(paramChips(normalizeParams({ encoder: 'copy' }))).toEqual([
      '无损直通',
      '不重新编码',
      '剥离封面与冗余流'
    ])
  })

  it('去掉音频与显卡编码只显示用户看得懂的部分', () => {
    const chips = paramChips(normalizeParams({ encoder: 'gpu_hevc', audio: 'none' }))
    expect(chips).toContain('H.265')
    expect(chips).toContain('无音频')
    expect(chips.join(' ')).not.toMatch(/AMF|NVENC/)
  })

  it('预设卡固定 3 个芯片', () => {
    expect(presetChips(normalizeParams({ encoder: 'libx264' }))).toHaveLength(3)
    expect(presetChips(normalizeParams({ encoder: 'copy' }))[0]).toBe('无损直通')
  })

  it('音频直通在芯片上说人话：保留原声', () => {
    expect(presetChips(normalizeParams({ encoder: 'libx265', audio: 'copy' }))[2]).toBe('保留原声')
    expect(paramChips(normalizeParams({ encoder: 'libx265', audio: 'copy' })).at(-1)).toBe('保留原声')
  })
})

describe('视频质量与素材信息', () => {
  it('质量数字越小越清晰，文案与方向一致', () => {
    expect(crfHint(18)).toContain('画质极高')
    expect(crfHint(28)).toContain('推荐')
    expect(crfHint(36)).toContain('极小')
  })

  it('分辨率标签覆盖常见档位', () => {
    expect(resolutionTag(3840, 2160)).toBe('4K')
    expect(resolutionTag(3840, 2880)).toBe('4K')
    expect(resolutionTag(1920, 1080)).toBe('1080p')
    expect(resolutionTag(1280, 720)).toBe('720p')
    expect(resolutionTag(640, 480)).toBe('640×480')
  })

  it('时长格式：不足一小时 mm:ss，超过一小时 h:mm:ss', () => {
    expect(formatDurationShort(55)).toBe('00:55')
    expect(formatDurationShort(125.4)).toBe('02:05')
    expect(formatDurationShort(3725)).toBe('1:02:05')
  })
})

describe('覆盖原片的判定（只在关闭保护时才可能为真）', () => {
  const src = 'D:\\clips\\DJI_0001.MP4'

  it('默认开启保护时永远不覆盖', () => {
    expect(
      wouldOverwriteSource(
        src,
        { mode: 'source', dir: '', subdir: '', suffix: '' },
        true
      )
    ).toBe(false)
  })

  it('关闭保护 + 同一文件夹 + 空后缀 = 会覆盖原片', () => {
    expect(
      wouldOverwriteSource(src, { mode: 'source', dir: '', subdir: '', suffix: '' }, false)
    ).toBe(true)
    expect(
      wouldOverwriteSource(
        src,
        { mode: 'custom', dir: 'D:\\clips', subdir: '', suffix: '' },
        false
      )
    ).toBe(true)
  })

  it('有子目录、有后缀或目录不同都不会覆盖', () => {
    expect(
      wouldOverwriteSource(src, { mode: 'source', dir: '', subdir: '_output', suffix: '' }, false)
    ).toBe(false)
    expect(
      wouldOverwriteSource(src, { mode: 'source', dir: '', subdir: '', suffix: '_REC' }, false)
    ).toBe(false)
    expect(
      wouldOverwriteSource(
        src,
        { mode: 'custom', dir: 'D:\\other', subdir: '', suffix: '' },
        false
      )
    ).toBe(false)
  })
})
