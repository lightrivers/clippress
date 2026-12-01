import type { FfmpegStatus, GpuInfo, GpuVendor } from '../shared/types'
import type { ToolPaths } from '../core/tools'
import { detectGpuEncoders } from '../core/gpu'
import {
  findBundledLocation,
  missingStatus,
  pathLocation,
  preliminaryStatus,
  probeBundled,
  probePath,
  toolsOf,
  type FfmpegLocation,
  type LocateEnv,
  type LocateRun
} from './ffmpeg-locator'

/**
 * ffmpeg 运行时状态机。
 *
 * 启动时 `start()` 同步给出「初步可用」状态（只做 existsSync），后台再补版本 / 10bit，
 * 完成后通过 `onStatus` 推给界面。`whenReady()` 给所有真正要跑 ffmpeg 的 IPC 用：
 * 它只等「探测结束」，不阻塞窗口创建。
 */

export interface FfmpegSnapshot {
  status: FfmpegStatus
  tools: ToolPaths
}

export type GpuDetector = (tools: ToolPaths) => Promise<GpuInfo>

export interface FfmpegRuntimeDeps {
  env: LocateEnv
  /** 便于测试注入 runCapture */
  run?: LocateRun
  /** 便于测试注入显卡检测 */
  detectGpu?: GpuDetector
  /** 探测完成（成功或失败）后回调，用于 IPC 推送。 */
  onStatus?: (status: FfmpegStatus) => void
  /** 显卡检测完成后回调，用于 IPC 推送。 */
  onGpu?: (gpu: GpuInfo) => void
  /** 显卡检测前的等待（窗口显示后再跑，避免和首屏抢 CPU）。 */
  waitForWindow?: () => Promise<void>
}

/** 危险操作等待就绪的上限：探测本身通常 <1 秒，超过这个时间按「仍在定位」处理。 */
export const DEFAULT_READY_TIMEOUT_MS = 10_000

/**
 * 压制 / 恢复 / 试压这类会真正调用 ffmpeg 的操作，开始前必须先过这一关。
 * 返回 null 表示可以开始；否则返回可直接展示给用户的中文原因（拦截，不排队执行）。
 */
export function commandBlockReason(status: FfmpegStatus): string | null {
  if (status.pending) return '正在定位 ffmpeg，请稍候再试'
  if (!status.ready) return status.message
  return null
}

export interface FfmpegRuntime {
  /** 同步：立即给出初步状态并排后台探测（幂等）。 */
  start(): void
  /** 当前状态快照，可能是 pending 的初步状态。 */
  status(): FfmpegStatus
  /** 当前工具路径快照（初步状态下指向内置目录）。 */
  tools(): ToolPaths
  /** 等探测结束（最多 timeoutMs），返回最新快照；超时返回当前快照。 */
  whenReady(timeoutMs?: number): Promise<FfmpegSnapshot>
  /** 同 whenReady，但只取工具路径（供需要 ffmpeg 的 IPC 使用）。 */
  toolsAsync(): Promise<ToolPaths>
  /** 探测结束的 Promise（无超时）。 */
  ready(): Promise<FfmpegSnapshot>
  isSettled(): boolean
  /** 合并显卡检测结果（同时更新命令构建用的 gpuVendor）。 */
  setGpu(gpu: GpuInfo): void
}

function toolsForStatus(status: FfmpegStatus, platform: string): ToolPaths {
  if (status.ready && status.ffmpegPath) {
    return { ffmpeg: status.ffmpegPath, ffprobe: status.ffprobePath }
  }
  return toolsOf(pathLocation(platform))
}

export function createFfmpegRuntime(deps: FfmpegRuntimeDeps): FfmpegRuntime {
  const platform = deps.env.platform
  const bundled: FfmpegLocation | null = findBundledLocation(deps.env)
  const initialLocation: FfmpegLocation = bundled ?? pathLocation(platform)

  let snapshot: FfmpegSnapshot = {
    status: preliminaryStatus(initialLocation),
    tools: toolsOf(initialLocation)
  }
  let settled = false
  let started = false
  let resolveReady: (value: FfmpegSnapshot) => void = () => undefined
  const readyPromise = new Promise<FfmpegSnapshot>((resolve) => {
    resolveReady = resolve
  })

  function replaceSnapshot(status: FfmpegStatus): void {
    const tools: ToolPaths = toolsForStatus(status, platform)
    const vendor: GpuVendor | null = snapshot.tools.gpuVendor ?? null
    if (vendor) tools.gpuVendor = vendor
    snapshot = { status: { ...status, gpu: snapshot.status.gpu }, tools }
  }

  /** 推送回调不能反过来把后台任务搞挂（窗口销毁、IPC 发送失败等）。 */
  function notifyStatus(status: FfmpegStatus): void {
    try {
      deps.onStatus?.(status)
    } catch {
      /* 推送失败不影响状态机 */
    }
  }

  function notifyGpu(gpu: GpuInfo): void {
    try {
      deps.onGpu?.(gpu)
    } catch {
      /* 推送失败不影响状态机 */
    }
  }

  async function discover(): Promise<FfmpegStatus> {
    if (bundled) {
      const status = await probeBundled(bundled, deps.run)
      if (status) return status
    }
    const fromPath = await probePath(platform, deps.run)
    if (fromPath) return fromPath
    return missingStatus()
  }

  function setGpu(gpu: GpuInfo): void {
    const tools: ToolPaths = { ...snapshot.tools }
    if (gpu.vendor) tools.gpuVendor = gpu.vendor
    else delete tools.gpuVendor
    snapshot = { status: { ...snapshot.status, gpu }, tools }
    notifyGpu(gpu)
  }

  async function detectGpu(): Promise<void> {
    await deps.waitForWindow?.()
    if (!snapshot.status.ready) {
      setGpu({ vendor: null, hevc: false, hevc10: false, h264: false, label: '缺少 ffmpeg，无法检测显卡' })
      return
    }
    const detector: GpuDetector = deps.detectGpu ?? ((tools) => detectGpuEncoders(tools))
    try {
      setGpu(await detector(snapshot.tools))
    } catch {
      setGpu({ vendor: null, hevc: false, hevc10: false, h264: false, label: '显卡检测失败' })
    }
  }

  function start(): void {
    if (started) return
    started = true
    void (async () => {
      let status: FfmpegStatus
      try {
        status = await discover()
      } catch {
        // 任何意外都收敛成「未找到」状态，绝不留下未处理的 rejection 或永久 pending。
        status = missingStatus()
      }
      replaceSnapshot(status)
      settled = true
      resolveReady(snapshot)
      notifyStatus(snapshot.status)
      await detectGpu()
    })()
  }

  function whenReady(timeoutMs: number = DEFAULT_READY_TIMEOUT_MS): Promise<FfmpegSnapshot> {
    // 窗口还没显示（start() 未调用）就有人要 ffmpeg 时，按需启动，避免干等超时。
    if (!started) start()
    if (settled) return Promise.resolve(snapshot)
    return new Promise<FfmpegSnapshot>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (value: FfmpegSnapshot): void => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        resolve(value)
      }
      timer = setTimeout(() => finish(snapshot), timeoutMs)
      void readyPromise.then((value) => finish(value))
    })
  }

  return {
    start,
    status: () => snapshot.status,
    tools: () => snapshot.tools,
    whenReady,
    toolsAsync: () => whenReady().then((value) => value.tools),
    ready: () => readyPromise,
    isSettled: () => settled,
    setGpu
  }
}
