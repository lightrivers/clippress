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
}

export interface RecoveryFinishedPayload {
  ok: number
  fail: number
  stopped: boolean
  total: number
  errors: string[]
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
  /** 自定义输出文件名（不含扩展名）；留空保持 `<原名>_裁剪` */
  customBaseName?: string
  /** 相对原片时间轴的封面帧时间点（秒）；有效值时把这一帧无损写成成品的 attached_pic 封面 */
  coverTimeSec?: number
}

/** 导出当前帧的图片格式：JPG 有损高质量（体积小），PNG 无损。 */
export type ExportFrameFormat = 'jpg' | 'png'

export interface ExportFramePayload {
  /** 源视频绝对路径 */
  src: string
  /** 播放器当前时间点（秒），主进程会按片长钳位 */
  timeSec: number
  format: ExportFrameFormat
  /** 输出目录；留空为原片同级的 `_裁剪` */
  outDir?: string
  /** 自定义文件名前缀（不含扩展名）；留空用原片名 */
  customBaseName?: string
}

export interface ExportFrameResult {
  ok: boolean
  outputPath?: string
  format: ExportFrameFormat
  width?: number
  height?: number
  sizeBytes?: number
  error?: string
}

export interface SetCoverPayload {
  src: string
  /** 要写成封面的那一帧（相对原片时间轴，秒） */
  coverTimeSec: number
  /** 输出目录；留空为原片同级的 `_裁剪` */
  outDir?: string
  customBaseName?: string
  /** 默认 true：另存后按「模式 A」恢复拍摄日期 */
  restoreDate?: boolean
  /**
   * true：直接改写当前视频的封面并原地保存（不改名、不新建子目录）。
   * 默认 false，保持 1.2.8「仅设封面并另存」的行为。
   */
  inPlace?: boolean
}

export interface SetCoverResult {
  ok: boolean
  outputPath?: string
  dateRestored?: boolean
  /** 本次是否走了原地覆盖流程（成功时 outputPath 就是原视频路径） */
  inPlace?: boolean
  error?: string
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
  /** 拍摄日期前缀 `YYYYMMDD`：优先容器 creation_time，其次文件名 8 位日期，最后文件 mtime */
  creationDatePrefix?: string
  error?: string
}

export interface TrimPlaybackPreviewResult {
  ok: boolean
  previewPath: string
  cached: boolean
  stopped?: boolean
  error?: string
}
