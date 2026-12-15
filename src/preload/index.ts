import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { pathToFileURL as toFileURL } from 'node:url'
import type { ClipPressApi } from '../shared/api'
import { IPC } from '../shared/ipc'
import { buildMediaURL } from '../shared/media-url'
import type {
  AppSettings,
  CompressParams,
  SampleEstimateResponse,
  EstimateProgressEvent,
  CompressFinishedPayload,
  CompressProgressEvent,
  CompressStartPayload,
  FfmpegStatus,
  GpuInfo,
  OpenFolderRequest,
  Preset,
  RecoveryFinishedPayload,
  RecoveryItem,
  RecoveryProgressEvent,
  RecoveryScanRequest,
  RecoveryScanResult,
  ScanResult,
  SourceCandidate,
  TrimFinishedPayload,
  TrimKeyframesResult,
  TrimProgressEvent,
  TrimStartPayload,
  TrimStartResult,
  ExportFramePayload,
  ExportFrameResult,
  SetCoverPayload,
  SetCoverResult
} from '../shared/types'

const api: ClipPressApi = {
  getStartupState: () => ipcRenderer.invoke(IPC.startup),
  chooseFiles: () => ipcRenderer.invoke(IPC.chooseFiles),
  chooseFolder: () => ipcRenderer.invoke(IPC.chooseFolder),
  scanPaths: (paths: string[], recursive: boolean): Promise<ScanResult> =>
    ipcRenderer.invoke(IPC.scanPaths, paths, recursive),
  probeFiles: (paths: string[]) => ipcRenderer.invoke(IPC.probeFiles, paths),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  // 裁剪页统一走主进程自定义协议 clippress-media://（dev 与正式包一致，带完整 Range 支持），不改 webSecurity。
  pathToMediaURL: (filePath: string, cacheBust?: number) => buildMediaURL(filePath, cacheBust),
  pathToFileURL: (filePath: string) => toFileURL(String(filePath ?? '')).href,
  saveSettings: (settings: Partial<AppSettings>) =>
    ipcRenderer.invoke(IPC.saveSettings, settings),
  savePresets: (presets: Preset[]) => ipcRenderer.invoke(IPC.savePreset, presets),
  resetPresets: () => ipcRenderer.invoke(IPC.resetPresets),
  startCompress: (payload: CompressStartPayload) =>
    ipcRenderer.invoke(IPC.startCompress, payload),
  stopCompress: () => ipcRenderer.invoke(IPC.stopCompress),
  sampleEstimate: (filePath: string, params: CompressParams): Promise<SampleEstimateResponse> =>
    ipcRenderer.invoke(IPC.sampleEstimate, filePath, params),
  cancelEstimate: () => ipcRenderer.invoke(IPC.cancelEstimate),
  onEstimateProgress: (cb: (event: EstimateProgressEvent) => void) => {
    const listener = (_: unknown, event: EstimateProgressEvent): void => cb(event)
    ipcRenderer.on(IPC.estimateProgress, listener)
    return () => ipcRenderer.removeListener(IPC.estimateProgress, listener)
  },
  onCompressProgress: (cb: (event: CompressProgressEvent) => void) => {
    const listener = (_: unknown, event: CompressProgressEvent): void => cb(event)
    ipcRenderer.on(IPC.compressProgress, listener)
    return () => ipcRenderer.removeListener(IPC.compressProgress, listener)
  },
  onCompressFinished: (cb: (event: CompressFinishedPayload) => void) => {
    const listener = (_: unknown, event: CompressFinishedPayload): void => cb(event)
    ipcRenderer.on(IPC.compressFinished, listener)
    return () => ipcRenderer.removeListener(IPC.compressFinished, listener)
  },
  scanRecovery: (request: RecoveryScanRequest): Promise<RecoveryScanResult> =>
    ipcRenderer.invoke(IPC.scanRecovery, request),
  startRecovery: (items: RecoveryItem[], mode: 'A' | 'B') =>
    ipcRenderer.invoke(IPC.startRecovery, items, mode),
  stopRecovery: () => ipcRenderer.invoke(IPC.stopRecovery),
  onRecoveryProgress: (cb: (event: RecoveryProgressEvent) => void) => {
    const listener = (_: unknown, event: RecoveryProgressEvent): void => cb(event)
    ipcRenderer.on(IPC.recoveryProgress, listener)
    return () => ipcRenderer.removeListener(IPC.recoveryProgress, listener)
  },
  onRecoveryFinished: (cb: (event: RecoveryFinishedPayload) => void) => {
    const listener = (_: unknown, event: RecoveryFinishedPayload): void => cb(event)
    ipcRenderer.on(IPC.recoveryFinished, listener)
    return () => ipcRenderer.removeListener(IPC.recoveryFinished, listener)
  },
  listSources: (dir: string, recursive: boolean): Promise<SourceCandidate[]> =>
    ipcRenderer.invoke(IPC.listSources, dir, recursive),
  listTrimKeyframes: (src: string): Promise<TrimKeyframesResult> =>
    ipcRenderer.invoke(IPC.trimKeyframes, src),
  startTrim: (payload: TrimStartPayload): Promise<TrimStartResult> =>
    ipcRenderer.invoke(IPC.startTrim, payload),
  stopTrim: () => ipcRenderer.invoke(IPC.stopTrim),
  exportTrimFrame: (payload: ExportFramePayload): Promise<ExportFrameResult> =>
    ipcRenderer.invoke(IPC.exportTrimFrame, payload),
  setTrimCover: (payload: SetCoverPayload): Promise<SetCoverResult> =>
    ipcRenderer.invoke(IPC.setTrimCover, payload),
  createTrimPreview: (src: string) => ipcRenderer.invoke(IPC.createTrimPreview, src),
  cancelTrimPreview: () => ipcRenderer.invoke(IPC.cancelTrimPreview),
  onTrimProgress: (cb: (event: TrimProgressEvent) => void) => {
    const listener = (_: unknown, event: TrimProgressEvent): void => cb(event)
    ipcRenderer.on(IPC.trimProgress, listener)
    return () => ipcRenderer.removeListener(IPC.trimProgress, listener)
  },
  onTrimFinished: (cb: (event: TrimFinishedPayload) => void) => {
    const listener = (_: unknown, event: TrimFinishedPayload): void => cb(event)
    ipcRenderer.on(IPC.trimFinished, listener)
    return () => ipcRenderer.removeListener(IPC.trimFinished, listener)
  },
  openOutput: (request: OpenFolderRequest) => ipcRenderer.invoke(IPC.openOutput, request),
  revealPath: (filePath: string) => ipcRenderer.invoke(IPC.revealPath, filePath),
  getFfmpegStatus: () => ipcRenderer.invoke(IPC.startup).then((s) => s.ffmpeg),
  onGpuDetected: (cb: (gpu: GpuInfo) => void) => {
    const listener = (_: unknown, gpu: GpuInfo): void => cb(gpu)
    ipcRenderer.on(IPC.gpuDetected, listener)
    return () => ipcRenderer.removeListener(IPC.gpuDetected, listener)
  },
  onFfmpegStatus: (cb: (status: FfmpegStatus) => void) => {
    const listener = (_: unknown, status: FfmpegStatus): void => cb(status)
    ipcRenderer.on(IPC.ffmpegStatus, listener)
    return () => ipcRenderer.removeListener(IPC.ffmpegStatus, listener)
  },
  startupTiming: Boolean(process.env['CLIPPRESS_STARTUP_LOG']),
  getPlatform: () => process.platform,
  minimizeWindow: () => ipcRenderer.invoke(IPC.windowMinimize),
  toggleMaximizeWindow: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
  closeWindow: () => ipcRenderer.invoke(IPC.windowClose),
  isWindowMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized),
  onWindowMaximized: (cb: (maximized: boolean) => void) => {
    const listener = (_: unknown, maximized: boolean): void => cb(Boolean(maximized))
    ipcRenderer.on(IPC.windowMaximized, listener)
    return () => ipcRenderer.removeListener(IPC.windowMaximized, listener)
  },
  quitApp: () => ipcRenderer.invoke(IPC.appQuit),
  toggleDevTools: () => ipcRenderer.invoke(IPC.appToggleDevTools)
}

contextBridge.exposeInMainWorld('clippress', api)
