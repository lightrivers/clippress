import { beforeEach, describe, expect, it } from 'vitest'
import {
  nextThumbnailBustMtimeMs,
  resetThumbnailBustSequenceForTest
} from '../src/core/file-times'

/**
 * Windows 资源管理器缩略图缓存以「路径 + 修改时间」为键。原地覆盖封面后如果 mtime
 * 与原来分毫不差，资源管理器会继续显示旧缩略图。这里验证毫秒微调函数的三个硬约束：
 * 秒级不变、毫秒确实变了、连续两次写回也不会落到同一个值。
 */
describe('Windows 缩略图缓存：mtime 毫秒微调', () => {
  beforeEach(() => {
    resetThumbnailBustSequenceForTest()
  })

  it('原毫秒为 0 时取 +10ms，秒级完全不变', () => {
    const oldMs = 1_700_000_000_000
    const next = nextThumbnailBustMtimeMs(oldMs)
    expect(next).toBe(oldMs + 10)
    expect(Math.floor(next / 1000)).toBe(Math.floor(oldMs / 1000))
    expect(next).not.toBe(oldMs)
  })

  it('原毫秒非 0 时换成 1..99 内一个不同的毫秒值，秒级不变', () => {
    const oldMs = 1_700_000_000_437
    const next = nextThumbnailBustMtimeMs(oldMs)
    expect(Math.floor(next / 1000)).toBe(Math.floor(oldMs / 1000))
    expect(next).not.toBe(oldMs)
    const subMs = next - Math.floor(next / 1000) * 1000
    expect(subMs).toBeGreaterThanOrEqual(1)
    expect(subMs).toBeLessThanOrEqual(99)
    expect(subMs).not.toBe(437)
  })

  it('连调两次也会变化：每次写入的 FILETIME 都不同', () => {
    const oldMs = 1_700_000_000_123
    const first = nextThumbnailBustMtimeMs(oldMs)
    const second = nextThumbnailBustMtimeMs(oldMs)
    expect(Math.floor(first / 1000)).toBe(Math.floor(oldMs / 1000))
    expect(Math.floor(second / 1000)).toBe(Math.floor(oldMs / 1000))
    expect(first).not.toBe(second)
    expect(first).not.toBe(oldMs)
    expect(second).not.toBe(oldMs)
  })

  it('非法输入原样返回，不产生 NaN 时间', () => {
    expect(nextThumbnailBustMtimeMs(Number.NaN)).toBeNaN()
    expect(nextThumbnailBustMtimeMs(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
  })
})
