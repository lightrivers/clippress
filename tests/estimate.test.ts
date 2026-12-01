import { describe, expect, it } from 'vitest'
import { extrapolateMB, sampleProgressPercent, sampleSegments } from '../src/core/estimate'

describe('抽样试压预估', () => {
  it('短片整条试压', () => {
    expect(sampleSegments(10)).toEqual([{ start: 0, seconds: 10 }])
  })

  it('长片在 15% / 50% / 85% 各取 3 秒且不越界', () => {
    const segs = sampleSegments(380.8)
    expect(segs).toHaveLength(3)
    for (const s of segs) {
      expect(s.seconds).toBe(3)
      expect(s.start).toBeGreaterThanOrEqual(0)
      expect(s.start + s.seconds).toBeLessThanOrEqual(380.8)
    }
    expect(segs[1].start).toBeCloseTo(380.8 * 0.5 - 1.5, 3)
  })

  it('时长无效时不抽样', () => {
    expect(sampleSegments(0)).toEqual([])
  })

  it('按试压码率 + 音频码率外推（死亡搁浅样片实测 43.4MB）', () => {
    // 9 秒试压共 694979 字节，原音轨 320kbps 直通，总时长 380.83 秒
    const mb = extrapolateMB({ sampleBytes: 694979, sampleSeconds: 9, duration: 380.83, audioKbps: 320 })
    expect(mb).toBeGreaterThan(43.4 * 0.9)
    expect(mb).toBeLessThan(43.4 * 1.1)
  })

  it('试压进度按各段秒数加权：三段都空为 0，全满封顶 99.5', () => {
    const segs = [{ start: 0, seconds: 3 }, { start: 100, seconds: 3 }, { start: 200, seconds: 3 }]
    expect(sampleProgressPercent(segs, [0, 0, 0])).toBe(0)
    expect(sampleProgressPercent(segs, [100, 0, 0])).toBeCloseTo(33.3, 1)
    expect(sampleProgressPercent(segs, [100, 100, 0])).toBeCloseTo(66.7, 1)
    expect(sampleProgressPercent(segs, [100, 100, 100])).toBe(99.5)
  })

  it('试压进度按秒数加权，不是简单平均', () => {
    const segs = [{ start: 0, seconds: 6 }, { start: 50, seconds: 3 }]
    expect(sampleProgressPercent(segs, [100, 0])).toBeCloseTo(66.7, 1)
    expect(sampleProgressPercent(segs, [0, 100])).toBeCloseTo(33.3, 1)
  })

  it('单段（短片整条试压）时进度就是该段自己的百分比', () => {
    expect(sampleProgressPercent([{ start: 0, seconds: 10 }], [45])).toBe(45)
    expect(sampleProgressPercent([{ start: 0, seconds: 0 }], [45])).toBe(0)
  })
})
