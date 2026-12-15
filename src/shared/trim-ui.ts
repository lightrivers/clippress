import type { TrimSnap } from './types'
import { dirNameOf } from './ui-data'

/**
 * 裁剪页的纯逻辑：时间码格式化、入点吸附预览、快捷键映射、输出目录拼接、开始按钮的禁用原因。
 *
 * 这里刻意不 import `src/core/**`：渲染进程不允许碰 node 模块（core/trim.ts 依赖 fs/path）。
 * 因此吸附预览是引擎 `resolveTrimRange()` 的一份「纯镜像」实现——只用于界面实时显示
 * 「吸附后实际入点 / 时长」和提前告诉用户切点不合法，真正执行仍由主进程的引擎重新算一遍。
 * 两边的一致性由 `tests/trim-ui.test.ts` 的等价性用例守住。
 */

/** 默认输出子目录 / 文件名后缀；与引擎 `core/trim.ts` 的 TRIM_SUBDIR / TRIM_SUFFIX 同名同值。 */
export const TRIM_OUT_SUBDIR = '_裁剪'
export const TRIM_SUFFIX = '_裁剪'

/** ←/→ 微调步长（秒）。 */
export const TRIM_STEP_SEC = 0.1

/** 逐帧微调的兜底帧率（读不到 fps 时按 30fps 算一帧）。 */
export const TRIM_FALLBACK_FPS = 30

/** 一帧的秒数：`1 / fps`，fps 未知 / 非法时按 30fps 兜底。 */
export function frameStepSeconds(fps: number): number {
  const safe = Number.isFinite(fps) && fps > 0 ? fps : TRIM_FALLBACK_FPS
  return 1 / safe
}


/** 按素材帧率换算「同一帧」的判定阈值：一帧的时间再宽一点，最少 0.02 秒。 */
export function keyframeJumpTolerance(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 0.02
  return Math.max(0.02, 2 / fps)
}

/**
 * 秒 → `MM:SS.d`（超过 1 小时给 `H:MM:SS.d`）。
 * 时间轴的最小刻度是 0.1 秒，所以统一保留 1 位小数；非法 / 负数一律按 0 处理。
 */
export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const tenths = Math.round(safe * 10)
  const totalSec = Math.floor(tenths / 10)
  const tenth = tenths % 10
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const two = (n: number): string => (n < 10 ? `0${n}` : String(n))
  if (hours > 0) return `${hours}:${two(minutes)}:${two(secs)}.${tenth}`
  return `${two(minutes)}:${two(secs)}.${tenth}`
}

/** 时长的大白话写法：`3.4 秒` / `1 分 03.4 秒` / `1 小时 02 分`。 */
export function formatSpan(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  if (safe < 60) return `${safe.toFixed(1)} 秒`
  const totalSec = Math.round(safe)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const two = (n: number): string => (n < 10 ? `0${n}` : String(n))
  if (hours > 0) {
    const rest = totalSec % 60
    return rest
      ? `${hours} 小时 ${two(minutes)} 分 ${two(rest)} 秒`
      : `${hours} 小时 ${two(minutes)} 分`
  }
  const secs = safe - minutes * 60
  return `${minutes} 分 ${secs.toFixed(1).padStart(4, '0')} 秒`
}

/** Windows / POSIX 都能用的路径拼接（渲染进程没有 node:path）。 */
export function joinPath(dir: string, child: string): string {
  const parent = String(dir ?? '').trim().replace(/[\\/]+$/, '')
  if (!parent) return child
  const sep = parent.includes('\\') ? '\\' : '/'
  return `${parent}${sep}${child}`
}

/** 默认输出目录预览：`<原片目录>/_裁剪`；与原片同级，绝不写回原片目录本身。 */
export function defaultTrimOutDir(srcPath: string): string {
  return joinPath(dirNameOf(srcPath), TRIM_OUT_SUBDIR)
}

/** 输出目录展示：自定义目录为空时回落到默认 `_裁剪`。 */
export function resolveTrimOutDir(srcPath: string, customDir: string): string {
  const custom = String(customDir ?? '').trim()
  return custom || defaultTrimOutDir(srcPath)
}

/** 把秒数夹到 `[0, duration]`；duration 未知（≤0）时只保证非负。 */
export function clampSeconds(seconds: number, durationSec: number): number {
  const safe = Number.isFinite(seconds) ? seconds : 0
  const upper = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY
  return Number(Math.min(Math.max(0, safe), upper).toFixed(3))
}

/** ←/→ 微调：按 0.1 秒步进并夹进片长，避免浮点尾巴（0.1+0.2=0.30000000000000004）。 */
export function nudgeSeconds(
  seconds: number,
  delta: number,
  durationSec: number
): number {
  return clampSeconds(seconds + delta, durationSec)
}

/**
 * 跳到上/下一关键帧：`prev` 取明显早于当前时间的最近关键帧，`next` 取明显晚于的。
 *
 * `toleranceSec` 不是「敏感度」而是「同一帧的判定阈值」：`<video>.currentTime` 会被吸到帧边界，
 * 落在关键帧后面半帧到一帧的位置（实测 59.94fps 的 DJI 片：关键帧 8.341667s，seek 后 currentTime
 * 读回 8.342s，差 0.00033s）。如果阈值取 1e-4，按「上一个关键帧」会跳回脚下这一帧、看起来像没反应。
 * 所以默认给 0.02s（≈60fps 一帧多一点），界面再按素材帧率传 `max(0.02, 2/fps)`。
 */
export function stepToKeyframe(
  keyframes: readonly number[],
  fromSec: number,
  direction: 'prev' | 'next',
  toleranceSec = 0.02
): number | null {
  if (!Number.isFinite(fromSec)) return null
  const tol = Number.isFinite(toleranceSec) && toleranceSec > 0 ? toleranceSec : 0.02
  let best: number | null = null
  for (const time of keyframes) {
    if (!Number.isFinite(time)) continue
    if (direction === 'next') {
      if (time > fromSec + tol && (best == null || time < best)) best = time
    } else if (time < fromSec - tol && (best == null || time > best)) {
      best = time
    }
  }
  return best
}

/** 吸附到不晚于 / 不早于 seconds 的最近关键帧（与 core/keyframes 的 snapPrev/snapNext 同义）。 */
export function snapKeyframe(
  keyframes: readonly number[],
  seconds: number,
  snap: TrimSnap
): number | null {
  if (!Number.isFinite(seconds)) return null
  let best: number | null = null
  for (const time of keyframes) {
    if (!Number.isFinite(time)) continue
    if (snap === 'next') {
      if (time >= seconds && (best == null || time < best)) best = time
    } else if (time <= seconds && (best == null || time > best)) {
      best = time
    }
  }
  return best
}

/**
 * 离 seconds 最近的关键帧（不限方向）。
 * 距离一样近时按 `prefer` 取舍：起点偏好更早的一帧（多留画面），终点偏好更晚的一帧（少裁一点）。
 */
export function nearestKeyframe(
  keyframes: readonly number[],
  seconds: number,
  prefer: 'early' | 'late' = 'early'
): number | null {
  if (!Number.isFinite(seconds)) return null
  let best: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const time of keyframes) {
    if (!Number.isFinite(time)) continue
    const distance = Math.abs(time - seconds)
    const closer = distance < bestDistance - 1e-9
    const tied = Math.abs(distance - bestDistance) <= 1e-9
    if (
      closer ||
      (tied && best != null && (prefer === 'early' ? time < best : time > best))
    ) {
      best = time
      bestDistance = distance
    }
  }
  return best
}

/**
 * 起点吸附：拖到哪儿都对齐到最近关键帧；越界时退到终点之前最后一个关键帧。
 * 关键帧还没读到时原样返回，让拖动仍然跟手（开始按钮本来就会被关键帧门禁拦住）。
 */
export function snapTrimStart(
  keyframes: readonly number[],
  seconds: number,
  outSec: number,
  durationSec: number
): number {
  const raw = clampSeconds(seconds, durationSec)
  const keyframe = nearestKeyframe(keyframes, raw, 'early')
  let next = keyframe == null ? raw : Math.max(0, keyframe)
  if (outSec > 0 && next >= outSec) {
    const before = snapKeyframe(keyframes, outSec, 'prev')
    next = before == null ? 0 : Math.max(0, Math.min(before, outSec))
    if (next >= outSec) next = Math.max(0, outSec - TRIM_STEP_SEC)
  }
  return clampSeconds(Number(next.toFixed(3)), durationSec)
}

/**
 * 终点吸附：对齐到最近关键帧；拖到片尾时保留片尾本身（否则整段裁剪会丢掉最后一小段）。
 */
export function snapTrimEnd(
  keyframes: readonly number[],
  seconds: number,
  inSec: number,
  durationSec: number
): number {
  const raw = clampSeconds(seconds, durationSec)
  const keyframe = nearestKeyframe(keyframes, raw, 'late')
  let next: number
  if (keyframe == null) {
    next = raw
  } else if (durationSec > 0) {
    const toEnd = Math.abs(durationSec - raw)
    const toKeyframe = Math.abs(keyframe - raw)
    next = toEnd <= toKeyframe ? durationSec : keyframe
  } else {
    next = keyframe
  }
  if (durationSec > 0 && next > durationSec) {
    const before = snapKeyframe(keyframes, durationSec, 'prev')
    next = before == null ? durationSec : before
  }
  if (next <= inSec) {
    const after = snapKeyframe(keyframes, inSec, 'next')
    next = after == null ? inSec + TRIM_STEP_SEC : after
    if (next <= inSec) next = inSec + TRIM_STEP_SEC
  }
  return clampSeconds(Number(next.toFixed(3)), durationSec)
}

export interface TrimPreviewInput {
  /** 用户设的入点（秒） */
  startSec: number
  /** 用户设的出点（秒） */
  endSec: number
  snap: TrimSnap
  keyframes: readonly number[]
  /** 源片时长；未知传 0（不做尾部夹取） */
  durationSec: number
}

export interface TrimPreviewOk {
  ok: true
  requestedStartSec: number
  /** 吸附后的实际入点 */
  startSec: number
  endSec: number
  /** 吸附后的实际时长（出点 − 实际入点） */
  durationSec: number
  snapped: boolean
  /** 吸附到的关键帧原始时间；-1 表示文件头 */
  keyframeSec: number | null
  /** 入点被吸走多少秒（正数=往后挪，负数=往前挪） */
  shiftSec: number
}

export interface TrimPreviewFail {
  ok: false
  reason: string
}

export type TrimPreview = TrimPreviewOk | TrimPreviewFail

const trimError = (reason: string): TrimPreviewFail => ({ ok: false, reason })

/**
 * 界面上的「吸附后实际入点 / 时长」预览。语义与引擎 `resolveTrimRange()` 一一对应：
 * - 入点按 snap 吸附（`prev` 向前、负关键帧视为文件头 0；`next` 向后，没有则报错）；
 * - 出点不吸附，超出源时长时夹到时长；
 * - 时长按「出点 − 吸附后的入点」算。
 */
export function previewTrim(input: TrimPreviewInput): TrimPreview {
  if (!Number.isFinite(input.startSec) || !Number.isFinite(input.endSec)) {
    return trimError('入点/出点必须是数字')
  }
  if (input.startSec < 0) return trimError('入点不能小于 0')
  let endSec = input.endSec
  if (input.durationSec > 0 && endSec > input.durationSec) endSec = input.durationSec
  if (!(endSec > 0)) return trimError('出点必须大于 0')
  if (!(endSec > input.startSec)) return trimError('出点必须大于入点')

  let startSec = input.startSec
  let keyframeSec: number | null = null
  if (input.snap === 'next') {
    const kf = snapKeyframe(input.keyframes, input.startSec, 'next')
    if (kf == null) {
      return trimError('入点之后没有可用的关键帧（可能已在最后一个 GOP 内），请改用「向前吸附」')
    }
    startSec = kf
    keyframeSec = kf
    if (startSec >= endSec) {
      return trimError('吸附后的入点已超过出点，请把出点调后或改用「向前吸附」')
    }
  } else {
    const kf = snapKeyframe(input.keyframes, input.startSec, 'prev')
    // 首个关键帧可能在 0 之前（部分相机从负时间戳起录），文件头 0 本身就是合法起点
    startSec = kf == null ? 0 : Math.max(0, kf)
    keyframeSec = kf
  }
  startSec = Number(startSec.toFixed(6))
  endSec = Number(endSec.toFixed(6))
  const durationSec = Number((endSec - startSec).toFixed(6))
  if (!(durationSec > 0)) return trimError('吸附后的区间为空，请调整入点/出点')
  return {
    ok: true,
    requestedStartSec: input.startSec,
    startSec,
    endSec,
    durationSec,
    snapped: Math.abs(startSec - input.startSec) > 1e-6,
    keyframeSec,
    shiftSec: Number((startSec - input.startSec).toFixed(3))
  }
}

/** 裁剪页的快捷键动作（与 `trimKeyAction()` 的返回一一对应）。 */
export type TrimKeyAction =
  | 'set-in'
  | 'set-out'
  | 'step-back'
  | 'step-forward'
  | 'frame-back'
  | 'frame-forward'
  | 'kf-prev'
  | 'kf-next'
  | 'toggle-play'

export interface TrimKeyLike {
  key: string
  shiftKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

export interface TrimKeyOptions {
  /** 焦点在输入框 / 下拉框里时一律不抢键 */
  editable?: boolean
}

/**
 * 快捷键映射：`I` 设入点、`O` 设出点、`←/→` 微调 0.1 秒、`Shift+←/→` 跳关键帧、
 * `,` / `.` 逐帧微调（一帧 = 1/fps）、空格播放/暂停。
 * 带 Ctrl/⌘/Alt 的组合键一律放过（留给 Ctrl+O 选片、Ctrl+Enter 开始裁剪）。
 */
export function trimKeyAction(
  event: TrimKeyLike,
  options: TrimKeyOptions = {}
): TrimKeyAction | null {
  if (options.editable) return null
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  const shift = event.shiftKey === true
  switch (event.key) {
    case 'i':
    case 'I':
      return 'set-in'
    case 'o':
    case 'O':
      return 'set-out'
    case 'ArrowLeft':
      return shift ? 'kf-prev' : 'step-back'
    case 'ArrowRight':
      return shift ? 'kf-next' : 'step-forward'
    case ',':
    case '，':
      return 'frame-back'
    case '.':
    case '。':
      return 'frame-forward'
    case ' ':
    case 'Spacebar':
      return 'toggle-play'
    default:
      return null
  }
}

export interface TrimGateInput {
  /** 主进程的 ffmpeg 状态；null 表示还没拿到 */
  ffmpeg: { ready: boolean; pending: boolean } | null
  compressRunning: boolean
  recoveryRunning: boolean
  /** 后台抽样试压是否在跑 */
  estimateRunning: boolean
  trimRunning: boolean
  hasSelection: boolean
  /** 关键帧是否已经读到（正在读 / 读失败都算没就绪） */
  keyframesReady: boolean
  /** 关键帧读取失败的原始原因（非空时优先显示它，而不是「正在读取关键帧」） */
  keyframesError?: string
  preview: TrimPreview
}

/** 关键帧读取失败的展示文案：引擎的原因本身常以「关键帧探测失败」开头，别再叠一层前缀。 */
export function keyframeErrorText(error: string): string {
  const trimmed = String(error ?? '').trim()
  if (!trimmed) return ''
  return trimmed.startsWith('关键帧') ? trimmed : `读取关键帧失败：${trimmed}`
}

/**
 * 「开始无损裁剪」按钮的禁用原因，空字符串表示可以开始。
 * 顺序按「最该先告诉用户的那一条」排：正在跑的任务 > ffmpeg > 互斥任务 > 没选片 > 关键帧 > 区间不合法。
 */
export function trimStartBlocker(input: TrimGateInput): string {
  if (input.trimRunning) return '正在裁剪，请等这一条结束或先点「停止」'
  if (!input.ffmpeg) return '正在检测 ffmpeg…'
  if (input.ffmpeg.pending) return '正在检测 ffmpeg，请稍候再开始'
  if (!input.ffmpeg.ready) return '未检测到可用的 ffmpeg，裁剪已禁用'
  if (input.compressRunning) return '正在批量压制，等这一批结束后再裁剪'
  if (input.recoveryRunning) return '正在恢复拍摄日期，等它结束后再裁剪'
  if (input.estimateRunning) return '正在抽样试压估算体积，等它结束后再裁剪'
  if (!input.hasSelection) return '先在左侧列表中选中一条视频'
  if (input.keyframesError) return keyframeErrorText(input.keyframesError)
  if (!input.keyframesReady) return '正在读取关键帧，请稍候'
  if (!input.preview.ok) return input.preview.reason
  return ''
}

/** 吸附方向的大白话标签，界面与提示共用。 */
export function snapLabel(snap: TrimSnap): string {
  return snap === 'next' ? '向后吸附（丢掉入点前的画面）' : '向前吸附（多留一点画面）'
}

export interface TrimPlaybackErrorInput {
  errorCode?: number | null
  errorMessage?: string
  codec?: string
  bitDepth?: number
  previewError?: string
  noVideoTrack?: boolean
}

/**
 * 播放器加载/解码失败时的人话诊断文案（仅说明真实故障原因，不误报 dev 模式或 file:// 拦截）。
 */
export function formatTrimPlaybackError(input: TrimPlaybackErrorInput): string {
  const codec = String(input.codec ?? '').trim()
  const bitText = input.bitDepth && input.bitDepth > 8 ? ` ${input.bitDepth}bit` : ''
  const codecTag = codec ? `${codec.toUpperCase()}${bitText}` : ''
  const previewErr = String(input.previewError ?? '').trim()
  const rawMsg = String(input.errorMessage ?? '').trim()

  if (previewErr) {
    return `播放器无法直接播放${codecTag ? `（${codecTag}）` : ''}，生成兼容预览也失败：${previewErr}（仍可设点与裁剪）`
  }
  if (input.noVideoTrack) {
    return `当前视频编码${codecTag ? `（${codecTag}）` : ''}在内置播放器下无视频画面；仍可设点与无损裁剪`
  }
  switch (input.errorCode) {
    case 1:
      return '播放器加载被中断，请重新选中该视频重试'
    case 2:
      return '读取本地视频文件失败（文件可能已被移动、断开或无读取权限）'
    case 3:
      return `视频解码失败${codecTag ? `（${codecTag}）` : ''}，仍可设点与无损裁剪`
    case 4:
      return `内置播放器不支持该视频格式或编码${codecTag ? `（${codecTag}）` : ''}${rawMsg ? `：${rawMsg}` : ''}；仍可设点与无损裁剪`
    default:
      return `播放器未能打开这个视频${rawMsg ? `（${rawMsg}）` : ''}；设点与裁剪不受影响`
  }
}
