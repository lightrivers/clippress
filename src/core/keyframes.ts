import { runCapture } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

/**
 * 视频主轨上的一个关键帧（I 帧），`timeSec` 是相对文件起点的时间轴位置（秒）。
 * 无损裁剪只能从关键帧起切：`-ss` 落在两个关键帧之间时，ffmpeg 会回退到前一个关键帧，
 * 输出内容与用户选的入点错位，时长也跟着漂。
 */
export interface Keyframe {
  timeSec: number
}

export type SnapDirection = 'prev' | 'next'

interface PacketJson {
  pts_time?: string
  flags?: string
}

interface PacketProbeJson {
  packets?: PacketJson[]
}

function safeNumber(value: unknown): number | null {
  if (value == null || value === '' || value === 'N/A' || value === 'n/a') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * 解析 `ffprobe -select_streams v:0 -show_entries packet=pts_time,flags -of json` 的输出。
 * ffprobe 的 flags 是三位标记串（如 `K__` / `___`）：首字符为 `K` 表示关键帧。
 * 只保留带有效 pts_time 的包，按时间升序排列并去重（B 帧下同一 pts 不会重复，但容错无害）。
 */
export function parseKeyframeJson(text: string): Keyframe[] {
  let data: PacketProbeJson
  try {
    data = JSON.parse(text || '{}') as PacketProbeJson
  } catch {
    throw new Error('ffprobe 返回了无法解析的 JSON')
  }
  const out: Keyframe[] = []
  for (const packet of data.packets ?? []) {
    const flags = String(packet.flags ?? '')
    if (!flags.startsWith('K')) continue
    const timeSec = safeNumber(packet.pts_time)
    if (timeSec == null) continue
    out.push({ timeSec })
  }
  out.sort((a, b) => a.timeSec - b.timeSec)
  const deduped: Keyframe[] = []
  for (const kf of out) {
    if (!deduped.length || Math.abs(deduped[deduped.length - 1].timeSec - kf.timeSec) > 1e-9) {
      deduped.push(kf)
    }
  }
  return deduped
}

export interface ListKeyframesOptions {
  /**
   * 主视频轨的 ffprobe 流索引。默认用 `v:0`（第一个视频流）；
   * 少数片子把 attached_pic 封面放在主视频之前，此时传主轨索引 `0:<index>` 才能只探主轨。
   */
  streamIndex?: number
  timeoutMs?: number
}

function streamSpecifier(streamIndex?: number): string {
  return streamIndex != null && Number.isInteger(streamIndex) && streamIndex >= 0
    ? `0:${streamIndex}`
    : 'v:0'
}

/**
 * 只探测视频主轨的关键帧，不碰 djmd / dbgi / tmcd 等 data 流与 attached_pic 封面。
 * 失败时抛中文错误，由调用方决定是否降级（例如没有关键帧可吸附时拒绝裁剪）。
 */
export async function listKeyframes(
  filePath: string,
  tools: ToolPaths = DEFAULT_TOOLS,
  options: ListKeyframesOptions = {}
): Promise<Keyframe[]> {
  const cp = await runCapture(
    [
      tools.ffprobe,
      '-v',
      'error',
      '-select_streams',
      streamSpecifier(options.streamIndex),
      '-show_entries',
      'packet=pts_time,flags',
      '-of',
      'json',
      filePath
    ],
    options.timeoutMs ?? 120_000
  )
  if (cp.code !== 0) {
    throw new Error(`关键帧探测失败：${(cp.stderr || '').trim().slice(-500) || `退出码 ${cp.code}`}`)
  }
  return parseKeyframeJson(cp.stdout)
}

/** 吸附到不晚于 seconds 的最近关键帧（向前找，保留用户想切进来的全部画面）。 */
export function snapPrevKeyframe(keyframes: Keyframe[], seconds: number): Keyframe | null {
  if (!Number.isFinite(seconds)) return null
  let best: Keyframe | null = null
  for (const kf of keyframes) {
    if (kf.timeSec <= seconds && (!best || kf.timeSec > best.timeSec)) best = kf
  }
  return best
}

/** 吸附到不早于 seconds 的最近关键帧（向后找，会丢掉入点之前的画面）。 */
export function snapNextKeyframe(keyframes: Keyframe[], seconds: number): Keyframe | null {
  if (!Number.isFinite(seconds)) return null
  let best: Keyframe | null = null
  for (const kf of keyframes) {
    if (kf.timeSec >= seconds && (!best || kf.timeSec < best.timeSec)) best = kf
  }
  return best
}

/** 按方向吸附；`prev` 取 ≤ seconds 的最近关键帧，`next` 取 ≥ seconds 的最近关键帧。 */
export function snapToKeyframe(
  keyframes: Keyframe[],
  seconds: number,
  direction: SnapDirection
): Keyframe | null {
  return direction === 'next'
    ? snapNextKeyframe(keyframes, seconds)
    : snapPrevKeyframe(keyframes, seconds)
}

/**
 * 一条片子的关键帧表。界面设点时拿它直接问「这个秒数吸附到哪」，
 * 不用每次把数组传来传去：`index.snapToKeyframe(sec, 'prev')` / `index.nearestKeyframe(sec)`。
 */
export class KeyframeIndex {
  readonly keyframes: Keyframe[]

  constructor(keyframes: Keyframe[]) {
    this.keyframes = keyframes.slice().sort((a, b) => a.timeSec - b.timeSec)
  }

  get count(): number {
    return this.keyframes.length
  }

  get times(): number[] {
    return this.keyframes.map((kf) => kf.timeSec)
  }

  snapToKeyframe(seconds: number, direction: SnapDirection): Keyframe | null {
    return snapToKeyframe(this.keyframes, seconds, direction)
  }

  nearestKeyframe(seconds: number): Keyframe | null {
    return nearestKeyframe(this.keyframes, seconds)
  }
}

/** 距离 seconds 最近的关键帧（前后都算）；同距离时取靠前的那个，绝不丢用户的入点内容。 */
export function nearestKeyframe(keyframes: Keyframe[], seconds: number): Keyframe | null {
  if (!Number.isFinite(seconds)) return null
  let best: Keyframe | null = null
  let bestDelta = Number.POSITIVE_INFINITY
  for (const kf of keyframes) {
    const delta = Math.abs(kf.timeSec - seconds)
    if (delta < bestDelta) {
      best = kf
      bestDelta = delta
    }
  }
  return best
}

/** 探测关键帧并直接封装成可查询的索引（界面设点时用）。 */
export async function loadKeyframeIndex(
  filePath: string,
  tools: ToolPaths = DEFAULT_TOOLS,
  options: ListKeyframesOptions = {}
): Promise<KeyframeIndex> {
  return new KeyframeIndex(await listKeyframes(filePath, tools, options))
}
