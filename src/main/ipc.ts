import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type {
  AppSettings,
  CompressFinishedPayload,
  CompressItem,
  CompressProgressEvent,
  CompressStartPayload,
  CompressParams,
  GpuInfo,
  OpenFolderRequest,
  Preset,
  RecoveryFinishedPayload,
  RecoveryItem,
  RecoveryProgressEvent,
  RecoveryScanRequest,
  RecoveryScanResult,
  SampleEstimateResponse,
  ScanResult,
  SourceCandidate,
  StartCompressResult,
  StartRecoveryResult,
  TrimFinishedPayload,
  TrimKeyframesResult,
  TrimProgressEvent,
  TrimStartPayload,
  TrimStartResult,
  ExportFramePayload,
  ExportFrameResult,
  SetCoverPayload,
  SetCoverResult,
  TrimPlaybackPreviewResult
} from '../shared/types'
import { IPC } from '../shared/ipc'
import type { ToolPaths } from '../core/tools'
import type { FfmpegStatus } from '../shared/types'
import { commandBlockReason, type FfmpegSnapshot } from './ffmpeg-runtime'
import { compressFile } from '../core/compress'
import { sampleEstimate } from '../core/estimate'
import {
  analyzeModeAFile,
  iterVideoFiles,
  recoverAItem,
  recoverBItem,
  scanModeB,
  strictSourceDate
} from '../core/recovery'
import { probeMedia } from '../core/probe'
import { listKeyframes } from '../core/keyframes'
import { buildTrimOutputPath, mainVideoStreamIndex, trimFile } from '../core/trim'
import { exportVideoFrame, setVideoCover } from '../core/trim-frame'
import { createTrimPreview } from '../core/trim-preview'
import { modeADateRestore } from '../core/trim-date'
import { creationDatePrefix, directorySourceDate, formatShanghai } from '../core/dates'
import {
  buildDestination,
  normalizeParams,
  RECOVER_EXTS,
  SOURCE_EXTS
} from '../core/presets'
import { fileTimes, notifyShellFileUpdated } from './file-times'
import type { Store } from './store'

interface Context {
  win: BrowserWindow
  store: Store
  /**
   * 延迟解析的 ffmpeg 路径：窗口刚创建时 ffmpeg 还在后台探测，
   * 所有需要真正调用 ffmpeg/ffprobe 的 handler 内部 `await` 它（最多等 10 秒）。
   */
  tools: () => Promise<ToolPaths>
  /** 当前 ffmpeg 状态快照；窗口刚出来时可能仍是 pending 的初步状态。 */
  ffmpeg: () => FfmpegStatus
  /** 等 ffmpeg 探测结束（或超时）后的最新快照；危险操作必须先过这一关。 */
  whenFfmpegReady: (timeoutMs?: number) => Promise<FfmpegSnapshot>
}

let ctx: Context | null = null
let compressAbort: AbortController | null = null
let recoveryAbort: AbortController | null = null
let sampleAbort: AbortController | null = null
let trimAbort: AbortController | null = null
let trimPreviewAbort: AbortController | null = null

function send(channel: string, payload: unknown): void {
  if (ctx && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, payload)
}

function hashPath(filePath: string): string {
  let h = 2166136261
  for (let i = 0; i < filePath.length; i++) {
    h ^= filePath.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function countLrf(root: string, recursive: boolean): number {
  let total = 0
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory() && recursive) walk(full)
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.lrf') total += 1
    }
  }
  walk(root)
  return total
}

function scanInputs(inputs: string[], recursive: boolean): ScanResult {
  const paths: string[] = []
  const seen = new Set<string>()
  let skippedLrf = 0
  let skippedOther = 0
  let skippedDuplicate = 0

  const addFile = (filePath: string): void => {
    const ext = path.extname(filePath).toLowerCase()
    if (ext === '.lrf') {
      skippedLrf += 1
      return
    }
    if (!SOURCE_EXTS.has(ext)) {
      skippedOther += 1
      return
    }
    const key = path.normalize(filePath).toLowerCase()
    if (seen.has(key)) {
      skippedDuplicate += 1
      return
    }
    seen.add(key)
    paths.push(path.resolve(filePath))
  }

  for (const raw of inputs) {
    const abs = path.resolve(raw)
    if (!fs.existsSync(abs)) {
      skippedOther += 1
      continue
    }
    const st = fs.statSync(abs)
    if (st.isDirectory()) {
      const before = skippedLrf
      for (const file of iterVideoFiles(abs, recursive, SOURCE_EXTS)) addFile(file)
      skippedLrf = before + countLrf(abs, recursive)
      // Count .LRF literally as ignored cache, not "other".
      skippedOther = Math.max(0, skippedOther)
    } else {
      addFile(abs)
    }
  }
  return { paths, added: paths.length, skippedLrf, skippedOther, skippedDuplicate }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}

async function probeToItem(filePath: string, tools: ToolPaths): Promise<CompressItem> {
  const id = `C_${hashPath(filePath)}`
  const base: CompressItem = {
    id,
    path: filePath,
    name: path.basename(filePath),
    size: 0,
    duration: 0,
    width: 0,
    height: 0,
    fps: 0,
    codec: '',
    profile: '',
    pixFmt: '',
    bitDepth: 8,
    bitrate: 0,
    isH264: false,
    isHevc: false,
    hasTrashStreams: false,
    hasAudio: false,
    audioKbps: 0,
    sampleEstMB: 0,
    sampleKey: '',
    sampleState: 'idle',
    sampleProgress: 0,
    shootDate: null,
    shootDateSource: '',
    checked: true,
    userTouched: false,
    progress: 0,
    statusState: 'ready',
    statusText: '就绪 · 压制并同步拍摄日期',
    outputPath: null,
    estimatedOutMB: 0,
    beforeSize: 0,
    afterSize: 0,
    error: '',
    dateWarning: ''
  }
  try {
    const probe = await probeMedia(filePath, tools)
    let dateInfo
    try {
      dateInfo = directorySourceDate(probe, filePath)
    } catch {
      dateInfo = null
    }
    return {
      ...base,
      size: probe.size,
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      fps: probe.fpsValue,
      codec: probe.videoCodec,
      profile: probe.videoProfile,
      pixFmt: probe.pixFmt,
      bitDepth: probe.bitDepth,
      bitrate: probe.bitRate / 1_000_000,
      isH264: probe.isH264,
      isHevc: probe.isHevc,
      hasTrashStreams: probe.dataStreamCount > 0 || probe.attachedPicCount > 0,
      hasAudio: probe.audios.length > 0,
      audioKbps: Math.round(probe.audioBitRate / 1000),
      shootDate: dateInfo?.epochMs ?? null,
      shootDateSource: dateInfo?.source ?? '未识别',
      beforeSize: probe.size,
      statusText: probe.isHevc ? '就绪 · 压制并同步拍摄日期' : '就绪 · 将按预设转码'
    }
  } catch (err) {
    return {
      ...base,
      checked: false,
      statusState: 'error',
      statusText: `探测失败：${(err as Error).message}`,
      error: (err as Error).message
    }
  }
}

export function registerIpc(context: Context): void {
  ctx = context
  const win = context.win
  // macOS 关闭窗口再点 Dock 图标会重新创建窗口；先移除旧 handler 避免重复注册。
  for (const channel of Object.values(IPC)) ipcMain.removeHandler(channel)

  ipcMain.handle(IPC.startup, async () => ({
    presets: context.store.getPresets(),
    settings: context.store.getSettings(),
    ffmpeg: context.ffmpeg(),
    platform: process.platform,
    version: app.getVersion()
  }))

  ipcMain.handle(IPC.chooseFiles, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '选择视频文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '视频文件',
          extensions: [
            'mp4', 'mov', 'm4v', 'mkv', 'avi', 'mts', 'm2ts',
            'ts', '3gp', '3g2', 'wmv', 'webm', 'flv'
          ]
        },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle(IPC.chooseFolder, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '选择文件夹',
      properties: ['openDirectory']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.scanPaths, async (_event, paths: string[], recursive: boolean) => {
    return scanInputs(paths, recursive)
  })

  ipcMain.handle(IPC.probeFiles, async (_event, paths: string[]) => {
    const tools = await context.tools()
    return mapLimit(paths, 4, (p) => probeToItem(p, tools))
  })

  ipcMain.handle(IPC.saveSettings, async (_event, patch: Partial<AppSettings>) => {
    return context.store.saveSettings(patch)
  })

  ipcMain.handle(IPC.getSettings, async () => context.store.getSettings())

  ipcMain.handle(IPC.getPresets, async () => context.store.getPresets())

  ipcMain.handle(IPC.savePreset, async (_event, presets: Preset[]) => {
    return context.store.savePresets(presets)
  })

  ipcMain.handle(IPC.resetPresets, async () => context.store.resetPresets())

  ipcMain.handle(IPC.sampleEstimate, async (_event, filePath: string, raw: CompressParams): Promise<SampleEstimateResponse> => {
    if (compressAbort || recoveryAbort) return { ok: false, mb: 0, stopped: true }
    // 试压会真的跑 ffmpeg：先等定位/探测结束，未就绪就拦截。
    const snapshot = await context.whenFfmpegReady()
    const blocked = commandBlockReason(snapshot.status)
    if (blocked) return { ok: false, mb: 0, error: blocked }
    sampleAbort?.abort()
    const abort = new AbortController()
    sampleAbort = abort
    try {
      return await sampleEstimate({
        src: filePath,
        params: raw,
        tools: snapshot.tools,
        signal: abort.signal,
        onProgress: (percent) => send(IPC.estimateProgress, { path: filePath, percent })
      })
    } catch (err) {
      return { ok: false, mb: 0, error: (err as Error).message }
    } finally {
      if (sampleAbort === abort) sampleAbort = null
    }
  })

  ipcMain.handle(IPC.cancelEstimate, async () => {
    sampleAbort?.abort()
    sampleAbort = null
  })

  ipcMain.handle(IPC.startCompress, async (_event, payload: CompressStartPayload): Promise<StartCompressResult> => {
    if (compressAbort) return { ok: false, error: '已有压制任务正在运行' }
    sampleAbort?.abort()
    sampleAbort = null
    if (!payload.items.length) return { ok: false, error: '没有勾选的文件' }
    // 安全门：tools 未就绪时绝不开始压制。等探测结束（通常 <1 秒），仍未就绪就明确拦截。
    const snapshot = await context.whenFfmpegReady()
    const blocked = commandBlockReason(snapshot.status)
    if (blocked) return { ok: false, error: blocked }
    const params: CompressParams = normalizeParams(payload.params)
    const reserved = new Set<string>()
    const jobs: Array<{ id: string; src: string; dst: string; date: number | null; name: string }> = []
    try {
      for (const item of payload.items) {
        const dst = buildDestination({
          src: item.path,
          suffix: payload.settings.suffix,
          outMode: payload.settings.outputMode,
          customDir: payload.settings.customDir,
          subdir: payload.settings.subdir,
          reserved,
          protectOriginal: payload.settings.protectOriginal !== false
        })
        jobs.push({ id: item.id, src: item.path, dst, date: item.date, name: item.name })
        await fsp.mkdir(path.dirname(dst), { recursive: true })
      }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }

    compressAbort = new AbortController()
    const total = jobs.length
    let ok = 0
    let fail = 0
    let stopped = false
    const outputDirs = new Set<string>()
    const errors: string[] = []
    let firstOutput = ''
    const controller = compressAbort

    void (async () => {
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]
        if (controller.signal.aborted) {
          stopped = true
          break
        }
        const startEvent: CompressProgressEvent = {
          itemId: job.id,
          percent: 0,
          overallPercent: Math.round((i / total) * 1000) / 10,
          index: i + 1,
          total,
          phase: 'start',
          name: job.name
        }
        send(IPC.compressProgress, startEvent)
        const result = await compressFile({
          src: job.src,
          dst: job.dst,
          params,
          dateMs: job.date,
          allowReplaceSource: path.resolve(job.src).toLowerCase() === path.resolve(job.dst).toLowerCase(),
          signal: controller.signal,
          tools: snapshot.tools,
          fileTimes,
          onProgress: (pct) => {
            send(IPC.compressProgress, {
              itemId: job.id,
              percent: pct,
              overallPercent: Math.round(((i + pct / 100) / total) * 1000) / 10,
              index: i + 1,
              total,
              phase: 'progress',
              name: job.name
            } satisfies CompressProgressEvent)
          }
        })
        if (result.ok) {
          ok += 1
          firstOutput ||= result.dst
          outputDirs.add(path.dirname(result.dst))
        } else {
          fail += 1
          if (result.error && result.error !== '已停止') errors.push(`${job.name}：${result.error}`)
        }
        send(IPC.compressProgress, {
          itemId: job.id,
          percent: result.ok ? 100 : 0,
          overallPercent: Math.round(((i + 1) / total) * 1000) / 10,
          index: i + 1,
          total,
          phase: controller.signal.aborted ? 'stopped' : result.ok ? 'done' : 'error',
          name: job.name,
          beforeSize: result.beforeSize,
          afterSize: result.afterSize,
          error: result.error
        } satisfies CompressProgressEvent)
        if (controller.signal.aborted) {
          stopped = true
          break
        }
      }
      compressAbort = null
      const finished: CompressFinishedPayload = {
        ok,
        fail,
        stopped,
        total,
        outputDirs: [...outputDirs],
        firstOutput,
        errors
      }
      if (!stopped && payload.settings.openFolder && firstOutput) {
        try {
          shell.showItemInFolder(firstOutput)
        } catch {
          try {
            await shell.openPath(path.dirname(firstOutput))
          } catch {
            /* ignore */
          }
        }
      }
      send(IPC.compressFinished, finished)
    })()

    return { ok: true, total }
  })

  ipcMain.handle(IPC.stopCompress, async () => {
    compressAbort?.abort()
    return undefined
  })

  ipcMain.handle(IPC.scanRecovery, async (_event, request: RecoveryScanRequest): Promise<RecoveryScanResult> => {
    if (recoveryAbort) return { items: [], skippedLrf: 0, error: '已有恢复任务正在运行' }
    const tools = await context.tools()
    try {
      if (request.mode === 'A') {
        const valid: string[] = []
        let skippedLrf = 0
        for (const p of request.paths) {
          const ext = path.extname(p).toLowerCase()
          if (ext === '.lrf') skippedLrf += 1
          else if (RECOVER_EXTS.has(ext)) valid.push(p)
        }
        const items = await mapLimit(valid, 3, (p) =>
          analyzeModeAFile({
            filePath: p,
            preferFilenameIfEqual: request.preferFilename !== false,
            tools
          })
        )
        return { items, skippedLrf }
      }
      if (!request.sourceDir || !request.outputDir) {
        return { items: [], skippedLrf: 0, error: '模式 B 需要同时选择原片目录与成品目录' }
      }
      const items = await scanModeB({
        originalDir: request.sourceDir,
        outputDir: request.outputDir,
        recursive: request.recursive !== false,
        tools
      })
      return { items, skippedLrf: 0 }
    } catch (err) {
      return { items: [], skippedLrf: 0, error: (err as Error).message }
    }
  })

  ipcMain.handle(IPC.startRecovery, async (_event, items: RecoveryItem[], mode: 'A' | 'B'): Promise<StartRecoveryResult> => {
    if (recoveryAbort) return { ok: false, error: '已有恢复任务正在运行' }
    if (!items.length) return { ok: false, error: '没有可恢复的条目' }
    // 需要 remux 的条目必须等 ffmpeg 就绪；只同步系统时间的条目不需要 ffmpeg。
    const snapshot = await context.whenFfmpegReady()
    const needsFfmpeg = items.some((item) => item.needsRemux || item.action === 'remux')
    const blocked = commandBlockReason(snapshot.status)
    if (needsFfmpeg && blocked) return { ok: false, error: blocked }
    recoveryAbort = new AbortController()
    const controller = recoveryAbort
    const total = items.length
    let ok = 0
    let fail = 0
    let stopped = false
    const errors: string[] = []

    void (async () => {
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (controller.signal.aborted) {
          stopped = true
          break
        }
        send(IPC.recoveryProgress, {
          itemId: item.id,
          percent: 0,
          overallPercent: Math.round((i / total) * 1000) / 10,
          index: i + 1,
          total,
          phase: 'start',
          name: item.display || path.basename(item.path)
        } satisfies RecoveryProgressEvent)
        const result =
          mode === 'A'
            ? await recoverAItem(item, {
                signal: controller.signal,
                tools: snapshot.tools,
                fileTimes,
                onProgress: (pct) =>
                  send(IPC.recoveryProgress, {
                    itemId: item.id,
                    percent: pct,
                    overallPercent: Math.round(((i + pct / 100) / total) * 1000) / 10,
                    index: i + 1,
                    total,
                    phase: 'progress',
                    name: item.display || path.basename(item.path)
                  } satisfies RecoveryProgressEvent)
              })
            : await recoverBItem(item, {
                signal: controller.signal,
                tools: snapshot.tools,
                fileTimes,
                onProgress: (pct) =>
                  send(IPC.recoveryProgress, {
                    itemId: item.id,
                    percent: pct,
                    overallPercent: Math.round(((i + pct / 100) / total) * 1000) / 10,
                    index: i + 1,
                    total,
                    phase: 'progress',
                    name: item.display || path.basename(item.path)
                  } satisfies RecoveryProgressEvent)
              })
        if (result.ok) ok += 1
        else {
          fail += 1
          if (result.error && result.error !== '已停止') {
            errors.push(`${item.display || path.basename(item.path)}：${result.error}`)
          }
        }
        send(IPC.recoveryProgress, {
          itemId: item.id,
          percent: result.ok ? 100 : 0,
          overallPercent: Math.round(((i + 1) / total) * 1000) / 10,
          index: i + 1,
          total,
          phase: controller.signal.aborted ? 'stopped' : result.ok ? 'done' : 'error',
          name: item.display || path.basename(item.path),
          remuxed: result.remuxed,
          elapsed: result.elapsed,
          error: result.error
        } satisfies RecoveryProgressEvent)
        if (controller.signal.aborted) {
          stopped = true
          break
        }
      }
      recoveryAbort = null
      send(IPC.recoveryFinished, {
        ok,
        fail,
        stopped,
        total,
        errors
      } satisfies RecoveryFinishedPayload)
    })()

    return { ok: true, total }
  })

  ipcMain.handle(IPC.stopRecovery, async () => {
    recoveryAbort?.abort()
    return undefined
  })

  // ---- 无损裁剪（一期只有引擎 + IPC，界面由后续交付物实现） ----

  ipcMain.handle(IPC.trimKeyframes, async (_event, src: string): Promise<TrimKeyframesResult> => {
    const filePath = String(src ?? '')
    if (!filePath) return { src: '', duration: 0, keyframes: [], error: '没有指定文件' }
    const snapshot = await context.whenFfmpegReady()
    const blocked = commandBlockReason(snapshot.status)
    if (blocked) {
      return { src: filePath, duration: 0, keyframes: [], error: blocked }
    }
    try {
      const probe = await probeMedia(filePath, snapshot.tools)
      if (!probe.video) {
        return { src: probe.path, duration: probe.duration, keyframes: [], error: '文件没有视频流' }
      }
      const keyframes = await listKeyframes(probe.path, snapshot.tools, {
        streamIndex: mainVideoStreamIndex(probe)
      })
      return {
        src: probe.path,
        duration: probe.duration,
        keyframes: keyframes.map((kf) => kf.timeSec),
        // 输出文件名区块的「+ 20261128_」胶囊：容器日期 → 文件名日期 → mtime
        creationDatePrefix: creationDatePrefix(probe, probe.path)
      }
    } catch (err) {
      return { src: filePath, duration: 0, keyframes: [], error: (err as Error).message }
    }
  })

  ipcMain.handle(IPC.startTrim, async (_event, payload: TrimStartPayload): Promise<TrimStartResult> => {
    if (trimAbort) return { ok: false, error: '已有裁剪任务正在运行' }
    if (compressAbort || recoveryAbort || sampleAbort) {
      return { ok: false, error: '压片/恢复/试压任务正在运行，请等它结束后再裁剪' }
    }
    const snapshot = await context.whenFfmpegReady()
    const blocked = commandBlockReason(snapshot.status)
    if (blocked) return { ok: false, error: blocked }
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: '裁剪参数不合法' }
    }
    const src = String(payload.src ?? '')
    if (!src.trim()) return { ok: false, error: '没有指定要裁剪的文件' }
    if (!Number.isFinite(payload.startSec) || !Number.isFinite(payload.endSec)) {
      return { ok: false, error: '入点/出点必须是数字' }
    }
    if (payload.snap !== 'prev' && payload.snap !== 'next') {
      return { ok: false, error: '吸附方向只能是 prev 或 next' }
    }
    if (!fs.existsSync(src)) return { ok: false, error: `文件不存在：${src}` }

    // 命令数组在主进程构造：渲染进程只给数据，这里先把最终输出名定下来（重名顺延 _2/_3）
    const reserved = new Set<string>()
    const customBaseName = String(payload.customBaseName ?? '')
    const coverTimeSec =
      typeof payload.coverTimeSec === 'number' && Number.isFinite(payload.coverTimeSec)
        ? payload.coverTimeSec
        : undefined
    let outPath: string
    try {
      outPath = buildTrimOutputPath({
        src,
        outDir: payload.outDir?.trim() ? payload.outDir : null,
        reserved,
        customBaseName
      })
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }

    const abort = new AbortController()
    trimAbort = abort
    const name = path.basename(src)
    const restoreDate = payload.restoreDate === true
    send(IPC.trimProgress, {
      src,
      name,
      percent: 0,
      phase: 'start'
    } satisfies TrimProgressEvent)

    void (async () => {
      let result
      try {
        result = await trimFile({
          src,
          startSec: payload.startSec,
          endSec: payload.endSec,
          snap: payload.snap,
          outDir: payload.outDir?.trim() ? payload.outDir : null,
          dst: outPath,
          reserved,
          customBaseName,
          coverTimeSec,
          tools: snapshot.tools,
          signal: abort.signal,
          restoreDate,
          dateRestore: restoreDate
            ? modeADateRestore({ tools: snapshot.tools, fileTimes })
            : null,
          onProgress: (percent) =>
            send(IPC.trimProgress, {
              src,
              name,
              percent,
              phase: 'progress'
            } satisfies TrimProgressEvent)
        })
      } catch (err) {
        result = {
          ok: false,
          src,
          outPath,
          error: (err as Error).message,
          requestedStartSec: payload.startSec,
          startSec: payload.startSec,
          endSec: payload.endSec,
          durationSec: 0,
          snapped: false,
          keyframeSec: null,
          keyframeCount: 0,
          beforeSize: 0,
          afterSize: 0,
          outputDurationSec: 0,
          firstPtsSec: null,
          elapsed: 0,
          dateRestore: { attempted: false, ok: false, dateMs: null, error: '' },
          command: []
        }
      }
      if (trimAbort === abort) trimAbort = null
      const phase = result.ok ? 'done' : abort.signal.aborted ? 'stopped' : 'error'
      send(IPC.trimProgress, {
        src,
        name,
        percent: result.ok ? 100 : 0,
        phase,
        ...(result.error ? { error: result.error } : {})
      } satisfies TrimProgressEvent)
      send(IPC.trimFinished, {
        ok: result.ok,
        stopped: phase === 'stopped',
        error: result.error,
        src,
        name,
        outPath: result.outPath || outPath,
        beforeSize: result.beforeSize,
        afterSize: result.afterSize,
        requestedStartSec: result.requestedStartSec,
        startSec: result.startSec,
        endSec: result.endSec,
        outputDurationSec: result.outputDurationSec,
        firstPtsSec: result.firstPtsSec,
        dateRestored: result.dateRestore.ok,
        elapsed: result.elapsed
      } satisfies TrimFinishedPayload)
    })()

    return { ok: true, outPath }
  })

  ipcMain.handle(IPC.stopTrim, async () => {
    trimAbort?.abort()
    return undefined
  })

  /**
   * 导出当前帧（JPG / PNG）。只读操作，但也要等 ffmpeg 就绪、且不能和正在跑的任务抢 ffmpeg。
   */
  ipcMain.handle(
    IPC.exportTrimFrame,
    async (_event, payload: ExportFramePayload): Promise<ExportFrameResult> => {
      const format = payload?.format === 'png' ? 'png' : 'jpg'
      if (!payload || typeof payload !== 'object') {
        return { ok: false, format, error: '导出参数不合法' }
      }
      if (trimAbort || compressAbort || recoveryAbort) {
        return { ok: false, format, error: '正在压片 / 裁剪 / 恢复，等任务结束后再导出当前帧' }
      }
      const src = String(payload.src ?? '')
      if (!src.trim()) return { ok: false, format, error: '没有指定要导出的视频' }
      if (!Number.isFinite(payload.timeSec)) {
        return { ok: false, format, error: '当前时间点不合法' }
      }
      const snapshot = await context.whenFfmpegReady()
      const blocked = commandBlockReason(snapshot.status)
      if (blocked) return { ok: false, format, error: blocked }
      try {
        return await exportVideoFrame({
          inputPath: src,
          timeSec: payload.timeSec,
          format,
          outDir: payload.outDir?.trim() ? payload.outDir : undefined,
          customBaseName: payload.customBaseName,
          tools: snapshot.tools
        })
      } catch (err) {
        return { ok: false, format, error: (err as Error).message }
      }
    }
  )

  /**
   * 设封面：默认「仅设封面并另存」（原片零覆盖）；
   * 渲染进程传 `inPlace: true` 时原地改写当前视频封面（同名、同目录、保留拍摄日期）。
   */
  ipcMain.handle(
    IPC.setTrimCover,
    async (_event, payload: SetCoverPayload): Promise<SetCoverResult> => {
      if (!payload || typeof payload !== 'object') return { ok: false, error: '封面参数不合法' }
      if (trimAbort || compressAbort || recoveryAbort) {
        return { ok: false, error: '正在压片 / 裁剪 / 恢复，等任务结束后再设封面' }
      }
      const src = String(payload.src ?? '')
      if (!src.trim()) return { ok: false, error: '没有指定要设封面的视频' }
      if (!Number.isFinite(payload.coverTimeSec)) {
        return { ok: false, error: '封面时间点不合法' }
      }
      const snapshot = await context.whenFfmpegReady()
      const blocked = commandBlockReason(snapshot.status)
      if (blocked) return { ok: false, error: blocked }
      try {
        const result = await setVideoCover({
          inputPath: src,
          coverTimeSec: payload.coverTimeSec,
          outDir: payload.outDir?.trim() ? payload.outDir : undefined,
          customBaseName: payload.customBaseName,
          restoreDate: payload.restoreDate,
          inPlace: payload.inPlace === true,
          dateRestore: modeADateRestore({ tools: snapshot.tools, fileTimes }),
          tools: snapshot.tools
        })
        // 原地覆盖后主动通知资源管理器更新这个文件：mtime 微调已能破缓存，
        // 这里再发一次 SHChangeNotify 双保险（非 Windows 为空操作，失败静默）。
        if (result.ok && payload.inPlace === true) notifyShellFileUpdated(src)
        return result
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    }
  )

  ipcMain.handle(
    IPC.createTrimPreview,
    async (_event, src: string): Promise<TrimPlaybackPreviewResult> => {
      const filePath = String(src ?? '').trim()
      if (!filePath) {
        return { ok: false, previewPath: '', cached: false, error: '没有指定要预览的视频' }
      }
      trimPreviewAbort?.abort()
      const abort = new AbortController()
      trimPreviewAbort = abort

      const snapshot = await context.whenFfmpegReady()
      const blocked = commandBlockReason(snapshot.status)
      if (blocked) {
        if (trimPreviewAbort === abort) trimPreviewAbort = null
        return { ok: false, previewPath: '', cached: false, error: blocked }
      }
      try {
        return await createTrimPreview({
          src: filePath,
          tools: snapshot.tools,
          signal: abort.signal
        })
      } catch (err) {
        return {
          ok: false,
          previewPath: '',
          cached: false,
          error: (err as Error).message
        }
      } finally {
        if (trimPreviewAbort === abort) trimPreviewAbort = null
      }
    }
  )

  ipcMain.handle(IPC.cancelTrimPreview, async () => {
    trimPreviewAbort?.abort()
    trimPreviewAbort = null
    return undefined
  })

  ipcMain.handle(IPC.listSources, async (_event, dir: string, recursive: boolean): Promise<SourceCandidate[]> => {
    const files = iterVideoFiles(dir, recursive, RECOVER_EXTS)
    const tools = await context.tools()
    return mapLimit(files, 4, async (filePath) => {
      try {
        const probe = await probeMedia(filePath, tools)
        const info = strictSourceDate(probe, filePath)
        return {
          path: filePath,
          name: path.basename(filePath),
          date: info?.epochMs ?? null,
          dateSource: info?.source ?? '无可用时间'
        }
      } catch {
        return {
          path: filePath,
          name: path.basename(filePath),
          date: null,
          dateSource: '探测失败'
        }
      }
    })
  })

  ipcMain.handle(IPC.openOutput, async (_event, request: OpenFolderRequest) => {
    if (request.revealPath && fs.existsSync(request.revealPath)) {
      shell.showItemInFolder(request.revealPath)
      return
    }
    if (request.dir && fs.existsSync(request.dir)) await shell.openPath(request.dir)
  })

  ipcMain.handle(IPC.revealPath, async (_event, filePath: string) => {
    if (fs.existsSync(filePath)) shell.showItemInFolder(filePath)
  })

  ipcMain.handle(IPC.setManualDate, async () => undefined)
  ipcMain.handle(IPC.pickSource, async () => undefined)

  /* ---- 自绘顶栏：窗口控制 ---- */
  ipcMain.handle(IPC.windowMinimize, () => {
    win.minimize()
  })
  ipcMain.handle(IPC.windowToggleMaximize, () => {
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(IPC.windowClose, () => {
    win.close()
  })
  ipcMain.handle(IPC.windowIsMaximized, () => win.isMaximized())
  ipcMain.handle(IPC.appQuit, () => {
    app.quit()
  })
  ipcMain.handle(IPC.appToggleDevTools, () => {
    win.webContents.toggleDevTools()
  })
}

export function abortAllJobs(): void {
  compressAbort?.abort()
  recoveryAbort?.abort()
  sampleAbort?.abort()
  trimAbort?.abort()
  trimPreviewAbort?.abort()
}

/**
 * 后台 ffmpeg 探测完成后调用：把最终状态推给已经打开的渲染进程
 * （窗口显示不等探测，界面状态条随后更新为真实版本 / 10bit 信息）。
 */
export function pushFfmpegStatus(status: FfmpegStatus): void {
  send(IPC.ffmpegStatus, status)
}

/** 显卡检测完成后把结果推给渲染进程（结果同时已并入 runtime 的状态快照）。 */
export function pushGpuInfo(gpu: GpuInfo): void {
  send(IPC.gpuDetected, gpu)
}

export function getFfmpegStatus(): FfmpegStatus | null {
  return ctx?.ffmpeg() ?? null
}

export function formatDateForDisplay(dateMs: number | null): string {
  return dateMs == null ? '—' : formatShanghai(dateMs)
}
