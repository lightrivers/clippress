import type {
  AppSettings,
  CompressParams,
  SampleEstimateResponse,
  EstimateProgressEvent,
  CompressFinishedPayload,
  CompressItem,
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
  StartCompressResult,
  StartRecoveryResult,
  StartupState,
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
} from './types'

export interface ClipPressApi {
  getStartupState(): Promise<StartupState>
  chooseFiles(): Promise<string[]>
  chooseFolder(): Promise<string | null>
  scanPaths(paths: string[], recursive: boolean): Promise<ScanResult>
  probeFiles(paths: string[]): Promise<CompressItem[]>
  getPathForFile(file: File): string
  /**
   * 本地绝对路径 → 自定义媒体协议 URL（`<video src>` 用）。
   * dev 与正式包统一走主进程 `clippress-media://`，支持完整 HTTP Range 与特殊字符路径。
   */
  pathToMediaURL(filePath: string, cacheBust?: number): string
  /** 保留旧别名以兼容外部调用/类型。 */
  pathToFileURL(filePath: string): string
  saveSettings(settings: Partial<AppSettings>): Promise<AppSettings>
  savePresets(presets: Preset[]): Promise<Preset[]>
  resetPresets(): Promise<Preset[]>
  startCompress(payload: CompressStartPayload): Promise<StartCompressResult>
  stopCompress(): Promise<void>
  sampleEstimate(path: string, params: CompressParams): Promise<SampleEstimateResponse>
  cancelEstimate(): Promise<void>
  onEstimateProgress(cb: (event: EstimateProgressEvent) => void): () => void
  onCompressProgress(cb: (event: CompressProgressEvent) => void): () => void
  onCompressFinished(cb: (event: CompressFinishedPayload) => void): () => void
  scanRecovery(request: RecoveryScanRequest): Promise<RecoveryScanResult>
  startRecovery(items: RecoveryItem[], mode: 'A' | 'B'): Promise<StartRecoveryResult>
  stopRecovery(): Promise<void>
  onRecoveryProgress(cb: (event: RecoveryProgressEvent) => void): () => void
  onRecoveryFinished(cb: (event: RecoveryFinishedPayload) => void): () => void
  listSources(dir: string, recursive: boolean): Promise<SourceCandidate[]>
  /** 无损裁剪：主视频轨关键帧（秒），界面设点用 */
  listTrimKeyframes(src: string): Promise<TrimKeyframesResult>
  startTrim(payload: TrimStartPayload): Promise<TrimStartResult>
  stopTrim(): Promise<void>
  /** 把播放器当前帧导出成原画质图片（JPG / PNG） */
  exportTrimFrame(payload: ExportFramePayload): Promise<ExportFrameResult>
  /** 把当前帧写成封面：默认另存，`inPlace: true` 时原地改写当前视频（不改名、保留拍摄日期） */
  setTrimCover(payload: SetCoverPayload): Promise<SetCoverResult>
  /** 为播放器无法直接解码的视频按需生成轻量 H.264 兼容预览文件 */
  createTrimPreview(src: string): Promise<TrimPlaybackPreviewResult>
  cancelTrimPreview(): Promise<void>
  onTrimProgress(cb: (event: TrimProgressEvent) => void): () => void
  onTrimFinished(cb: (event: TrimFinishedPayload) => void): () => void
  openOutput(request: OpenFolderRequest): Promise<void>
  revealPath(filePath: string): Promise<void>
  getFfmpegStatus(): Promise<FfmpegStatus>
  onGpuDetected(cb: (gpu: GpuInfo) => void): () => void
  /** ffmpeg 定位/能力探测完成后，主进程推送的最新状态。 */
  onFfmpegStatus(cb: (status: FfmpegStatus) => void): () => void
  /** 是否开启启动耗时诊断（设置 CLIPPRESS_STARTUP_LOG 时为 true）。 */
  startupTiming: boolean
  getPlatform(): string
  /* ---- 自绘顶栏 / 无边框窗口 ---- */
  minimizeWindow(): Promise<void>
  toggleMaximizeWindow(): Promise<void>
  closeWindow(): Promise<void>
  isWindowMaximized(): Promise<boolean>
  /** 最大化 / 还原 / 全屏状态变化。 */
  onWindowMaximized(cb: (maximized: boolean) => void): () => void
  quitApp(): Promise<void>
  toggleDevTools(): Promise<void>
}
