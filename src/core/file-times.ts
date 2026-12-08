/**
 * 文件时间相关的纯逻辑（不碰 ffmpeg、不碰系统 API），供核心流程与单元测试共用。
 *
 * 背景：Windows 资源管理器缩略图缓存以「文件路径 + 修改时间（FILETIME）」为键。
 * 原地替换视频后，如果又把修改时间恢复得和原来分毫不差，缓存会命中旧键，
 * 继续显示旧封面。这里只把毫秒位挪动 1~99ms：秒级日期时间一秒不差，
 * 但 FILETIME 变了，缩略图缓存立即失效。
 */

let bustSequence = 0

/**
 * 在原修改时间的秒内换一个不同的毫秒值，用于原地覆盖后破除 Windows 缩略图缓存。
 *
 * 约束（单元测试覆盖）：
 * - `Math.floor(newMs / 1000) === Math.floor(oldMs / 1000)`：秒级显示不变；
 * - `newMs !== oldMs`：FILETIME 一定变化，缓存键不同；
 * - 连续调用会轮换候选值，保证两次写入不会落到同一个毫秒（`newMs` 每次都变）。
 *
 * 原毫秒为 0 时优先用 +10ms（对 FAT/exFAT 的 2 秒粒度更友好）；否则在 1..99ms
 * 里挑一个与原值不同的毫秒。
 */
export function nextThumbnailBustMtimeMs(originalMs: number): number {
  if (!Number.isFinite(originalMs)) return originalMs
  const secondBase = Math.floor(originalMs / 1000)
  const originalSubMs = Math.round(originalMs - secondBase * 1000)

  const candidates: number[] = []
  if (originalSubMs === 0) candidates.push(10)
  for (let ms = 1; ms <= 99; ms += 1) {
    if (ms !== originalSubMs && !candidates.includes(ms)) candidates.push(ms)
  }

  const pick = candidates[bustSequence % candidates.length]
  bustSequence = (bustSequence + 1) % 1_000_000
  return secondBase * 1000 + pick
}

/** 仅供单元测试：把轮换游标复位，避免用例之间互相影响。 */
export function resetThumbnailBustSequenceForTest(): void {
  bustSequence = 0
}
