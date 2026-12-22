export type Encoder = 'libx265' | 'libx264' | 'gpu_hevc' | 'gpu_h264' | 'copy'
export type GpuVendor = 'nvidia' | 'amd'
export type BitDepth = '10bit' | '8bit'
export type Speed = 'veryfast' | 'fast' | 'medium' | 'slow'
export type FpsMode = 'source' | 'half' | '25' | '30' | '50' | '60'
export type ResolutionMode = 'source' | '1080p' | '720p'
export type AudioMode = 'copy' | 'aac192' | 'aac128' | 'none'

export interface CompressParams {
  encoder: Encoder
  bit_depth: BitDepth
  crf: number
  maxrate_enabled: boolean
  maxrate_mbps: number
  speed: Speed
  fps: FpsMode
  resolution: ResolutionMode
  audio: AudioMode
  preserve_metadata: boolean
  anti_reencode: boolean
}

export interface Preset {
  id: string
  name: string
  suggest_subdir: string
  suggest_suffix: string
  params: CompressParams
  /** UI-only story copy; derived from defaults when absent. */
  shortName?: string
  badge?: string
  etaTag?: string
  summary?: string
  scene?: string
  /** 显卡模式下的用户微调结果；为空时用 GPU_PRESET_OVERRIDES 的推荐值。 */
  gpu_params?: CompressParams
}

export interface PresetFile {
  version: number
  presets: Preset[]
}

export interface MediaProbeInfo {
  path: string
  formatName: string
  duration: number
  size: number
  bitRate: number
  formatTags: Record<string, string>
  videoCodec: string
  videoProfile: string
  pixFmt: string
  width: number
  height: number
  codecTag: string
  fps: number
  fpsFractionText: string
  bitDepth: number
  colorPrimaries: string
  colorTransfer: string
  colorSpace: string
  colorRange: string
  dataStreamCount: number
  audioCount: number
  attachedPicCount: number
  isH264: boolean
  isHevc: boolean
}

export type LayerState = 'ok' | 'mismatch' | 'missing'
export interface LayerFlags {
  container: LayerState
  apple: LayerState
  fs: LayerState
}

export interface CompressItem {
  id: string
  path: string
  name: string
  size: number
  duration: number
  width: number
  height: number
  fps: number
  codec: string
  profile: string
  pixFmt: string
  bitDepth: number
  bitrate: number
  isH264: boolean
  isHevc: boolean
  hasTrashStreams: boolean
  hasAudio: boolean
  /** 首条音轨码率 kbps，未知为 0 */
  audioKbps: number
  /** 抽样试压得到的预估（MB）；key 对应当时的参数签名 */
  sampleEstMB: number
  sampleKey: string
  sampleState: 'idle' | 'running' | 'done' | 'error'
  /** 试压进度 0~100，仅 sampleState === 'running' 时有意义 */
  sampleProgress: number
  shootDate: number | null
  shootDateSource: string
  checked: boolean
  userTouched: boolean
  progress: number
  statusState: 'ready' | 'warn' | 'error' | 'ok'
  statusText: string
  outputPath: string | null
  estimatedOutMB: number
  beforeSize: number
  afterSize: number
  error: string
  dateWarning: string
}

export interface SampleEstimateResponse {
  ok: boolean
  mb: number
  stopped?: boolean
  error?: string
}

/** 抽样试压的进度推送：path 对应用户队列里的源文件，percent 为三段加权后的整体进度。 */
export interface EstimateProgressEvent {
  path: string
  percent: number
}

export interface RecoveryItem {
  id: string
  path: string
  display: string
  mode: 'A' | 'B'
  targetDate: number | null
  dateSource: string
  action: 'none' | 'sync' | 'remux' | 'invalid'
  needsRemux: boolean
  checked: boolean
  status: string
  warning: string
  sourcePath: string
  sourceDisplay: string
  sourceDate: number | null
  sourceDateSource: string
  sourceCandidates: string[]
  matchMethod: string
  ambiguous: boolean
  manual: boolean
  layers: LayerFlags
  innerDate: number | null
  innerDateSource: string
  filenameDate: number | null
  fsCreation: number | null
  fsModified: number | null
  progress: number
  elapsed: number
  beforeSize: number
  afterSize: number
  error: string
  detail: string
}

export interface CompressJob {
  itemId: string
  src: string
  dst: string
  date: number | null
}

/** 文件系统时间（拍摄日期第三层）同步结果摘要；ok=false 时界面必须显式提示。 */
export interface TimeSyncSummary {
  ok: boolean
  error: string
}

export interface CompressProgressEvent {
  itemId: string
  percent: number
  overallPercent: number
  index: number
  total: number
  phase: 'start' | 'progress' | 'done' | 'error' | 'stopped'
  name: string
  beforeSize?: number
  afterSize?: number
  error?: string
  /** 系统创建/修改时间同步结果；仅在 done/error 且有结果时携带。 */
  timeSync?: TimeSyncSummary
}

export interface RecoveryProgressEvent {
  itemId: string
  percent: number
  overallPercent: number
  index: number
  total: number
  phase: 'start' | 'progress' | 'done' | 'error' | 'stopped'
  name: string
  remuxed?: boolean
  elapsed?: number
  error?: string
  /** 系统创建/修改时间同步结果；ok=false 表示日期恢复未真正完成。 */
  timeSync?: TimeSyncSummary
}

export interface FfmpegStatus {
  ready: boolean
  ffmpegPath: string
  ffprobePath: string
  version: string
  has10BitX265: boolean
  source: 'bundled' | 'path' | 'missing'
  message: string
  /**
   * 是否仍在后台校验版本 / 10bit 能力。
   * 窗口先出来时状态是「初步可用」（只做了文件存在检查），此时 pending=true，
   * 探测完成后主进程会推送 pending=false 的最终状态。
   */
  pending: boolean
  /** 显卡编码检测结果；null 表示仍在检测中。 */
  gpu: GpuInfo | null
}

export interface GpuInfo {
  vendor: GpuVendor | null
  hevc: boolean
  hevc10: boolean
  h264: boolean
  label: string
}

export interface AppSettings {
  outputMode: 'source' | 'custom'
  customDir: string
  subdir: string
  suffix: string
  includeSubdir: boolean
  openFolder: boolean
  preferFilename: boolean
  lastManualDate: string
  /** 渲染进程的「CPU / 显卡」选择，下次启动保持。 */
  accel: 'cpu' | 'gpu'
  /**
   * 禁止覆盖原文件（默认开）。开启时同名输出自动改名，绝不覆盖；
   * 关闭后若输出路径正好是原片本身，压片前会二次确认。
   */
  protectOriginal: boolean
}

export interface StartupState {
  presets: Preset[]
  settings: AppSettings
  ffmpeg: FfmpegStatus
  platform: string
  version: string
}

export interface ScanResult {
  paths: string[]
  added: number
  skippedLrf: number
  skippedOther: number
  skippedDuplicate: number
}

export interface StartCompressResult {
  ok: boolean
  error?: string
  total?: number
}

export interface RecoveryScanRequest {
  mode: 'A' | 'B'
  paths: string[]
  sourceDir?: string
  outputDir?: string
  recursive?: boolean
  preferFilename?: boolean
}

export interface RecoveryScanResult {
  items: RecoveryItem[]
  skippedLrf: number
  error?: string
}

export interface StartRecoveryResult {
  ok: boolean
  error?: string
  total?: number
}

export interface OpenFolderRequest {
  dir: string
  revealPath?: string
}

export interface ManualDatePayload {
  itemId: string
  mode: 'A' | 'B'
  target: number
}

export interface SourcePickPayload {
  itemId: string
  mode: 'B'
  sourcePath: string
}

export interface SourceCandidate {
  path: string
  name: string
  date: number | null
  dateSource: string
}

export interface CompressStartPayload {
  items: Array<{ id: string; path: string; date: number | null; name: string }>
  params: CompressParams
  settings: Pick<
    AppSettings,
    'outputMode' | 'customDir' | 'subdir' | 'suffix' | 'openFolder' | 'protectOriginal'
  >
}

export interface CompressFinishedPayload {
  ok: number
  fail: number
  stopped: boolean
  total: number
  outputDirs: string[]
  firstOutput: string
  errors: string[]
  /** 成品已落地但文件系统拍摄日期同步失败的逐条警告（也会计入 fail）。 */
  dateWarnings?: string[]
}

export interface RecoveryFinishedPayload {
  ok: number
  fail: number
  stopped: boolean
  total: number
  errors: string[]
  /** 容器日期已写入但系统时间同步失败的逐条警告（也会计入 fail）。 */
  dateWarnings?: string[]
}

/** 无损裁剪的入点吸附方向：prev = 向前找关键帧（保留更多画面），next = 向后找（丢掉入点前画面）。 */
export type TrimSnap = 'prev' | 'next'

export interface TrimStartPayload {
  src: string
  startSec: number
  endSec: number
  snap: TrimSnap
  /** 自定义输出目录；省略时为原片同级的 `_裁剪` */
  outDir?: string
  /** 裁剪后按「模式 A」恢复拍摄日期；一期默认关，界面后续接入 */
  restoreDate?: boolean
}

export interface TrimStartResult {
  ok: boolean
  error?: string
  /** 已经定好的输出路径（去重后的最终名） */
  outPath?: string
}

export interface TrimProgressEvent {
  src: string
  name: string
  percent: number
  phase: 'start' | 'progress' | 'done' | 'error' | 'stopped'
  error?: string
}

export interface TrimFinishedPayload {
  ok: boolean
  stopped: boolean
  error: string
  src: string
  name: string
  outPath: string
  beforeSize: number
  afterSize: number
  /** 用户请求的入点 */
  requestedStartSec: number
  /** 吸附后的实际入点 */
  startSec: number
  endSec: number
  /** ffprobe 读到的成品时长 */
  outputDurationSec: number
  /** 成品首个视频包的 pts；≥ 0 才算干净 */
  firstPtsSec: number | null
  dateRestored: boolean
  elapsed: number
}

export interface TrimKeyframesResult {
  src: string
  duration: number
  /** 主视频轨的关键帧时间点（秒，升序） */
  keyframes: number[]
  error?: string
}
