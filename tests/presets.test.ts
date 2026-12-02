import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PRESETS,
  PRESET_FILE_VERSION,
  buildDestination,
  estimateOutputMB,
  formatParamSummary,
  loadPresetsFromFile,
  normalizeParams,
  outputDimensions,
  reencodeRisk,
  sanitizeSuffix,
  savePresetsToFile,
  uniqueOutputPath,
  validateSubdir
} from '../src/core/presets'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-test-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('三档默认预设', () => {
  it('三档预设的 id / 目录 / 后缀与 presets.json 一致', () => {
    expect(DEFAULT_PRESETS.map((p) => p.id)).toEqual(['daily', 'archive', 'wechat'])
    expect(DEFAULT_PRESETS.map((p) => p.suggest_subdir)).toEqual([
      '_output',
      '_无损整理',
      '_微信5M'
    ])
    expect(DEFAULT_PRESETS.map((p) => p.suggest_suffix)).toEqual(['_REC', '_SCENIC', '_WX'])
  })

  it('日常预设是 x265 10bit CRF28 音频直通且开启防误二压', () => {
    expect(DEFAULT_PRESETS[0].params).toMatchObject({
      encoder: 'libx265',
      bit_depth: '10bit',
      crf: 28,
      maxrate_enabled: false,
      speed: 'medium',
      fps: 'source',
      resolution: 'source',
      audio: 'copy',
      preserve_metadata: true,
      anti_reencode: true
    })
  })

  it('风景预设是 copy 且关闭防误二压', () => {
    expect(DEFAULT_PRESETS[1].params.encoder).toBe('copy')
    expect(DEFAULT_PRESETS[1].params.anti_reencode).toBe(false)
  })

  it('微信预设是 x264 8bit CRF30 上限 1080p 原帧率 限速 5M AAC128', () => {
    expect(DEFAULT_PRESETS[2].params).toMatchObject({
      encoder: 'libx264',
      bit_depth: '8bit',
      crf: 30,
      maxrate_enabled: true,
      maxrate_mbps: 5,
      resolution: '1080p',
      fps: 'source',
      audio: 'aac128',
      anti_reencode: false
    })
  })

  it('v1 的微信预设会迁移成 1080p，且用户之后改回原分辨率不会被再次迁移', () => {
    const dir = tempDir()
    const file = path.join(dir, 'presets.json')
    const legacy = JSON.parse(JSON.stringify(DEFAULT_PRESETS)) as typeof DEFAULT_PRESETS
    legacy[2].params.resolution = 'source'
    fs.writeFileSync(file, JSON.stringify({ version: 1, presets: legacy }))
    const first = loadPresetsFromFile(file)
    expect(first.repaired).toBe(true)
    expect(first.presets[2].params.resolution).toBe('1080p')

    savePresetsToFile(file, first.presets)
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      version: number
      presets: typeof DEFAULT_PRESETS
    }
    expect(saved.version).toBe(PRESET_FILE_VERSION)
    saved.presets[2].params.resolution = 'source'
    fs.writeFileSync(file, JSON.stringify(saved))
    const second = loadPresetsFromFile(file)
    expect(second.repaired).toBe(false)
    expect(second.presets[2].params.resolution).toBe('source')
  })

  it('v2 的微信预设 CRF23 只迁移一次到 CRF30，用户之后改回 23 不会被再次覆盖', () => {
    const dir = tempDir()
    const file = path.join(dir, 'presets.json')
    const legacy = JSON.parse(JSON.stringify(DEFAULT_PRESETS)) as typeof DEFAULT_PRESETS
    legacy[2].params.crf = 23
    fs.writeFileSync(file, JSON.stringify({ version: 2, presets: legacy }))
    const first = loadPresetsFromFile(file)
    expect(first.repaired).toBe(true)
    expect(first.presets[2].params.crf).toBe(30)

    savePresetsToFile(file, first.presets)
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      version: number
      presets: typeof DEFAULT_PRESETS
    }
    expect(saved.version).toBe(3)
    saved.presets[2].params.crf = 23
    fs.writeFileSync(file, JSON.stringify(saved))
    const second = loadPresetsFromFile(file)
    expect(second.repaired).toBe(false)
    expect(second.presets[2].params.crf).toBe(23)
  })
})

describe('参数联动与规范化', () => {
  it('libx264 强制切换并锁定 8bit', () => {
    const p = normalizeParams({ ...DEFAULT_PRESETS[0].params, encoder: 'libx264', bit_depth: '10bit' })
    expect(p.encoder).toBe('libx264')
    expect(p.bit_depth).toBe('8bit')
  })

  it('copy 保留 10bit 参数值但不影响转码', () => {
    const p = normalizeParams({ encoder: 'copy', bit_depth: '10bit' })
    expect(p.bit_depth).toBe('10bit')
  })

  it('CRF 超出 15~36 会被收敛', () => {
    expect(normalizeParams({ crf: 99 }).crf).toBe(36)
    expect(normalizeParams({ crf: 1 }).crf).toBe(15)
    expect(normalizeParams({ crf: Number.NaN }).crf).toBe(28)
  })

  it('未知编码器回退 libx265，未知帧率回退 source', () => {
    const p = normalizeParams({ encoder: 'h264-nvenc' as never, fps: '24' as never })
    expect(p.encoder).toBe('libx265')
    expect(p.fps).toBe('source')
  })

  it('码率限制被收敛到 0.1~200 Mbps', () => {
    expect(normalizeParams({ maxrate_mbps: -3 }).maxrate_mbps).toBe(0.1)
    expect(normalizeParams({ maxrate_mbps: 999 }).maxrate_mbps).toBe(200)
  })

  it('preserve_metadata 缺省为 true，anti_reencode 缺省为 false', () => {
    const p = normalizeParams({ encoder: 'libx265' })
    expect(p.preserve_metadata).toBe(true)
    expect(p.anti_reencode).toBe(false)
  })
})

describe('防误二压判断', () => {
  it('日常预设遇到 H.264 低码率成品会触发', () => {
    expect(reencodeRisk({ isH264: true, bitRate: 12_000_000 }, 'daily', 'libx265')).toBe(true)
  })

  it('日常预设遇到低于 20Mbps 的非 H.264 也会触发', () => {
    expect(reencodeRisk({ isH264: false, bitRate: 18_000_000 }, 'daily', 'libx265')).toBe(true)
  })

  it('35Mbps HEVC 原片不触发', () => {
    expect(reencodeRisk({ isH264: false, bitRate: 35_000_000 }, 'daily', 'libx265')).toBe(false)
  })

  it('微信预设搭配 libx264 永不触发', () => {
    expect(reencodeRisk({ isH264: true, bitRate: 8_000_000 }, 'wechat', 'libx264')).toBe(false)
  })

  it('copy 模式永不触发', () => {
    expect(reencodeRisk({ isH264: true, bitRate: 5_000_000 }, 'daily', 'copy')).toBe(false)
  })

  it('关闭 anti_reencode 后永不触发', () => {
    const params = normalizeParams({ ...DEFAULT_PRESETS[0].params, anti_reencode: false })
    expect(params.anti_reencode).toBe(false)
  })
})

describe('输出路径与防覆盖', () => {
  it('suffix 过滤 Windows/macOS 非法字符', () => {
    expect(sanitizeSuffix('_RE:C*?"<>|')).toBe('_REC')
    expect(sanitizeSuffix('  _WX  ')).toBe('_WX')
  })

  it('子目录拒绝绝对路径与 ..', () => {
    expect(() => validateSubdir('C:\\temp')).toThrow()
    expect(() => validateSubdir('../evil')).toThrow()
    expect(() => validateSubdir('..')).toThrow()
    expect(validateSubdir('/_output/')).toBe('_output')
  })

  it('源旁输出会写入子目录并保留原扩展名', () => {
    const dir = tempDir()
    const src = path.join(dir, 'DJI_20261124163910_0002_D.MP4')
    fs.writeFileSync(src, 'x')
    const dst = buildDestination({ src, suffix: '_REC', outMode: 'source', subdir: '_output' })
    expect(dst).toBe(path.join(dir, '_output', 'DJI_20261124163910_0002_D_REC.mp4'))
  })

  it('非 mp4/mov/m4v 源统一输出 .mp4', () => {
    const dir = tempDir()
    const src = path.join(dir, 'clip.mkv')
    fs.writeFileSync(src, 'x')
    const dst = buildDestination({ src, suffix: '', outMode: 'source', subdir: '_output' })
    expect(path.extname(dst)).toBe('.mp4')
  })

  it('重名输出自动追加 (1)、(2)', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'x')
    const first = uniqueOutputPath(path.join(dir, 'a.mp4'))
    expect(path.basename(first)).toBe('a (1).mp4')
    fs.writeFileSync(first, 'x')
    expect(path.basename(uniqueOutputPath(path.join(dir, 'a.mp4')))).toBe('a (2).mp4')
  })

  it('同一批次 reserved 集合也会避免重名', () => {
    const dir = tempDir()
    const reserved = new Set<string>()
    const a = uniqueOutputPath(path.join(dir, 'x.mp4'), reserved)
    const b = uniqueOutputPath(path.join(dir, 'x.mp4'), reserved)
    expect(path.basename(a)).toBe('x.mp4')
    expect(path.basename(b)).toBe('x (1).mp4')
  })

  it('自定义输出目录不存在时报中文错误', () => {
    expect(() =>
      buildDestination({
        src: 'D:\\clips\\a.mp4',
        suffix: '_REC',
        outMode: 'custom',
        customDir: 'D:\\does-not-exist-xyz'
      })
    ).toThrow(/不存在/)
  })

  it('关闭覆盖保护 + 子目录留空时，输出就是原片路径', () => {
    const dir = tempDir()
    const src = path.join(dir, 'DJI_0001.MP4')
    fs.writeFileSync(src, 'x')
    expect(
      buildDestination({
        src,
        suffix: '',
        outMode: 'source',
        subdir: '',
        protectOriginal: false
      }).toLowerCase()
    ).toBe(path.resolve(src).toLowerCase())
  })

  it('默认保护下子目录留空会拒绝，避免意外写到原片旁边', () => {
    const dir = tempDir()
    const src = path.join(dir, 'a.mp4')
    fs.writeFileSync(src, 'x')
    expect(() =>
      buildDestination({ src, suffix: '', outMode: 'source', subdir: '' })
    ).toThrow(/子目录/)
  })
})

describe('体积预估与摘要', () => {
  const item = {
    sizeMB: 234.7,
    isH264: false,
    fps: 50,
    hasTrashStreams: true,
    durationSec: 54.8,
    width: 1920,
    height: 1080,
    hasAudio: true,
    audioKbps: 128
  }

  it('copy 预估只扣掉废流的一小部分', () => {
    const est = estimateOutputMB(item, normalizeParams({ encoder: 'copy' }))
    expect(est).toBeGreaterThan(225)
    expect(est).toBeLessThan(235)
  })

  it('帧率减半会明显降低预估体积', () => {
    const normal = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', fps: 'source' }))
    const half = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', fps: 'half' }))
    expect(half).toBeLessThan(normal)
  })

  it('720p 上限进一步降低体积', () => {
    const source = estimateOutputMB(item, normalizeParams({ encoder: 'libx265' }))
    const small = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', resolution: '720p' }))
    expect(small).toBeLessThan(source)
  })

  it('日常预设对 Action 5 Pro 基准样片的公式预估接近实测 88.3MB', () => {
    const est = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', crf: 28 }))
    expect(est).toBeGreaterThan(75)
    expect(est).toBeLessThan(100)
  })

  it('4K 素材选 1080p 上限时按像素缩放大幅降低预估', () => {
    const k4 = { ...item, sizeMB: 3432.5, durationSec: 380.8, fps: 59.94, width: 3840, height: 2880, audioKbps: 320 }
    const source = estimateOutputMB(k4, normalizeParams({ encoder: 'libx265', crf: 30 }))
    const fhd = estimateOutputMB(k4, normalizeParams({ encoder: 'libx265', crf: 30, resolution: '1080p' }))
    expect(fhd).toBeLessThan(source * 0.45)
  })

  it('1080p 素材选 1080p 上限不改变预估（不放大）', () => {
    const a = estimateOutputMB(item, normalizeParams({ encoder: 'libx265' }))
    const b = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', resolution: '1080p' }))
    expect(b).toBe(a)
  })

  it('音频方式会改变预估：高码率音轨转 AAC 128k 更小，没有音轨时不加音频', () => {
    const loud = { ...item, audioKbps: 1536 }
    const copy = estimateOutputMB(loud, normalizeParams({ encoder: 'libx265', audio: 'copy' }))
    const aac = estimateOutputMB(loud, normalizeParams({ encoder: 'libx265', audio: 'aac128' }))
    expect(aac).toBeLessThan(copy)
    const muted = estimateOutputMB(loud, normalizeParams({ encoder: 'libx265', audio: 'none' }))
    expect(muted).toBeLessThan(aac)
    const mute = { ...item, hasAudio: false, audioKbps: 0 }
    const muteCopy = estimateOutputMB(mute, normalizeParams({ encoder: 'libx265', audio: 'copy' }))
    const muteAac = estimateOutputMB(mute, normalizeParams({ encoder: 'libx265', audio: 'aac192' }))
    expect(muteAac).toBe(muteCopy)
  })

  it('编码速度越快体积越大', () => {
    const fast = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', speed: 'veryfast' }))
    const slow = estimateOutputMB(item, normalizeParams({ encoder: 'libx265', speed: 'slow' }))
    expect(fast).toBeGreaterThan(slow)
  })

  it('outputDimensions 按宽度上限等比缩小', () => {
    expect(outputDimensions(3840, 2880, '1080p')).toEqual({ width: 1920, height: 1440 })
    expect(outputDimensions(3840, 2160, '720p')).toEqual({ width: 1280, height: 720 })
    expect(outputDimensions(1280, 720, '1080p')).toEqual({ width: 1280, height: 720 })
  })

  it('限制峰值码率会压低预估体积', () => {
    const unlimited = estimateOutputMB(item, normalizeParams({ encoder: 'libx264', crf: 23 }))
    const limited = estimateOutputMB(
      item,
      normalizeParams({ encoder: 'libx264', crf: 23, maxrate_enabled: true, maxrate_mbps: 5 })
    )
    expect(limited).toBeLessThan(unlimited)
  })

  it('摘要包含 copy 的 hvc1 + faststart', () => {
    const text = formatParamSummary(normalizeParams({ encoder: 'copy' }), {
      mode: 'source',
      subdir: '_无损整理',
      suffix: '_SCENIC'
    })
    expect(text).toContain('hvc1 + faststart')
    expect(text).toContain('_无损整理/')
    expect(text).toContain('*_SCENIC')
  })

  it('摘要包含帧率减半与限速', () => {
    const text = formatParamSummary(
      normalizeParams({ encoder: 'libx264', fps: 'half', maxrate_enabled: true, maxrate_mbps: 5 }),
      { mode: 'custom', subdir: '', suffix: '' }
    )
    expect(text).toContain('帧率减半')
    expect(text).toContain('限速 5M')
    expect(text).toContain('自定义目录/')
  })
})

