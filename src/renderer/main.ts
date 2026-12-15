import type { ClipPressApi } from '../shared/api'
import type {
  AppSettings,
  CompressItem,
  CompressParams,
  ExportFrameFormat,
  SampleEstimateResponse,
  FfmpegStatus,
  GpuInfo,
  GpuVendor,
  Preset,
  RecoveryItem,
  SourceCandidate,
  TrimFinishedPayload,
  TrimSnap
} from '../shared/types'
import {
  AUDIO_OPTIONS,
  BITDEPTH_OPTIONS,
  ENCODER_OPTIONS,
  FPS_OPTIONS,
  RES_OPTIONS,
  SPEED_OPTIONS,
  STORY_META,
  crfHint,
  dirNameOf,
  estimateOutputMB,
  fileNameOf,
  formatDurationShort,
  isRiskItem,
  normalizeParams,
  paramLine,
  presetChips,
  resolutionTag,
  wouldOverwriteSource
} from '../shared/ui-data'
import {
  gpuCodecOfEncoder,
  gpuParamsForPreset,
  gpuPresetOverride,
  gpuVendorLabel,
  isGpuEncoder
} from '../shared/gpu-profiles'
import {
  GUIDE_CARDS,
  escapeHtml,
  initHelpEngine,
  setDynamicHelp
} from './help'
import { formatThreeLayerPreview, parseSmartDateInput } from '../shared/smart-date'
import {
  clampSeconds,
  formatTimecode,
  formatTrimPlaybackError,
  frameStepSeconds,
  keyframeErrorText,
  keyframeJumpTolerance,
  nudgeSeconds,
  previewTrim,
  resolveTrimOutDir,
  snapTrimEnd,
  snapTrimStart,
  stepToKeyframe,
  TRIM_STEP_SEC,
  trimKeyAction,
  trimStartBlocker,
  type TrimGateInput,
  type TrimKeyAction,
  type TrimPreview
} from '../shared/trim-ui'

declare global {
  interface Window {
    clippress: ClipPressApi
  }
}

const api = window.clippress

/**
 * 启动耗时诊断（与主进程 startup-timing 配套）：只有设置了 CLIPPRESS_STARTUP_LOG
 * 才输出，主进程会把这里的 console 行转发进同一个日志文件。
 */
const STARTUP_TIMING = api.startupTiming
function logStartup(name: string, extra?: Record<string, unknown>): void {
  if (!STARTUP_TIMING) return
  console.log(
    `[startup] ${JSON.stringify({ name, epoch: Date.now(), perf: Math.round(performance.now()), ...extra })}`
  )
}

logStartup('renderer:module-load')

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`missing element #${id}`)
  return node as T
}

const $ = {
  presetCards: el<HTMLDivElement>('b-preset-cards'),
  curTag: el<HTMLElement>('b-cur-tag'),
  cfgChips: el<HTMLSpanElement>('b-cfg-chips'),
  compressDrop: el<HTMLDivElement>('b-compress-drop'),
  emptyState: el<HTMLDivElement>('b-empty-state'),
  addBtn: el<HTMLButtonElement>('b-add-btn'),
  emptyAdd: el<HTMLButtonElement>('b-empty-add'),
  addMenu: el<HTMLDivElement>('b-add-menu'),
  cardList: el<HTMLDivElement>('b-card-list'),
  queueCount: el<HTMLSpanElement>('b-queue-count'),
  queueActions: el<HTMLDivElement>('b-queue-actions'),
  checkAll: el<HTMLButtonElement>('b-check-all'),
  startBtn: el<HTMLButtonElement>('b-start-btn'),
  stopBtn: el<HTMLButtonElement>('b-stop-btn'),
  stopRecoverBtn: el<HTMLButtonElement>('b-stop-recover'),
  openFolder: el<HTMLInputElement>('b-open-folder'),
  includeSubdir: el<HTMLInputElement>('b-include-subdir'),
  dstSubdir: el<HTMLInputElement>('bw-subdir'),
  dstSuffix: el<HTMLInputElement>('bw-suffix'),
  outMode: el<HTMLSelectElement>('bw-outmode'),
  customRow: el<HTMLDivElement>('bw-custom-row'),
  customDir: el<HTMLInputElement>('bw-custom-dir'),
  runLabel: el<HTMLSpanElement>('b-run-label'),
  runStat: el<HTMLSpanElement>('b-run-stat'),
  runBar: el<HTMLDivElement>('b-run-bar'),
  drawer: el<HTMLElement>('b-drawer'),
  drawerMask: el<HTMLDivElement>('b-drawer-mask'),
  panelCompress: el<HTMLDivElement>('panel-compress'),
  panelRecovery: el<HTMLDivElement>('panel-recovery'),
  dockTab1: el<HTMLDivElement>('b-dock-tab1'),
  dockTab2: el<HTMLDivElement>('b-dock-tab2'),
  paneA: el<HTMLDivElement>('b-pane-a'),
  paneB: el<HTMLDivElement>('b-pane-b'),
  aList: el<HTMLDivElement>('b-a-list'),
  bList: el<HTMLDivElement>('b-b-list'),
  aEmpty: el<HTMLDivElement>('b-a-empty'),
  bEmpty: el<HTMLDivElement>('b-b-empty'),
  aClear: el<HTMLButtonElement>('b-a-clear'),
  bClear: el<HTMLButtonElement>('b-b-clear'),
  modeSummary: el<HTMLSpanElement>('b-mode-summary'),
  srcDirLabel: el<HTMLDivElement>('b-src-dir'),
  outDirLabel: el<HTMLDivElement>('b-out-dir'),
  bCount: el<HTMLSpanElement>('b-b-count'),
  preferFn: el<HTMLInputElement>('b-prefer-fn'),
  bRecursive: el<HTMLInputElement>('b-b-recursive'),
  ffmpegStatus: el<HTMLButtonElement>('b-ffmpeg-status'),
  gpuStatus: el<HTMLButtonElement>('b-gpu-status'),
  accelSeg: el<HTMLDivElement>('b-accel-seg'),
  accelCpu: el<HTMLButtonElement>('b-accel-cpu'),
  accelGpu: el<HTMLButtonElement>('b-accel-gpu'),
  dateFname: el<HTMLElement>('b-date-fname'),
  dateInput: el<HTMLInputElement>('b-dp-date'),
  hh: el<HTMLSelectElement>('b-dp-hh'),
  mm: el<HTMLSelectElement>('b-dp-mm'),
  ss: el<HTMLSelectElement>('b-dp-ss'),
  smartInput: el<HTMLInputElement>('b-dp-smart'),
  smartMsg: el<HTMLDivElement>('b-dp-smart-msg'),
  dateWarn: el<HTMLDivElement>('b-dp-warn'),
  dateOk: el<HTMLButtonElement>('b-date-ok'),
  prevUtc: el<HTMLSpanElement>('b-prev-utc'),
  prevApple: el<HTMLSpanElement>('b-prev-apple'),
  prevLocal: el<HTMLSpanElement>('b-prev-local'),
  srcFname: el<HTMLElement>('b-src-fname'),
  srcList: el<HTMLDivElement>('b-src-list'),
  particles: el<HTMLDivElement>('b-toasts'),

  /* ---- 无损裁剪页 ---- */
  panelTrim: el<HTMLDivElement>('panel-trim'),
  dockTab3: el<HTMLDivElement>('b-dock-tab3'),
  trimLayout: el<HTMLDivElement>('b-trim-layout'),
  trimStage: el<HTMLElement>('b-trim-stage'),
  trimStageEmpty: el<HTMLDivElement>('b-trim-stage-empty'),
  trimDrop: el<HTMLDivElement>('b-trim-drop'),
  trimEmpty: el<HTMLDivElement>('b-trim-empty'),
  trimList: el<HTMLDivElement>('b-trim-list'),
  trimCount: el<HTMLSpanElement>('b-trim-count'),
  trimPlayerEmpty: el<HTMLDivElement>('b-trim-player-empty'),
  trimVideo: el<HTMLVideoElement>('b-trim-video'),
  trimPlayerTag: el<HTMLSpanElement>('b-trim-player-tag'),
  trimTrack: el<HTMLDivElement>('b-trim-track'),
  trimCutLeft: el<HTMLDivElement>('b-trim-cut-left'),
  trimCutRight: el<HTMLDivElement>('b-trim-cut-right'),
  trimKeep: el<HTMLDivElement>('b-trim-range'),
  trimKfLayer: el<HTMLDivElement>('b-trim-kf-layer'),
  trimMarkIn: el<HTMLDivElement>('b-trim-mark-in'),
  trimMarkOut: el<HTMLDivElement>('b-trim-mark-out'),
  trimHead: el<HTMLDivElement>('b-trim-head'),
  trimTimeRow: el<HTMLDivElement>('b-trim-time-row'),
  trimTimeIn: el<HTMLSpanElement>('b-trim-time-in'),
  trimTimeOut: el<HTMLSpanElement>('b-trim-time-out'),
  trimPlay: el<HTMLButtonElement>('b-trim-play'),
  trimIn: el<HTMLButtonElement>('b-trim-in'),
  trimOut: el<HTMLButtonElement>('b-trim-out'),
  trimKfPrev: el<HTMLButtonElement>('b-trim-kf-prev'),
  trimKfNext: el<HTMLButtonElement>('b-trim-kf-next'),
  trimNow: el<HTMLElement>('b-trim-now'),
  trimSliceV: el<HTMLElement>('b-trim-slice-v'),
  trimHover: el<HTMLDivElement>('b-trim-hover'),
  trimRestore: el<HTMLInputElement>('b-trim-restore'),
  trimOutdir: el<HTMLInputElement>('b-trim-outdir'),
  trimAdd: el<HTMLButtonElement>('b-trim-add'),
  trimAddMenu: el<HTMLDivElement>('b-trim-add-menu'),
  trimAddFiles: el<HTMLButtonElement>('b-trim-add-files'),
  trimAddFolder: el<HTMLButtonElement>('b-trim-add-folder'),
  trimClear: el<HTMLButtonElement>('b-trim-clear'),
  trimOutdirBrowse: el<HTMLButtonElement>('b-trim-outdir-browse'),
  trimHint: el<HTMLDivElement>('b-trim-hint'),
  trimDone: el<HTMLDivElement>('b-trim-done'),
  trimDonePath: el<HTMLElement>('b-trim-done-path'),
  trimDoneClose: el<HTMLButtonElement>('b-trim-done-close'),
  trimOutName: el<HTMLInputElement>('b-trim-outname'),
  trimNameDate: el<HTMLButtonElement>('b-trim-name-date'),
  trimNameDateText: el<HTMLSpanElement>('b-trim-name-date-text'),
  trimExtBadge: el<HTMLSpanElement>('b-trim-ext-badge'),
  trimExportFrame: el<HTMLButtonElement>('b-trim-export-frame'),
  trimFrameFmt: el<HTMLDivElement>('b-trim-frame-fmt'),
  trimMarkCover: el<HTMLButtonElement>('b-trim-mark-cover'),
  trimMarkCoverText: el<HTMLSpanElement>('b-trim-mark-cover-text'),
  trimCoverClear: el<HTMLSpanElement>('b-trim-cover-clear'),
  trimSetCover: el<HTMLButtonElement>('b-trim-set-cover'),
  trimStart: el<HTMLButtonElement>('b-trim-start'),
  trimStop: el<HTMLButtonElement>('b-trim-stop')
}

interface UiState {
  presets: Preset[]
  presetIdx: number
  params: CompressParams
  outCfg: { mode: 'source' | 'custom'; dir: string; subdir: string; suffix: string }
  queue: CompressItem[]
  modeA: RecoveryItem[]
  modeB: RecoveryItem[]
  sourceDir: string
  outputDir: string
  selectedA: string
  selectedB: string
  tab: 'compress' | 'recovery' | 'trim'
  recoveryMode: 'A' | 'B'
  running: boolean
  recoveryRunning: boolean
  activeRecoveryMode: 'A' | 'B' | null
  stopRequested: boolean
  sourcePool: SourceCandidate[]
  settings: AppSettings
  ffmpeg: FfmpegStatus | null
  gpu: GpuInfo | null
  accel: 'cpu' | 'gpu'
  lastManualDate: string
  dateCtx: { mode: 'A' | 'B'; id: string } | null
}

const state: UiState = {
  presets: [],
  presetIdx: 0,
  params: normalizeParams(null),
  outCfg: { mode: 'source', dir: '', subdir: '_output', suffix: '_REC' },
  queue: [],
  modeA: [],
  modeB: [],
  sourceDir: '',
  outputDir: '',
  selectedA: '',
  selectedB: '',
  tab: 'compress',
  recoveryMode: 'A',
  running: false,
  recoveryRunning: false,
  activeRecoveryMode: null,
  stopRequested: false,
  sourcePool: [],
  settings: {
    outputMode: 'source',
    customDir: '',
    subdir: '_output',
    suffix: '_REC',
    includeSubdir: true,
    openFolder: true,
    preferFilename: true,
    lastManualDate: '',
    accel: 'cpu',
    protectOriginal: true
  },
  ffmpeg: null,
  gpu: null,
  accel: 'cpu',
  lastManualDate: '',
  dateCtx: null
}

/* ------------------------------------------------------------------ */
/* 无损裁剪页状态                                                       */
/* ------------------------------------------------------------------ */

interface TrimState {
  /** 裁剪页自己的队列：复用压制列表的卡片组件，但只单选一条 */
  queue: CompressItem[]
  selectedId: string
  /** 主视频轨的关键帧（秒，升序），由 listTrimKeyframes 拿回来 */
  keyframes: number[]
  /** 源时长（优先用 ffprobe 的值，读不到时退回 <video> 的 duration） */
  duration: number
  inSec: number
  outSec: number
  /** 正在拖动的手柄；拖动中显示原始位置，松手才吸到关键帧 */
  drag: { kind: 'in' | 'out'; rawSec: number } | null
  /** 复选框：裁剪后按模式 A 恢复拍摄日期（一期默认勾选） */
  restoreDate: boolean
  /** 自定义输出目录；空串表示默认「原片同级 _裁剪」 */
  customOutDir: string
  /** 自定义输出文件名（不含扩展名）；空串表示默认 `<原名>_裁剪` */
  customBaseName: string
  /** 当前视频的拍摄日期前缀（YYYYMMDD），拿不到时为空串（日期胶囊隐藏） */
  creationPrefix: string
  /** 导出当前帧的图片格式，默认 JPG；记在 localStorage 里跨启动保持 */
  frameFormat: ExportFrameFormat
  /** 已标记为「本次裁剪封面」的帧时间点（秒）；null 表示没标记 */
  coverMarkSec: number | null
  /** 正在导出当前帧 */
  exporting: boolean
  /** 正在把当前画面写成原视频封面（原地覆盖） */
  settingCover: boolean
  keyframesLoading: boolean
  keyframesError: string
  running: boolean
  percent: number
  finished: TrimFinishedPayload | null
  error: string
  /** 最近一次成功的成品路径（「打开输出文件夹」用） */
  lastOutPath: string
  /** 播放器加载/回退预览会话序号，防止快速切视频时过期回调覆盖当前状态 */
  playbackReqId: number
  usingPreview: boolean
  previewPath: string
  previewGenerating: boolean
}

const DEFAULT_TRIM_EMPTY_TEXT = '选中左侧一条视频，画面会出现在这里'

/** 导出格式的记忆键（localStorage）：跨启动保持上次选的 JPG / PNG。 */
const FRAME_FORMAT_KEY = 'clippress.trimFrameFormat'

const trim: TrimState = {
  queue: [],
  selectedId: '',
  keyframes: [],
  duration: 0,
  inSec: 0,
  outSec: 0,
  drag: null,
  restoreDate: true,
  customOutDir: '',
  customBaseName: '',
  creationPrefix: '',
  frameFormat: readFrameFormat(),
  coverMarkSec: null,
  exporting: false,
  settingCover: false,
  keyframesLoading: false,
  keyframesError: '',
  running: false,
  percent: 0,
  finished: null,
  error: '',
  lastOutPath: '',
  playbackReqId: 0,
  usingPreview: false,
  previewPath: '',
  previewGenerating: false
}

function currentPreset(): Preset {
  return state.presets[state.presetIdx] ?? state.presets[0]
}

function presetId(): string {
  return currentPreset()?.id ?? 'daily'
}

function gpuVendor(): GpuVendor | null {
  return state.gpu?.vendor ?? null
}

function gpuAvailable(): boolean {
  return Boolean(state.gpu?.vendor)
}

const toastTimers = new WeakMap<HTMLElement, number>()

function removeToast(node: HTMLElement): void {
  window.clearTimeout(toastTimers.get(node))
  toastTimers.delete(node)
  node.remove()
}

function toast(message: string, timeout = 3000): void {
  const wrap = $.particles
  const pills = Array.from(wrap.querySelectorAll<HTMLElement>('.toast-pill'))
  const same = pills.find((node) => node.textContent === message)
  if (same) {
    // 同文案合并：保留原节点，只重置倒计时
    window.clearTimeout(toastTimers.get(same))
    toastTimers.set(same, window.setTimeout(() => removeToast(same), timeout))
    return
  }
  // 最多同时 2 条，超出时替换最早的一条
  for (const node of pills.slice(0, Math.max(0, pills.length - 1))) removeToast(node)
  const node = document.createElement('div')
  node.className = 'toast-pill'
  node.textContent = message
  wrap.appendChild(node)
  toastTimers.set(node, window.setTimeout(() => removeToast(node), timeout))
}

function formatLocal(epochMs: number | null | undefined): string {
  if (epochMs == null || !Number.isFinite(epochMs)) return '—'
  const d = new Date(epochMs + 8 * 3600_000)
  const p = (n: number): string => (n < 10 ? `0${n}` : String(n))
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(
    d.getUTCHours()
  )}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}

function sizeMB(bytes: number): number {
  return Math.max(0, Number((bytes / (1024 * 1024)).toFixed(1)))
}

function formatMB(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

function saveSettings(patch: Partial<AppSettings>): void {
  Object.assign(state.settings, patch)
  void api.saveSettings(patch).catch(() => undefined)
}

function debounce<T extends (...args: never[]) => void>(fn: T, wait: number): T {
  let timer = 0
  return ((...args: never[]) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => fn(...args), wait)
  }) as T
}

/* ------------------------------------------------------------------ */
/* 显卡状态与 CPU / 显卡 切换                                           */
/* ------------------------------------------------------------------ */

function renderGpuStatus(): void {
  const pill = $.gpuStatus
  const text = pill.querySelector('.status-text') as HTMLSpanElement
  pill.classList.remove('is-ready', 'is-error', 'is-muted', 'is-detecting')
  const gpu = state.gpu
  if (!gpu) {
    text.textContent = '检测显卡…'
    pill.classList.add('is-detecting')
    pill.title = '正在检测显卡编码…'
    setDynamicHelp('gpu_status', {
      title: '正在检测显卡编码',
      body: '启动后会用 3 帧极小测试编码确认 AMD AMF / NVIDIA NVENC 是否可用，不读取也不修改你的视频。'
    })
    return
  }
  if (!gpu.vendor) {
    text.textContent = '仅 CPU'
    pill.classList.add('is-muted')
    pill.title = '未检测到可用的显卡编码，使用 CPU 编码'
    setDynamicHelp('gpu_status', {
      title: '没有可用的显卡编码',
      body: `${gpu.label}。可继续用 CPU 编码（H.265 / H.264），画质和体积更好；显卡编码需要 AMD AMF 或 NVIDIA NVENC。`
    })
    return
  }
  text.textContent = `显卡加速 · ${gpuVendorLabel(gpu.vendor)}`
  pill.classList.add('is-ready')
  pill.title = '已自动检测显卡，支持 AMD / NVIDIA，无需手动选'
  const hevcText = gpu.hevc ? (gpu.hevc10 ? '可用（支持 10bit）' : '可用（仅 8bit）') : '不可用'
  setDynamicHelp('gpu_status', {
    title: `显卡编码 · ${gpuVendorLabel(gpu.vendor)}`,
    body: `已自动检测显卡（支持 AMD / NVIDIA，无需手动选），本机为 ${gpuVendorLabel(
      gpu.vendor
    )}：H.265 ${hevcText}，H.264 ${
      gpu.h264 ? '可用' : '不可用'
    }。显卡编码比 CPU 快约 9 倍，同画质下体积基本持平。`
  })
}

function updateAccelControls(): void {
  const available = gpuAvailable()
  const locked = state.running || state.recoveryRunning || trim.running
  $.accelCpu.classList.toggle('is-active', state.accel === 'cpu')
  $.accelGpu.classList.toggle('is-active', state.accel === 'gpu')
  $.accelCpu.setAttribute('aria-pressed', String(state.accel === 'cpu'))
  $.accelGpu.setAttribute('aria-pressed', String(state.accel === 'gpu'))
  $.accelCpu.disabled = locked
  $.accelGpu.disabled = !available || locked
  $.accelGpu.dataset.tip = available ? 'accel_switch' : 'accel_unavailable'
  $.accelGpu.title = locked
    ? '正在处理，等这一批结束再切换编码方式'
    : available
      ? '显卡编码：快约 9 倍，同画质下体积基本持平'
      : state.gpu
        ? '未检测到可用的显卡编码器，只能使用 CPU'
        : '正在检测显卡…'
}

function presetParamsFor(preset: Preset | undefined): CompressParams {
  if (!preset) return normalizeParams(state.params)
  const base = normalizeParams(preset.params)
  if (state.accel !== 'gpu' || base.encoder === 'copy') return base
  const vendor = gpuVendor()
  if (!vendor) return base
  if (preset.gpu_params) return normalizeParams(preset.gpu_params)
  return normalizeParams(gpuParamsForPreset(preset.params, vendor, preset.id))
}

/** 切换 CPU / 显卡时只换编码相关参数，保留用户已调的帧率、分辨率与保护开关。 */
function keepUserMotion(target: CompressParams, current: CompressParams): CompressParams {
  return normalizeParams({
    ...target,
    fps: current.fps,
    resolution: current.resolution,
    preserve_metadata: current.preserve_metadata,
    anti_reencode: current.anti_reencode
  })
}

function setAccel(mode: 'cpu' | 'gpu', notify = true): void {
  if (state.running || state.recoveryRunning || trim.running) {
    if (notify) toast('正在处理，等这一批结束再切换编码方式')
    return
  }
  if (mode === 'gpu' && !gpuAvailable()) {
    if (notify) toast('未检测到可用的显卡编码器，继续使用 CPU 编码')
    return
  }
  if (state.accel === mode) {
    updateAccelControls()
    return
  }
  state.accel = mode
  saveSettings({ accel: mode })
  const preset = currentPreset()
  if (preset) state.params = keepUserMotion(presetParamsFor(preset), state.params)
  syncDrawer()
  updateAccelControls()
  renderPresets()
  renderSummary()
  applyRisk()
  renderCards()
  refreshSampling()
  if (notify) toast(mode === 'gpu' ? '已切换到显卡编码' : '已切换到 CPU 编码')
}

function applyGpuInfo(gpu: GpuInfo | null, refresh = true): void {
  state.gpu = gpu
  renderGpuStatus()
  updateAccelControls()
  if (!refresh) return
  if (gpu?.vendor && state.settings.accel === 'gpu' && state.accel !== 'gpu') {
    setAccel('gpu', false)
    return
  }
  if ((!gpu || !gpu.vendor) && state.accel === 'gpu') {
    setAccel('cpu', false)
    toast('没有可用的显卡编码，已切回 CPU')
    return
  }
  // 厂商 / 可用性变化会影响预设卡片与摘要文案，统一重绘
  syncDrawer()
  renderPresets()
  renderSummary()
  renderCards()
  refreshSampling()
}

/** 从 `ffmpeg version 9.0-essentials_build-...` 里取一个短版本号，用于状态条。 */
function shortFfmpegVersion(versionLine: string): string {
  const matched = /ffmpeg version (\d+(?:\.\d+)*)/i.exec(versionLine || '')
  return matched ? matched[1] : ''
}

/**
 * 落地 ffmpeg 状态：窗口刚出来时是 pending 的初步状态（只做了文件存在检查），
 * 后台探测完成后主进程会推送真实版本 / 10bit 信息，这里统一渲染。
 */
function setFfmpegStatus(status: FfmpegStatus): void {
  // 启动瞬间存在竞态：IPC 推送的最终状态可能先到，随后 boot() 才把 startup 快照
  // （pending）应用进来。迟到的初步状态不允许覆盖已经拿到的最终状态。
  if (status.pending && state.ffmpeg && !state.ffmpeg.pending) return
  state.ffmpeg = status
  const pill = $.ffmpegStatus
  pill.classList.toggle('is-ready', status.ready && !status.pending)
  pill.classList.toggle('is-error', !status.ready)
  pill.classList.toggle('is-detecting', status.pending)
  const text = pill.querySelector('.status-text') as HTMLSpanElement
  const version = shortFfmpegVersion(status.version)
  if (status.pending) {
    text.textContent = '检测 ffmpeg…'
  } else if (!status.ready) {
    text.textContent = '缺少 ffmpeg'
  } else if (!status.has10BitX265) {
    text.textContent = 'ffmpeg 缺 10bit'
  } else if (status.source === 'bundled') {
    text.textContent = version ? `内置 ffmpeg ${version} · 10bit` : '内置 ffmpeg · 10bit'
  } else {
    text.textContent = version ? `PATH ffmpeg ${version} · 10bit` : 'PATH ffmpeg · 10bit'
  }
  pill.title = status.message
  if (!status.ready && !status.pending) toast(status.message, 6500)
  // 状态推送可能晚于显卡检测结果，别用 null 把已经拿到的显卡信息覆盖掉。
  if (status.gpu) applyGpuInfo(status.gpu, false)
  else renderGpuStatus()
  updateStartButtons()
  // ffmpeg 就绪后才能开始抽样试压；状态从 pending 变 ready 时要补一次调度。
  refreshSampling()
}

/* ------------------------------------------------------------------ */
/* presets / parameter drawer                                           */
/* ------------------------------------------------------------------ */

function renderPresets(): void {
  const gpuMode = state.accel === 'gpu' && gpuAvailable()
  const vendor = gpuVendor()
  $.presetCards.innerHTML = state.presets
    .map((preset, index) => {
      const meta = STORY_META[preset.id] ?? {}
      const active = index === state.presetIdx
      const effective = presetParamsFor(preset)
      const gpuCodec = gpuCodecOfEncoder(effective.encoder)
      const gpuCard = gpuMode && Boolean(gpuCodec) && Boolean(vendor)
      const override = gpuCard && vendor ? gpuPresetOverride(vendor, preset.id) : null
      const badge = gpuCard
        ? override?.badge ?? preset.badge ?? meta.badge ?? ''
        : preset.badge ?? meta.badge ?? ''
      const chips = presetChips(effective)
      return (
        `<button type="button" class="story-card${active ? ' is-selected' : ''}" data-preset="${index}" data-tip="preset_${escapeHtml(preset.id)}">` +
        '<div class="story-head"><div class="story-left-head">' +
        `<div class="story-icon">${presetIcon(index)}</div>` +
        `<div class="story-title">${escapeHtml(preset.name)}</div></div>` +
        `<span class="stamp-badge">${escapeHtml(badge)}</span></div>` +
        `<div class="story-desc">${escapeHtml(preset.scene ?? meta.scene ?? '')}</div>` +
        `<div class="story-chips">${chips
          .map((chip) => `<span class="tile-chip">${escapeHtml(chip)}</span>`)
          .join('')}</div>` +
        '</button>'
      )
    })
    .join('')
  const cur = currentPreset()
  $.curTag.textContent = cur?.shortName ?? '当前配置'
  $.presetCards.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.running) return
      const index = Number(button.dataset.preset)
      if (!Number.isFinite(index)) return
      applyPreset(index)
    })
  })
}

function presetIcon(index: number): string {
  const icons = [
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 12h8M12 8v8"/></svg>',
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3 6 6 .9-4.5 4.2 1.1 6-5.6-3-5.6 3 1.1-6L3 8.9 9 8z"/></svg>',
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>'
  ]
  return icons[index] ?? icons[0]
}

function applyPreset(index: number): void {
  const preset = state.presets[index]
  if (!preset) return
  state.presetIdx = index
  state.params = presetParamsFor(preset)
  // 预设只带编码/画质参数；输出目录、子目录、后缀、覆盖保护是用户自己的设置，切换预设不得改动。
  state.queue.forEach((item) => {
    item.userTouched = false
    if (item.progress < 100) item.progress = 0
  })
  syncDrawer()
  applyRisk()
  renderPresets()
  renderSummary()
  renderCards()
  refreshSampling()
  toast(`已切换为「${preset.name}」`)
}

function renderSummary(): void {
  const cur = currentPreset()
  $.curTag.textContent = cur?.shortName ?? '当前配置'
  $.cfgChips.textContent = paramLine(state.params)
}

function fillSelect(
  select: HTMLSelectElement,
  options: ReadonlyArray<{ value: string; label: string }>,
  value: string
): void {
  select.innerHTML = options
    .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`)
    .join('')
  select.value = value
  if (select.value !== value) select.value = options[0]?.value ?? ''
}

/** 编码器下拉：没检测到显卡时，两个显卡选项置灰并注明原因。 */
function fillEncoderSelect(value: string): void {
  const select = el<HTMLSelectElement>('bw-encoder')
  const available = gpuAvailable()
  select.innerHTML = ENCODER_OPTIONS.map((option) => {
    const gpuOption = option.value === 'gpu_hevc' || option.value === 'gpu_h264'
    const disabled = gpuOption && !available
    const label = disabled ? `${option.label}（不可用）` : option.label
    return `<option value="${escapeHtml(option.value)}"${disabled ? ' disabled' : ''}>${escapeHtml(label)}</option>`
  }).join('')
  select.value = value
  if (select.value !== value) select.value = 'libx265'
}

function syncDrawer(): void {
  const p = state.params
  const isCopy = p.encoder === 'copy'
  const isX264 = p.encoder === 'libx264' || p.encoder === 'gpu_h264'
  fillEncoderSelect(p.encoder)
  fillSelect(el<HTMLSelectElement>('bw-bitdepth'), BITDEPTH_OPTIONS, p.bit_depth)
  fillSelect(el<HTMLSelectElement>('bw-fps'), FPS_OPTIONS, p.fps)
  fillSelect(el<HTMLSelectElement>('bw-res'), RES_OPTIONS, p.resolution)
  fillSelect(el<HTMLSelectElement>('bw-speed'), SPEED_OPTIONS, p.speed)
  fillSelect(el<HTMLSelectElement>('bw-audio'), AUDIO_OPTIONS, p.audio)

  const bitdepth = el<HTMLSelectElement>('bw-bitdepth')
  bitdepth.disabled = isCopy || isX264
  el<HTMLDivElement>('bw-box-depth').classList.toggle('is-disabled', isCopy || isX264)
  el<HTMLDivElement>('bw-box-speed').classList.toggle('is-disabled', isCopy)
  const crf = el<HTMLInputElement>('bw-crf')
  crf.disabled = isCopy
  crf.value = String(p.crf)
  el<HTMLElement>('bw-crf-num').textContent = String(p.crf)
  el<HTMLElement>('bw-crf-hint').textContent = crfHint(p.crf)
  const maxEn = el<HTMLInputElement>('bw-maxrate-en')
  maxEn.disabled = isCopy
  maxEn.checked = p.maxrate_enabled
  const maxrate = el<HTMLInputElement>('bw-maxrate')
  maxrate.disabled = isCopy || !p.maxrate_enabled
  maxrate.value = String(p.maxrate_mbps)
  el<HTMLDivElement>('bw-box-q').classList.toggle('is-disabled', isCopy)
  el<HTMLDivElement>('bw-box-motion').classList.toggle('is-disabled', isCopy)
  el<HTMLDivElement>('bw-box-audio').classList.toggle('is-disabled', isCopy)
  el<HTMLSelectElement>('bw-fps').disabled = isCopy
  el<HTMLSelectElement>('bw-res').disabled = isCopy
  el<HTMLSelectElement>('bw-speed').disabled = isCopy
  el<HTMLSelectElement>('bw-audio').disabled = isCopy
  el<HTMLInputElement>('bw-meta').checked = p.preserve_metadata
  el<HTMLInputElement>('bw-anti').checked = p.anti_reencode

  const protect = el<HTMLInputElement>('bw-protect')
  protect.checked = state.settings.protectOriginal
  el<HTMLDivElement>('bw-output-help').textContent = protect
    ? '同名输出会自动改名，不会覆盖原片。'
    : '已关闭覆盖保护：输出到原片同一文件夹且同名时，开始前会逐个列出文件让你确认。'
  $.dstSubdir.placeholder = protect ? '如 _output' : '可留空（= 原片同一文件夹）'

  $.outMode.value = state.outCfg.mode
  $.customDir.value = state.outCfg.dir
  $.customRow.style.display = state.outCfg.mode === 'custom' ? 'flex' : 'none'
  $.dstSubdir.value = state.outCfg.subdir
  $.dstSuffix.value = state.outCfg.suffix
  $.dstSubdir.disabled = state.outCfg.mode === 'custom'
  refreshAllCSelects()
  updateCrfLive()
}

function readDrawerParams(): CompressParams {
  return normalizeParams({
    encoder: el<HTMLSelectElement>('bw-encoder').value as CompressParams['encoder'],
    bit_depth: el<HTMLSelectElement>('bw-bitdepth').value as CompressParams['bit_depth'],
    crf: Number(el<HTMLInputElement>('bw-crf').value),
    maxrate_enabled: el<HTMLInputElement>('bw-maxrate-en').checked,
    maxrate_mbps: Number(el<HTMLInputElement>('bw-maxrate').value),
    speed: el<HTMLSelectElement>('bw-speed').value as CompressParams['speed'],
    fps: el<HTMLSelectElement>('bw-fps').value as CompressParams['fps'],
    resolution: el<HTMLSelectElement>('bw-res').value as CompressParams['resolution'],
    audio: el<HTMLSelectElement>('bw-audio').value as CompressParams['audio'],
    preserve_metadata: el<HTMLInputElement>('bw-meta').checked,
    anti_reencode: el<HTMLInputElement>('bw-anti').checked
  })
}

function onDrawerEdit(): void {
  state.params = readDrawerParams()
  // 在抽屉里直接选显卡编码，等同于把顶部开关切到显卡
  state.accel = isGpuEncoder(state.params.encoder) ? 'gpu' : 'cpu'
  const protect = el<HTMLInputElement>('bw-protect').checked
  state.settings.protectOriginal = protect
  state.outCfg.mode = $.outMode.value === 'custom' ? 'custom' : 'source'
  state.outCfg.dir = $.customDir.value
  const rawSubdir = $.dstSubdir.value.trim()
  state.outCfg.subdir = rawSubdir || (protect ? '_output' : '')
  state.outCfg.suffix = $.dstSuffix.value
  state.settings.outputMode = state.outCfg.mode
  state.settings.customDir = state.outCfg.dir
  state.settings.subdir = state.outCfg.subdir
  state.settings.suffix = state.outCfg.suffix
  saveSettings({
    outputMode: state.outCfg.mode,
    customDir: state.outCfg.dir,
    subdir: state.outCfg.subdir,
    suffix: state.outCfg.suffix,
    accel: state.accel,
    protectOriginal: protect
  })
  syncDrawer()
  updateAccelControls()
  renderPresets()
  applyRisk()
  renderSummary()
  renderCards()
  refreshSampling()
}

function setDrawer(open: boolean): void {
  $.drawer.classList.toggle('is-open', open)
  $.drawerMask.classList.toggle('is-open', open)
  if (!open) closeCSelect()
}

/* ------------------------------------------------------------------ */
/* 自定义下拉：原生 select 换成圆角触发器 + 玻璃浮层                    */
/* ------------------------------------------------------------------ */

interface CSelect {
  select: HTMLSelectElement
  root: HTMLDivElement
  trigger: HTMLButtonElement
  label: HTMLSpanElement
  pop: HTMLDivElement
  active: number
}

const cselects = new Map<HTMLSelectElement, CSelect>()
let activeCSelect: CSelect | null = null

function upgradeSelect(select: HTMLSelectElement): void {
  if (cselects.has(select)) return
  const root = document.createElement('div')
  root.className = 'cselect'
  select.parentNode?.insertBefore(root, select)
  root.appendChild(select)
  select.classList.add('cselect-native')
  select.tabIndex = -1

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'cselect-trigger'
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.innerHTML =
    '<span class="cselect-label"></span><svg class="cselect-chevron" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5"/></svg>'
  root.appendChild(trigger)
  const label = trigger.querySelector<HTMLSpanElement>('.cselect-label')!

  const pop = document.createElement('div')
  pop.className = 'cselect-pop'
  pop.setAttribute('role', 'listbox')
  pop.hidden = true
  document.body.appendChild(pop)

  const cs: CSelect = { select, root, trigger, label, pop, active: -1 }
  cselects.set(select, cs)

  const optionButtons = (): HTMLButtonElement[] =>
    Array.from(pop.querySelectorAll<HTMLButtonElement>('.cselect-opt'))

  const moveActive = (delta: number): void => {
    const options = Array.from(select.options)
    if (!options.length) return
    let index = cs.active
    for (let step = 0; step < options.length; step += 1) {
      index = (index + delta + options.length) % options.length
      if (!options[index]?.disabled) break
    }
    cs.active = index
    optionButtons().forEach((button, i) => button.classList.toggle('is-active', i === index))
    optionButtons()[index]?.scrollIntoView({ block: 'nearest' })
  }

  const commitActive = (): void => {
    const option = select.options[cs.active]
    if (!option || option.disabled) return
    select.value = option.value
    select.dispatchEvent(new Event('change', { bubbles: true }))
    refreshCSelect(cs)
    closeCSelect()
    trigger.focus()
  }

  const renderOptions = (): void => {
    pop.innerHTML = Array.from(select.options)
      .map((option, index) => {
        const selected = option.selected
        return (
          `<button type="button" class="cselect-opt${selected ? ' is-selected' : ''}${
            index === cs.active ? ' is-active' : ''
          }" data-index="${index}" role="option" aria-selected="${selected}"${
            option.disabled ? ' disabled' : ''
          }>` +
          `<span class="cselect-opt-text">${escapeHtml(option.textContent ?? '')}</span>` +
          '<svg class="cselect-check" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' +
          '</button>'
        )
      })
      .join('')
    optionButtons().forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        cs.active = Number(button.dataset.index)
        commitActive()
      })
      button.addEventListener('pointermove', () => {
        const index = Number(button.dataset.index)
        if (index === cs.active) return
        cs.active = index
        optionButtons().forEach((node, i) => node.classList.toggle('is-active', i === index))
      })
    })
  }

  const open = (): void => {
    if (select.disabled) return
    if (activeCSelect && activeCSelect !== cs) closeCSelect()
    cs.active = select.selectedIndex >= 0 ? select.selectedIndex : 0
    renderOptions()
    pop.hidden = false
    pop.classList.add('is-open')
    activeCSelect = cs
    trigger.setAttribute('aria-expanded', 'true')
    const rect = trigger.getBoundingClientRect()
    const width = Math.min(300, Math.max(rect.width, 190))
    pop.style.width = `${Math.round(width)}px`
    pop.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - width - 8, rect.left)))}px`
    const height = pop.offsetHeight
    const below = rect.bottom + 5
    const top =
      below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 5) : below
    pop.style.top = `${Math.round(top)}px`
    optionButtons()[cs.active]?.scrollIntoView({ block: 'nearest' })
  }

  const csApi = { open, render: renderOptions, moveActive, commitActive }
  csState.set(cs, csApi)

  trigger.addEventListener('click', (event) => {
    event.stopPropagation()
    if (activeCSelect === cs) closeCSelect()
    else open()
  })
  trigger.addEventListener('keydown', (event) => {
    if (select.disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (activeCSelect !== cs) open()
      else moveActive(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (activeCSelect !== cs) open()
      else commitActive()
    } else if (event.key === 'Escape' && activeCSelect === cs) {
      event.preventDefault()
      closeCSelect()
    } else if (event.key === 'Tab') {
      closeCSelect()
    }
  })
  select.addEventListener('change', () => refreshCSelect(cs))
  refreshCSelect(cs)
}

interface CSelectApi {
  open: () => void
  render: () => void
  moveActive: (delta: number) => void
  commitActive: () => void
}
const csState = new Map<CSelect, CSelectApi>()

function refreshCSelect(cs: CSelect): void {
  const option = cs.select.options[cs.select.selectedIndex]
  cs.label.textContent = option?.textContent ?? '—'
  cs.trigger.disabled = cs.select.disabled
  cs.root.classList.toggle('is-disabled', cs.select.disabled)
  if (activeCSelect === cs) csState.get(cs)?.render()
}

function refreshAllCSelects(): void {
  cselects.forEach((cs) => refreshCSelect(cs))
}

function closeCSelect(): void {
  if (!activeCSelect) return
  const cs = activeCSelect
  activeCSelect = null
  cs.pop.classList.remove('is-open')
  cs.pop.hidden = true
  cs.trigger.setAttribute('aria-expanded', 'false')
}

function initCustomSelects(): void {
  document.querySelectorAll<HTMLSelectElement>('select.w-ctl').forEach(upgradeSelect)
  document.addEventListener('pointerdown', (event) => {
    if (!activeCSelect) return
    const target = event.target as Node | null
    if (target && (activeCSelect.pop.contains(target) || activeCSelect.trigger.contains(target))) return
    closeCSelect()
  })
  window.addEventListener('resize', closeCSelect)
  document.addEventListener('scroll', closeCSelect, true)
}

/* ------------------------------------------------------------------ */
/* compress queue                                                      */
/* ------------------------------------------------------------------ */

function applyRisk(): void {
  const params = state.params
  const pid = presetId()
  for (const item of state.queue) {
    if (item.progress >= 100 || item.error) continue
    const risk = isRiskItem(item, params, pid)
    if (risk) {
      if (!item.userTouched) item.checked = false
      item.statusState = 'warn'
      item.statusText = item.checked
        ? '已手动允许重压（注意画质）'
        : '防止二次压缩：已是低码率 H.264 成品（如手机剪辑导出），再压会变糊'
    } else {
      if (!item.userTouched) item.checked = true
      if (item.statusState !== 'ok') {
        item.statusState = 'ready'
        item.statusText =
          params.encoder === 'copy' ? '0 重编码 · 剥离附图与废流' : '就绪 · 压制并同步拍摄日期'
      }
    }
  }
}

/** 影响成品体积的参数签名；签名变了，之前的试压结果就作废。 */
function paramKey(p: CompressParams = state.params): string {
  return [p.encoder, p.bit_depth, p.crf, p.speed, p.fps, p.resolution, p.maxrate_enabled ? p.maxrate_mbps : 0, p.audio].join('|')
}

function formulaFor(item: CompressItem): number {
  return estimateOutputMB(
    {
      sizeMB: item.size / (1024 * 1024),
      isH264: item.isH264,
      fps: item.fps,
      width: item.width,
      height: item.height,
      hasTrashStreams: item.hasTrashStreams,
      durationSec: item.duration,
      audioKbps: item.audioKbps,
      hasAudio: item.hasAudio
    },
    state.params
  )
}

/** 没有队列时按「常见 35 Mbps 原片」估算 CRF 档位对应的体积比例，给滑块一个直观反馈。 */
function crfRatioEstimate(params: CompressParams): number {
  if (params.encoder === 'copy') return 0.98
  const is265 = params.encoder === 'libx265' || params.encoder === 'gpu_hevc'
  const base = is265 ? 0.376 : 0.52
  const refCrf = is265 ? 28 : 25
  let ratio = base * Math.pow(is265 ? 0.885 : 0.895, params.crf - refCrf)
  // 限速时按 35 Mbps 原片粗算上限，避免滑块写着 30% 实际被 5M 限速压到 14%
  if (params.maxrate_enabled && params.maxrate_mbps > 0) {
    ratio = Math.min(ratio, params.maxrate_mbps / 35)
  }
  return Math.min(1, Math.max(0.02, ratio))
}

/** 视频质量滑块旁边的实时体积反馈：有队列就按真实条目估，没有就按常见原片比例示意。 */
function updateCrfLive(): void {
  const bar = document.getElementById('bw-crf-bar') as HTMLDivElement | null
  const label = document.getElementById('bw-crf-live') as HTMLSpanElement | null
  if (!bar || !label) return
  if (state.params.encoder === 'copy') {
    bar.style.width = '98%'
    label.textContent = '无损直通，体积基本不变'
    return
  }
  const item = state.queue.find((entry) => entry.checked && !entry.error && entry.afterSize <= 0)
  let ratio: number
  if (item) {
    ratio = formulaFor(item) / Math.max(0.1, sizeMB(item.size))
    const saving = Math.max(0, Math.round((1 - ratio) * 100))
    label.textContent = `≈ ${formulaFor(item).toFixed(1)} MB · 原 ${sizeMB(item.size).toFixed(
      1
    )} MB · 省 ${saving}%`
  } else {
    ratio = crfRatioEstimate(state.params)
    const cap = state.params.maxrate_enabled ? `（受 ${state.params.maxrate_mbps}M 限速）` : ''
    label.textContent = `约为原片的 ${Math.round(ratio * 100)}%${cap}`
  }
  bar.style.width = `${Math.min(100, Math.max(2, ratio * 100)).toFixed(1)}%`
}

function hasSample(item: CompressItem): boolean {
  return item.sampleState === 'done' && item.sampleKey === paramKey()
}

/**
 * 同一批素材画面内容往往相近：用已试压条目的「试压值 / 公式值」中位数校正还没轮到的条目，
 * 让等待期间的粗估也不至于差出数倍。
 */
function batchCalibration(): number {
  const ratios = state.queue
    .filter((item) => hasSample(item))
    .map((item) => item.sampleEstMB / Math.max(0.1, formulaFor(item)))
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b)
  if (!ratios.length) return 1
  const mid = Math.floor(ratios.length / 2)
  return ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2
}

function estimatedFor(item: CompressItem, calibration = 1): number {
  if (hasSample(item)) return item.sampleEstMB
  return Math.max(0.8, Number((formulaFor(item) * calibration).toFixed(1)))
}

/** 公式只是粗估（画面内容对体积影响极大），所以后台逐条抽 3 段×3 秒按真实参数试压，外推成品体积。 */
let samplerBusy = false
let samplingKey = ''
const scheduleSampling = debounce(() => void runSampler(), 700)

function needsSample(item: CompressItem, key: string): boolean {
  if (!item.checked || item.error || item.progress > 0) return false
  if (state.params.encoder === 'copy') return false
  return !(item.sampleKey === key && (item.sampleState === 'done' || item.sampleState === 'error'))
}

function refreshSampling(): void {
  if (samplerBusy && samplingKey !== paramKey()) void api.cancelEstimate()
  scheduleSampling()
}

async function runSampler(): Promise<void> {
  if (samplerBusy) return
  samplerBusy = true
  try {
    while (
      !state.running &&
      !state.recoveryRunning &&
      !trim.running &&
      state.ffmpeg?.ready &&
      !state.ffmpeg.pending
    ) {
      const key = paramKey()
      const item = state.queue.find((entry) => needsSample(entry, key))
      if (!item) break
      samplingKey = key
      item.sampleState = 'running'
      item.sampleKey = key
      item.sampleProgress = 0
      renderCards()
      let res: SampleEstimateResponse
      try {
        res = await api.sampleEstimate(item.path, state.params)
      } catch (err) {
        res = { ok: false, mb: 0, error: (err as Error).message }
      }
      item.sampleProgress = 0
      if (item.sampleKey !== key || paramKey() !== key) {
        item.sampleState = 'idle'
        item.sampleKey = ''
      } else if (res.ok && res.mb > 0) {
        item.sampleState = 'done'
        item.sampleEstMB = res.mb
      } else if (res.stopped) {
        item.sampleState = 'idle'
        item.sampleKey = ''
        if (state.running || state.recoveryRunning) break
      } else {
        item.sampleState = 'error'
      }
      renderCards()
    }
  } finally {
    samplerBusy = false
    samplingKey = ''
    // 试压结束要让「开始无损裁剪 / 开始批量处理」的禁用原因跟着更新，
    // 否则最后一次 renderCards() 是在 samplerBusy 仍为 true 时算的，按钮会一直灰着。
    updateStartButtons()
  }
  // 试压期间参数又变了：再排一次
  if (!state.running && state.queue.some((entry) => needsSample(entry, paramKey()))) scheduleSampling()
}

function renderCards(): void {
  const isEmpty = state.queue.length === 0
  $.emptyState.classList.toggle('is-visible', isEmpty)
  $.cardList.classList.toggle('is-hidden', isEmpty)
  let checked = 0
  let sumIn = 0
  let sumOut = 0
  let roughCount = 0

  if (!isEmpty) {
    const calibration = state.params.encoder === 'copy' ? 1 : batchCalibration()
    $.cardList.innerHTML = state.queue
      .map((item) => {
        const est = item.afterSize > 0 ? sizeMB(item.afterSize) : estimatedFor(item, calibration)
        const rough = item.afterSize <= 0 && state.params.encoder !== 'copy' && !hasSample(item)
        if (rough && item.checked) roughCount += 1
        item.estimatedOutMB = est
        const pct = item.size > 0 ? Math.round(((sizeMB(item.size) - est) / sizeMB(item.size)) * 100) : 0
        if (item.checked) {
          checked += 1
          sumIn += sizeMB(item.size)
          sumOut += est
        }
        const cardClass =
          item.statusState === 'ok'
            ? 'is-ok'
            : item.statusState === 'warn'
              ? 'is-warn'
              : item.statusState === 'error'
                ? 'is-error'
                : ''
        const note =
          item.statusState === 'warn' || item.statusState === 'error'
            ? `<div class="${item.statusState === 'error' ? 'error-note' : 'warn-note'}">${escapeHtml(
                item.statusText
              )}</div>`
            : ''
        const sampling = item.sampleState === 'running' && item.sampleKey === paramKey()
        const progress =
          item.progress > 0
            ? `<div class="clip-progress"><div class="clip-progress-fill" style="width:${item.progress}%"></div></div>`
            : sampling
              ? `<div class="clip-progress is-sample"><div class="clip-progress-fill" style="width:${item.sampleProgress}%"></div></div>`
              : ''
        const delta =
          item.afterSize > 0
            ? `${sizeMB(item.size).toFixed(1)}M → <strong>${sizeMB(item.afterSize).toFixed(1)}M</strong>`
            : `${sizeMB(item.size).toFixed(1)}M → <strong>${rough ? '≈' : ''}${est.toFixed(1)}M</strong>`
        const saving = Math.max(0, pct)
        const saveTag =
          item.progress >= 100
            ? `完成 · 省 ${saving}%`
            : sampling
              ? item.sampleProgress >= 1
                ? `试压 ${Math.round(item.sampleProgress)}% · 粗估省 ${saving}%`
                : `试压准备中 · 粗估省 ${saving}%`
              : rough
                ? `粗估省 ${saving}%`
                : `${item.checked ? '省约' : '预计省'} ${saving}%`
        const saveTip = item.afterSize > 0
          ? '实际成品体积'
          : sampling
            ? '正在按当前参数抽样试压（3 段 × 3 秒），完成后体积估算更准'
            : rough
            ? calibration !== 1
              ? '粗估：按同批已试压条目校正的公式值；后台试压完成后会更新'
              : '公式粗估：按源码率和参数推算，不含画面内容的影响；后台试压完成后会更新'
            : '按当前参数抽 3 段、每段 3 秒试压后外推，误差一般在 10% 以内'

        const codecLabel = item.isH264 ? 'H.264' : 'HEVC'
        const resTag = resolutionTag(item.width, item.height)
        return (
          `<div class="clip-card ${cardClass}" data-card="${escapeHtml(item.id)}">` +
          '<div class="clip-main">' +
          `<span class="warm-check${item.checked ? ' is-checked' : ''}">${item.checked ? '✓' : ''}</span>` +
          `<div class="thumb-badge${item.isH264 ? ' is-h264' : ''}"><span>${codecLabel}</span><span style="font-weight:400;opacity:.85">${Math.round(item.fps)}p</span></div>` +
          `<div style="min-width:0"><div class="clip-title">${escapeHtml(item.name)}</div>` +
          `<div class="clip-meta media-line"><span>${item.width}×${item.height}</span><span class="meta-strong">${resTag}</span><span>${Math.round(item.fps)}fps</span><span>${codecLabel} ${item.bitDepth}bit</span><span>时长 ${formatDurationShort(item.duration)}</span></div>` +
          `<div class="clip-meta"><span>拍摄：${escapeHtml(formatLocal(item.shootDate))}</span><span>码率 ${item.bitrate.toFixed(1)} Mbps</span></div></div>` +
          `<div class="clip-right"><div class="size-delta mono">${delta}</div><span class="save-tag" title="${escapeHtml(saveTip)}">${saveTag}</span></div>` +
          `</div>${note}${progress}</div>`
        )
      })
      .join('')
    $.cardList.querySelectorAll<HTMLDivElement>('[data-card]').forEach((card) => {
      card.addEventListener('click', () => {
        if (state.running) return
        const item = state.queue.find((entry) => entry.id === card.dataset.card)
        if (!item || item.progress >= 100) return
        item.checked = !item.checked
        item.userTouched = true
        if (item.statusState === 'warn') {
          item.statusText = item.checked
            ? '已手动允许重压（注意画质）'
            : '防止二次压缩：已是低码率 H.264 成品（如手机剪辑导出），再压会变糊'
        }
        renderCards()
        refreshSampling()
      })
    })
  }

  const allChecked = !isEmpty && state.queue.every((item) => item.checked)
  $.queueCount.textContent = isEmpty ? '' : `共 ${state.queue.length} 条，选中 ${checked} 条`
  $.queueActions.classList.toggle('is-hidden', isEmpty)
  $.checkAll.classList.toggle('is-on', allChecked)
  $.checkAll.setAttribute('aria-pressed', String(allChecked))
  $.checkAll.textContent = allChecked ? '已全选' : '全选'
  updateCrfLive()
  updateStartButtons()
  if (state.tab === 'compress' && !state.running && !state.recoveryRunning && !trim.running) {
    if (!isEmpty && checked > 0) {
      $.runLabel.textContent = `选中 ${checked} 条 · 预计 ${sumIn.toFixed(1)} MB → ${sumOut.toFixed(1)} MB${roughCount ? `（${roughCount} 条粗估，试压中）` : ''}`
      $.runStat.textContent = `省 ${Math.max(0, sumIn - sumOut).toFixed(1)} MB`
    } else {
      $.runLabel.textContent = '等待拖入或选择视频…'
      $.runStat.textContent = '0 / 0'
      $.runBar.style.width = '0%'
    }
  }
}

function updateStartButtons(): void {
  const checked = state.queue.filter((item) => item.checked).length
  $.startBtn.disabled =
    state.running ||
    state.recoveryRunning ||
    trim.running ||
    state.queue.length === 0 ||
    checked === 0 ||
    !state.ffmpeg?.ready ||
    Boolean(state.ffmpeg?.pending)
  $.stopBtn.disabled = !state.running
  $.stopRecoverBtn.disabled = !state.recoveryRunning
  $.addBtn.disabled = state.running
  $.emptyAdd.disabled = state.running
  if (state.running) closeAddMenu()
  // 恢复页的两个开始按钮同样让位给正在跑的裁剪（引擎里 trim 与 recovery 互斥）
  const recoveryStartBtns = [
    el<HTMLButtonElement>('b-a-run'),
    el<HTMLButtonElement>('b-b-run')
  ]
  recoveryStartBtns.forEach((button) => {
    button.disabled = trim.running
    button.title = trim.running ? '正在无损裁剪，等这一条结束再开始恢复' : ''
  })
  $.startBtn.title = trim.running
    ? '正在无损裁剪，等这一条结束再开始压片'
    : state.ffmpeg?.pending
      ? '正在检测 ffmpeg，请稍候'
      : '开始压制（Ctrl/⌘ + Enter）'
  updateAccelControls()
  updateTrimControls()
}

async function addPaths(paths: string[]): Promise<void> {
  if (state.running || !paths.length) return
  try {
    const recursive = $.includeSubdir.checked
    toast(`正在扫描 ${paths.length} 个路径…`, 1800)
    const scan = await api.scanPaths(paths, recursive)
    if (!scan.paths.length) {
      toast(
        scan.skippedLrf
          ? `未找到视频 · 已自动忽略 ${scan.skippedLrf} 个 .LRF 缓存`
          : '未检测到支持的视频文件'
      )
      return
    }
    const known = new Set(state.queue.map((item) => item.path.toLowerCase()))
    const fresh = scan.paths.filter((p) => !known.has(p.toLowerCase()))
    if (!fresh.length) {
      toast('这些视频已经在队列里了')
      return
    }
    toast(`正在探测 ${fresh.length} 个视频…`, 1800)
    const probed = await api.probeFiles(fresh)
    state.queue.push(...probed)
    applyRisk()
    renderCards()
    refreshSampling()
    const parts: string[] = [`已添加 ${probed.length} 个视频`]
    if (scan.skippedLrf) parts.push(`自动忽略 ${scan.skippedLrf} 个 .LRF 缓存`)
    toast(parts.join(' · '))
  } catch (err) {
    toast(`添加视频失败：${(err as Error).message}`, 5500)
  }
}

async function addRecoveryA(paths: string[]): Promise<void> {
  if (state.recoveryRunning || !paths.length) return
  try {
    const scan = await api.scanPaths(paths, false)
    if (!scan.paths.length) {
      toast('未检测到可恢复的 MP4 / MOV / M4V')
      return
    }
    toast(`正在分析 ${scan.paths.length} 个成品的内部日期…`, 2000)
    const result = await api.scanRecovery({
      mode: 'A',
      paths: scan.paths,
      preferFilename: $.preferFn.checked
    })
    if (result.error) {
      toast(result.error)
      return
    }
    const known = new Set(state.modeA.map((item) => item.path.toLowerCase()))
    const fresh = result.items.filter((item) => !known.has(item.path.toLowerCase()))
    state.modeA.push(...fresh)
    renderRecovery()
    toast(
      `已加入 ${fresh.length} 条待恢复成品${result.skippedLrf ? ` · 忽略 ${result.skippedLrf} 个 .LRF` : ''}`
    )
  } catch (err) {
    toast(`分析成品失败：${(err as Error).message}`, 5500)
  }
}

/* ------------------------------------------------------------------ */
/* recovery                                                            */
/* ------------------------------------------------------------------ */

function layerPill(label: string, stateValue: 'ok' | 'mismatch' | 'missing'): string {
  return `<span class="layer-pill ${stateValue}">${label}</span>`
}

function renderRecovery(): void {
  const aEmpty = state.modeA.length === 0
  const bEmpty = state.modeB.length === 0
  // 模式 A 的拖放区常驻：空态是大块落点，有列表时收成一条窄带，始终可以继续拖入
  $.aEmpty.classList.add('is-visible')
  $.bEmpty.classList.toggle('is-visible', bEmpty)
  $.paneA.classList.toggle('is-empty', aEmpty)
  $.paneB.classList.toggle('is-empty', bEmpty)
  $.aList.classList.toggle('is-hidden', aEmpty)
  $.bList.classList.toggle('is-hidden', bEmpty)

  $.aList.innerHTML = state.modeA
    .map((item) => {
      const cardClass =
        item.action === 'invalid'
          ? 'is-error'
          : item.action === 'none' || item.progress >= 100
            ? 'is-ok'
            : 'is-warn'
      const note =
        item.action === 'invalid'
          ? `<div class="error-note">${escapeHtml(item.detail || item.status)}</div>`
          : ''
      const prog =
        item.progress > 0
          ? `<div class="clip-progress"><div class="clip-progress-fill" style="width:${item.progress}%"></div></div>`
          : ''
      return (
        `<div class="clip-card ${cardClass}${item.checked ? ' is-selected-row' : ''}" data-a="${escapeHtml(item.id)}">` +
        '<div class="clip-main" style="grid-template-columns:22px 1fr auto auto">' +
        `<span class="warm-check${item.checked ? ' is-checked' : ''}">${item.checked ? '✓' : ''}</span>` +
        `<div style="min-width:0"><div class="clip-title">${escapeHtml(item.display)}</div>` +
        `<div class="clip-meta"><span>采用：<strong class="mono">${escapeHtml(formatLocal(item.targetDate))}</strong></span><span>${escapeHtml(item.dateSource || '待填写')}</span></div></div>` +
        '<div class="layer-row">' +
        layerPill('容器头', item.layers.container) +
        layerPill('时区', item.layers.apple) +
        layerPill('系统时间', item.layers.fs) +
        '</div>' +
        `<button type="button" class="row-x" data-remove-a="${escapeHtml(item.id)}" title="从列表移除">×</button></div>` +
        (item.warning ? `<div class="warn-note">${escapeHtml(item.warning)}</div>` : '') +
        note +
        prog +
        '</div>'
      )
    })
    .join('')

  $.aList.querySelectorAll<HTMLDivElement>('[data-a]').forEach((card) => {
    card.addEventListener('click', () => {
      if (state.recoveryRunning) return
      const item = state.modeA.find((entry) => entry.id === card.dataset.a)
      if (!item) return
      state.selectedA = item.id
      if (item.targetDate == null) openDateModal('A', item.id)
      else if (item.action !== 'invalid') {
        item.checked = !item.checked
        renderRecovery()
      }
    })
  })
  $.aList.querySelectorAll<HTMLButtonElement>('[data-remove-a]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (state.recoveryRunning) return
      state.modeA = state.modeA.filter((entry) => entry.id !== button.dataset.removeA)
      if (state.selectedA === button.dataset.removeA) state.selectedA = ''
      renderRecovery()
    })
  })

  $.bList.innerHTML = state.modeB
    .map((item) => {
      const done = item.progress >= 100
      const cardClass = done
        ? 'is-ok'
        : item.ambiguous
          ? 'is-warn'
          : item.targetDate == null
            ? 'is-error'
            : 'is-ok'
      const stateText = done
        ? '已完成 · 日期已恢复'
        : item.ambiguous
          ? '需人工确认'
          : item.targetDate == null
            ? '未配对'
            : '待写入日期'
      return (
        `<div class="clip-card ${cardClass}" data-b="${escapeHtml(item.id)}">` +
        '<div class="clip-main" style="grid-template-columns:22px 1fr auto auto">' +
        `<span class="warm-check${item.checked ? ' is-checked' : ''}">${item.checked ? '✓' : ''}</span>` +
        `<div style="min-width:0"><div class="clip-title">${escapeHtml(item.display)}</div>` +
        `<div class="clip-meta"><span>原片：${escapeHtml(item.sourceDisplay || '未配对')}</span><span>时间：${escapeHtml(formatLocal(item.targetDate))}</span><span>${escapeHtml(item.dateSource || '—')}</span></div></div>` +
        `<span class="layer-pill ${item.ambiguous ? 'mismatch' : item.targetDate == null ? 'missing' : 'ok'}">${stateText}</span>` +
        `<button type="button" class="row-x" data-remove-b="${escapeHtml(item.id)}" title="从列表移除">×</button>` +
        '</div>' +
        (item.warning ? `<div class="warn-note">${escapeHtml(item.warning)}</div>` : '') +
        (item.progress > 0
          ? `<div class="clip-progress"><div class="clip-progress-fill" style="width:${item.progress}%"></div></div>`
          : '') +
        '</div>'
      )
    })
    .join('')

  $.bList.querySelectorAll<HTMLDivElement>('[data-b]').forEach((card) => {
    card.addEventListener('click', () => {
      if (state.recoveryRunning) return
      const item = state.modeB.find((entry) => entry.id === card.dataset.b)
      if (!item) return
      state.selectedB = item.id
      if (item.targetDate == null) openSourceModal(item.id)
      else {
        item.checked = !item.checked
        renderRecovery()
      }
    })
  })
  $.bList.querySelectorAll<HTMLButtonElement>('[data-remove-b]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (state.recoveryRunning) return
      state.modeB = state.modeB.filter((entry) => entry.id !== button.dataset.removeB)
      if (state.selectedB === button.dataset.removeB) state.selectedB = ''
      renderRecovery()
    })
  })

  $.bCount.textContent = state.modeB.length
    ? `成品 ${state.modeB.length} 条 · 已配对 ${state.modeB.filter((i) => i.targetDate != null).length} 条`
    : '先选择原片与成品文件夹'
  updateRecoveryModeSummary()
  updateStartButtons()
}

/** 顶部模式栏右侧的一句摘要：当前模式已加入多少、能处理多少。 */
function updateRecoveryModeSummary(): void {
  if (state.recoveryMode === 'A') {
    const total = state.modeA.length
    const ready = state.modeA.filter((item) => item.checked && item.targetDate != null).length
    $.modeSummary.textContent = total ? `已加入 ${total} 条成品 · 可恢复 ${ready} 条` : '还没有加入成品'
    return
  }
  const total = state.modeB.length
  const paired = state.modeB.filter((item) => item.targetDate != null).length
  $.modeSummary.textContent = total ? `成品 ${total} 条 · 已配对 ${paired} 条` : '等待选择原片与成品文件夹'
}

function findRecovery(mode: 'A' | 'B', id: string): RecoveryItem | undefined {
  return (mode === 'A' ? state.modeA : state.modeB).find((item) => item.id === id)
}

async function scanModeB(): Promise<void> {
  if (!state.sourceDir || !state.outputDir || state.recoveryRunning) return
  $.bCount.textContent = '正在扫描原片与成品…'
  const result = await api.scanRecovery({
    mode: 'B',
    paths: [],
    sourceDir: state.sourceDir,
    outputDir: state.outputDir,
    recursive: $.bRecursive.checked
  })
  if (result.error) {
    toast(result.error)
    $.bCount.textContent = '扫描失败'
    return
  }
  state.modeB = result.items
  renderRecovery()
  toast(`原片扫描完成：${result.items.length} 个成品待配对`)
}

const scanModeBDebounced = debounce(() => {
  void scanModeB()
}, 250)

async function pickSourceDir(): Promise<void> {
  const dir = await api.chooseFolder()
  if (!dir) return
  state.sourceDir = dir
  $.srcDirLabel.textContent = dir
  scanModeBDebounced()
}

async function pickOutputDir(): Promise<void> {
  const dir = await api.chooseFolder()
  if (!dir) return
  state.outputDir = dir
  $.outDirLabel.textContent = dir
  scanModeBDebounced()
}

function setRecoveryMode(mode: 'A' | 'B'): void {
  state.recoveryMode = mode
  const modeA = el<HTMLButtonElement>('b-mode-a')
  const modeB = el<HTMLButtonElement>('b-mode-b')
  modeA.classList.toggle('is-mode-active', mode === 'A')
  modeB.classList.toggle('is-mode-active', mode === 'B')
  modeA.setAttribute('aria-selected', String(mode === 'A'))
  modeB.setAttribute('aria-selected', String(mode === 'B'))
  $.paneA.style.display = mode === 'A' ? 'flex' : 'none'
  $.paneB.style.display = mode === 'B' ? 'flex' : 'none'
  updateRecoveryModeSummary()
}

/* ------------------------------------------------------------------ */
/* manual date modal                                                   */
/* ------------------------------------------------------------------ */

function fillRange(select: HTMLSelectElement, max: number): void {
  select.innerHTML = Array.from({ length: max + 1 }, (_, i) => {
    const value = i < 10 ? `0${i}` : String(i)
    return `<option value="${value}">${value}</option>`
  }).join('')
}

function setPickerFromEpoch(epochMs: number): void {
  const d = new Date(epochMs + 8 * 3600_000)
  const p = (n: number): string => (n < 10 ? `0${n}` : String(n))
  $.dateInput.value = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
  $.hh.value = p(d.getUTCHours())
  $.mm.value = p(d.getUTCMinutes())
  $.ss.value = p(d.getUTCSeconds())
  updateDatePreview()
}

function updateDatePreview(): ReturnType<typeof formatThreeLayerPreview> {
  const preview = formatThreeLayerPreview($.dateInput.value, $.hh.value, $.mm.value, $.ss.value)
  $.prevUtc.textContent = preview.utc
  $.prevApple.textContent = preview.apple
  $.prevLocal.textContent = preview.local
  $.dateWarn.textContent = preview.warning || ''
  $.dateWarn.classList.toggle('is-visible', Boolean(preview.warning))
  $.dateOk.disabled = !preview.ok
  return preview
}

function runSmartParse(showSuccess: boolean): void {
  const raw = $.smartInput.value
  if (!raw.trim()) {
    $.smartMsg.textContent = ''
    $.smartMsg.className = 'dp-smart-msg'
    return
  }
  const result = parseSmartDateInput(raw)
  if (result.ok) {
    $.dateInput.value = result.date
    $.hh.value = result.hh
    $.mm.value = result.mm
    $.ss.value = result.ss
    updateDatePreview()
    $.smartMsg.className = 'dp-smart-msg is-ok'
    $.smartMsg.textContent = showSuccess
      ? `✓ 已自动识别并填入：${result.date} ${result.hh}:${result.mm}:${result.ss}`
      : ''
  } else {
    $.smartMsg.className = 'dp-smart-msg is-err'
    $.smartMsg.textContent = result.reason
  }
}

function openDateModal(mode: 'A' | 'B', id: string): void {
  const item = findRecovery(mode, id)
  if (!item) return
  state.dateCtx = { mode, id }
  $.dateFname.textContent = item.display || fileNameOf(item.path)
  $.smartInput.value = ''
  $.smartMsg.textContent = ''
  $.smartMsg.className = 'dp-smart-msg'
  $.dateWarn.classList.remove('is-visible')
  const fallback = state.lastManualDate || formatLocal(Date.now())
  const seed = item.targetDate != null ? formatLocal(item.targetDate) : fallback
  const parsed = parseSmartDateInput(seed)
  if (parsed.ok) {
    $.dateInput.value = parsed.date
    $.hh.value = parsed.hh
    $.mm.value = parsed.mm
    $.ss.value = parsed.ss
  } else {
    setPickerFromEpoch(Date.now())
  }
  updateDatePreview()
  el<HTMLButtonElement>('b-dp-prev').textContent = state.lastManualDate
    ? `沿用上一条 (${state.lastManualDate.slice(5, 16)})`
    : '沿用上一条日期'
  el<HTMLDivElement>('b-modal-date').classList.add('is-open')
}

function confirmManualDate(): void {
  if (!state.dateCtx) return
  const preview = updateDatePreview()
  if (!preview.ok || preview.epochMs == null) return
  const item = findRecovery(state.dateCtx.mode, state.dateCtx.id)
  if (!item) return
  item.targetDate = preview.epochMs
  item.dateSource = '手动指定 (+08:00)'
  item.action = 'remux'
  item.needsRemux = true
  item.checked = true
  item.ambiguous = false
  item.layers = { container: 'mismatch', apple: 'mismatch', fs: 'mismatch' }
  item.status = '待补齐拍摄日期'
  item.warning = ''
  item.detail = `手动指定拍摄日期 ${preview.local}，将补齐视频内部时间与系统文件时间。`
  state.lastManualDate = preview.local
  saveSettings({ lastManualDate: preview.local })
  el<HTMLDivElement>('b-modal-date').classList.remove('is-open')
  state.dateCtx = null
  renderRecovery()
  toast(`已写入待恢复日期：${preview.local}`)
}

/* ------------------------------------------------------------------ */
/* manual source modal                                                 */
/* ------------------------------------------------------------------ */

async function openSourceModal(id: string): Promise<void> {
  const item = state.modeB.find((entry) => entry.id === id)
  if (!item) return
  state.selectedB = id
  $.srcFname.textContent = item.display
  $.srcList.innerHTML = '<div class="source-empty">正在只读列出原片池…</div>'
  el<HTMLDivElement>('b-modal-src').classList.add('is-open')
  if (!state.sourceDir) {
    $.srcList.innerHTML = '<div class="source-empty">请先在左侧选择原片文件夹。</div>'
    return
  }
  state.sourcePool = await api.listSources(state.sourceDir, $.bRecursive.checked)
  if (!state.sourcePool.length) {
    $.srcList.innerHTML = '<div class="source-empty">原片池中没有 MP4 / MOV / M4V。</div>'
    return
  }
  $.srcList.innerHTML = state.sourcePool
    .map(
      (source, index) =>
        `<button type="button" class="source-row" data-source="${index}">` +
        `<strong class="mono">${escapeHtml(source.name)}</strong>` +
        `<span>${escapeHtml(formatLocal(source.date))}</span></button>`
    )
    .join('')
  $.srcList.querySelectorAll<HTMLButtonElement>('[data-source]').forEach((button) => {
    button.addEventListener('click', () => {
      const source = state.sourcePool[Number(button.dataset.source)]
      const target = state.modeB.find((entry) => entry.id === id)
      if (!source || !target) return
      target.sourcePath = source.path
      target.sourceDisplay = source.name
      target.sourceDate = source.date
      target.sourceDateSource = source.dateSource
      target.manual = true
      target.ambiguous = false
      if (source.date != null) {
        target.targetDate = source.date
        target.dateSource = `${source.dateSource}（人工配对）`
        target.action = 'remux'
        target.needsRemux = true
        target.checked = true
        target.status = '已人工配对 · 待写入日期'
        target.warning = ''
        target.detail = `已从原片池指定 ${source.name}，将写入 ${formatLocal(source.date)}。`
      } else {
        target.status = '原片无可用时间，请再手动指定日期'
        target.checked = false
      }
      el<HTMLDivElement>('b-modal-src').classList.remove('is-open')
      renderRecovery()
      toast(`已配对原片：${source.name}`)
    })
  })
}

/* ------------------------------------------------------------------ */
/* 无损裁剪                                                            */
/* ------------------------------------------------------------------ */

/** 引擎的起始切点吸附方向固定为向前；界面已经把手柄吸到关键帧，传精确值即可。 */
const TRIM_ENGINE_SNAP: TrimSnap = 'prev'

function trimSelected(): CompressItem | undefined {
  return trim.queue.find((item) => item.id === trim.selectedId)
}

/** 界面上的「吸附后实际入点 / 时长」：与引擎同一套语义（等价性由单测守住）。 */
function trimPreview(): TrimPreview {
  return previewTrim({
    startSec: trim.inSec,
    endSec: trim.outSec,
    snap: TRIM_ENGINE_SNAP,
    keyframes: trim.keyframes,
    durationSec: trim.duration
  })
}

function trimGateInput(): TrimGateInput {
  return {
    ffmpeg: state.ffmpeg ? { ready: state.ffmpeg.ready, pending: state.ffmpeg.pending } : null,
    compressRunning: state.running,
    recoveryRunning: state.recoveryRunning,
    estimateRunning: samplerBusy,
    trimRunning: trimBusy(),
    hasSelection: Boolean(trimSelected()),
    keyframesReady: !trim.keyframesLoading && !trim.keyframesError && trim.keyframes.length > 0,
    keyframesError: trim.keyframesError,
    preview: trimPreview()
  }
}

/** 开始按钮的禁用原因；空串表示可以开始。 */
function trimBlocker(): string {
  return trimStartBlocker(trimGateInput())
}

/* ---- 1.2.8：输出文件名 / 导出当前帧 / 设置封面 ---- */

/** 记住上次选的导出格式（默认 JPG）。localStorage 不可用时静默回落。 */
function readFrameFormat(): ExportFrameFormat {
  try {
    return window.localStorage.getItem(FRAME_FORMAT_KEY) === 'png' ? 'png' : 'jpg'
  } catch {
    return 'jpg'
  }
}

function writeFrameFormat(format: ExportFrameFormat): void {
  try {
    window.localStorage.setItem(FRAME_FORMAT_KEY, format)
  } catch {
    /* ignore */
  }
}

/** 裁剪页是否有任务在跑：裁剪 / 导出帧 / 写封面三者互斥。 */
function trimBusy(): boolean {
  return trim.running || trim.exporting || trim.settingCover
}

/** 文件名后缀（含点，保持原样大小写，与真实输出一致）；没有后缀返回空串。 */
function fileExtOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot) : ''
}

/** 体积的大白话写法：`1.2 MB` / `340 KB`；未知返回空串。 */
function sizeLabel(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 输出文件名区块：输入框内容、扩展名徽标、日期前缀胶囊的可用状态。 */
function updateTrimNameBox(): void {
  const item = trimSelected()
  const busy = trimBusy()
  if (document.activeElement !== $.trimOutName && $.trimOutName.value !== trim.customBaseName) {
    $.trimOutName.value = trim.customBaseName
  }
  const ext = item ? fileExtOf(item.name) : ''
  $.trimExtBadge.textContent = ext || '—'
  $.trimExtBadge.classList.toggle('is-hidden', !ext)
  $.trimOutName.disabled = !item || busy
  $.trimOutName.placeholder = item ? '留空 = 原名_裁剪' : '先选一条视频'
  $.trimNameDate.classList.toggle('is-hidden', !item || !trim.creationPrefix)
  $.trimNameDate.disabled = !item || !trim.creationPrefix || busy
  if (trim.creationPrefix) {
    $.trimNameDateText.textContent = `${trim.creationPrefix}_`
    $.trimNameDate.title = `填入拍摄日期前缀 ${trim.creationPrefix}_`
  }
}

/**
 * 点「+ 20261128_」：空 → 直接填入；已有内容但没这个前缀 → 插到最前面；
 * 已经有该前缀 → 不重复拼接，只把光标移到末尾。
 */
function applyTrimDatePrefix(): void {
  const item = trimSelected()
  if (!item || trimBusy() || !trim.creationPrefix) return
  const prefix = `${trim.creationPrefix}_`
  const current = $.trimOutName.value.trim()
  let next = current
  if (!current) next = prefix
  else if (!current.startsWith(prefix)) next = `${prefix}${current}`
  trim.customBaseName = next
  $.trimOutName.value = next
  $.trimOutName.focus()
  const end = next.length
  try {
    $.trimOutName.setSelectionRange(end, end)
  } catch {
    /* ignore */
  }
}

/** 画帧工具条：导出 / 设封面按钮的可用状态与文案。 */
function updateTrimFrameBar(): void {
  const item = trimSelected()
  const busy = trimBusy()
  $.trimExportFrame.disabled = !item || busy
  $.trimExportFrame.textContent = trim.exporting ? '导出中…' : '导出当前帧'
  $.trimSetCover.disabled = !item || busy
  $.trimSetCover.textContent = trim.settingCover ? '更新中…' : '设为原视频封面'
  $.trimMarkCover.disabled = !item || busy
  $.trimMarkCover.classList.toggle('is-marked', trim.coverMarkSec != null)
  $.trimMarkCoverText.textContent =
    trim.coverMarkSec != null
      ? `✓ 裁剪封面 ${formatTimecode(trim.coverMarkSec)}`
      : '标记为裁剪封面'
  $.trimMarkCover.title =
    trim.coverMarkSec != null ? '用当前画面替换已标记的封面帧' : '把当前画面标记为这次裁剪的封面'
  $.trimFrameFmt.querySelectorAll<HTMLButtonElement>('button[data-fmt]').forEach((button) => {
    const active = button.dataset.fmt === trim.frameFormat
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-pressed', active ? 'true' : 'false')
    button.disabled = busy
  })
  updateTrimNameBox()
}

function setTrimFrameFormat(format: ExportFrameFormat): void {
  if (trim.frameFormat === format) return
  trim.frameFormat = format
  writeFrameFormat(format)
  updateTrimFrameBar()
}

/** 「标记为裁剪封面」：记下当前画面时间点；再点一次可换成新画面。 */
function markTrimCoverFrame(): void {
  const item = trimSelected()
  if (!item || trimBusy()) return
  const sec = Number(clampSeconds($.trimVideo.currentTime || 0, trim.duration).toFixed(2))
  trim.coverMarkSec = sec
  trim.error = ''
  hideTrimDone()
  updateTrimFrameBar()
  toast(`已把 ${formatTimecode(sec)} 这一帧标为裁剪封面，开始裁剪时会自动写进成品`, 4200)
}

function clearTrimCoverMark(): void {
  if (trim.coverMarkSec == null) return
  trim.coverMarkSec = null
  updateTrimFrameBar()
  toast('已取消封面标记', 2000)
}

/** 导出当前帧：JPG / PNG，走主进程内置 ffmpeg，原画质。 */
async function exportTrimFrameNow(): Promise<void> {
  const item = trimSelected()
  if (!item || trimBusy()) return
  const timeSec = Number((Number($.trimVideo.currentTime) || 0).toFixed(3))
  trim.exporting = true
  trim.error = ''
  hideTrimDone()
  updateTrimFrameBar()
  updateTrimControls()
  try {
    const result = await api.exportTrimFrame({
      src: item.path,
      timeSec,
      format: trim.frameFormat,
      outDir: resolveTrimOutDir(item.path, trim.customOutDir),
      customBaseName: trim.customBaseName.trim() || undefined
    })
    if (result.ok && result.outputPath) {
      trim.lastOutPath = result.outputPath
      const dims =
        result.width && result.height ? ` · ${result.width}×${result.height}` : ''
      const size = sizeLabel(result.sizeBytes)
      showTrimDone({
        ok: true,
        label: '✓ 已导出当前帧：',
        pathText: fileNameOf(result.outputPath),
        meta: `（${result.format.toUpperCase()}${dims}${size ? ` · ${size}` : ''}）`,
        dirText: `输出目录：${dirNameOf(result.outputPath)}`,
        fullPath: result.outputPath
      })
      toast(`当前帧已导出：${fileNameOf(result.outputPath)}`, 4500)
    } else {
      const message = result.error || '导出当前帧失败'
      trim.error = message
      showTrimDone({
        ok: false,
        label: '✕ 导出当前帧失败：',
        pathText: message,
        meta: '',
        dirText: '',
        fullPath: ''
      })
      toast(`导出当前帧失败：${message}`, 6500)
    }
  } catch (err) {
    const message = (err as Error).message
    trim.error = message
    toast(`导出当前帧失败：${message}`, 6500)
  } finally {
    trim.exporting = false
    updateTrimFrameBar()
    updateTrimControls()
    updateTrimDock()
  }
}

/**
 * 「设为原视频封面」：把当前画面无损写成当前视频的 attached_pic 并原地保存。
 *
 * 关键：ffmpeg 要替换的就是 <video> 正在播放的同一个文件，Windows 上 Chromium 的
 * 媒体管线会一直占着文件句柄。所以先暂停、摘掉 src 并 load() 释放文件锁，等 60ms
 * 再调用主进程；无论成功失败都在 finally 里带缓存戳重新加载并回到原时间点。
 */
async function setTrimCoverNow(): Promise<void> {
  const item = trimSelected()
  if (!item || trimBusy()) return
  const video = $.trimVideo
  const targetPath = item.path
  const savedTime = Number(video.currentTime) || 0
  const coverTimeSec = Number(savedTime.toFixed(3))
  const wasPlaying = !video.paused
  const restoreDate = trim.restoreDate
  trim.settingCover = true
  trim.error = ''
  hideTrimDone()
  updateTrimFrameBar()
  updateTrimControls()

  // 1) 释放句柄：暂停 → 摘 src → load() → 等媒体管线松手
  video.pause()
  try {
    video.removeAttribute('src')
    video.load()
  } catch {
    /* 播放器还没挂载时忽略 */
  }
  await new Promise((resolve) => setTimeout(resolve, 60))

  try {
    // 2) 主进程原地覆盖（不改名、不新建子目录）
    const result = await api.setTrimCover({
      src: targetPath,
      coverTimeSec,
      restoreDate,
      inPlace: true
    })
    if (result.ok) {
      trim.lastOutPath = targetPath
      showTrimDone({
        ok: true,
        label: '✓ 已更新封面：',
        pathText: fileNameOf(targetPath),
        meta: `（${formatTimecode(coverTimeSec)}${result.dateRestored ? ' · 拍摄日期已恢复' : ''}）`,
        dirText: `位置：${dirNameOf(targetPath)}`,
        fullPath: targetPath,
        openLabel: '打开所在文件夹'
      })
      toast(`封面已原地更新：${fileNameOf(targetPath)}`, 4800)
    } else {
      const message = result.error || '更新封面失败'
      trim.error = message
      showTrimDone({
        ok: false,
        label: '✕ 更新封面失败：',
        pathText: message,
        meta: '',
        dirText: '',
        fullPath: ''
      })
      toast(`更新封面失败：${message}`, 6500)
    }
  } catch (err) {
    const message = (err as Error).message
    trim.error = message
    showTrimDone({
      ok: false,
      label: '✕ 更新封面失败：',
      pathText: message,
      meta: '',
      dirText: '',
      fullPath: ''
    })
    toast(`更新封面失败：${message}`, 6500)
  } finally {
    // 3) 文件已经换掉：带时间戳 query 重新加载，避免复用旧缓存，并回到原画面
    reloadTrimVideoAfterCover(targetPath, savedTime, wasPlaying)
    trim.settingCover = false
    updateTrimFrameBar()
    updateTrimControls()
    updateTrimDock()
  }
}

/** 原地覆盖后重新挂载 <video>：`?v=时间戳` 丢弃旧内容，metadata 就绪后回到原时间点。 */
function reloadTrimVideoAfterCover(sourcePath: string, atSec: number, resume: boolean): void {
  const video = $.trimVideo
  try {
    const mediaTarget = trim.usingPreview && trim.previewPath ? trim.previewPath : sourcePath
    video.src = api.pathToMediaURL(mediaTarget, Date.now())
    video.load()
  } catch (err) {
    trim.error = `播放器重新加载失败：${(err as Error).message}`
    return
  }
  const restore = (): void => {
    video.removeEventListener('loadedmetadata', restore)
    try {
      const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : atSec
      video.currentTime = Math.min(Math.max(0, atSec), max)
    } catch {
      /* 媒体还没就绪时忽略 */
    }
    if (resume) void video.play().catch(() => undefined)
  }
  video.addEventListener('loadedmetadata', restore)
}

function trimPercentOf(seconds: number): number {
  if (!(trim.duration > 0)) return 0
  return Math.min(100, Math.max(0, (seconds / trim.duration) * 100))
}

/** 播放器上方那行角标用的画幅标签（16:9 / 9:16 …）。 */
function trimAspectLabel(item: CompressItem): string {
  if (!(item.width > 0 && item.height > 0)) return '视频'
  const ratio = item.width / item.height
  const common: Array<[number, string]> = [
    [16 / 9, '16:9'],
    [9 / 16, '9:16'],
    [4 / 3, '4:3'],
    [3 / 2, '3:2'],
    [21 / 9, '21:9'],
    [1, '1:1']
  ]
  const near = common.find(([value]) => Math.abs(ratio - value) < 0.03)
  return near ? near[1] : `${item.width}:${item.height}`
}

let trimHoverTimer = 0
let trimHoverId = ''

function hideTrimHover(): void {
  window.clearTimeout(trimHoverTimer)
  trimHoverId = ''
  $.trimHover.classList.remove('is-open')
}

/** 左栏卡片 hover：全名 + 分辨率 / 帧率 / 编码 / 拍摄时间等详细信息。 */
function showTrimHover(card: HTMLElement, item: CompressItem): void {
  window.clearTimeout(trimHoverTimer)
  if (trimHoverId === item.id && $.trimHover.classList.contains('is-open')) return
  trimHoverTimer = window.setTimeout(() => {
    trimHoverId = item.id
    const codec = item.isH264 ? 'H.264' : 'HEVC'
    $.trimHover.innerHTML =
      `<div class="trim-hover-name">${escapeHtml(item.name)}</div>` +
      '<div class="trim-hover-grid">' +
      `<span>分辨率</span><b class="mono">${item.width} × ${item.height}</b>` +
      `<span>帧率</span><b class="mono">${Math.round(item.fps)} fps</b>` +
      `<span>编码</span><b>${codec} · ${item.bitDepth}bit</b>` +
      `<span>拍摄</span><b>${escapeHtml(formatLocal(item.shootDate))}</b>` +
      `<span>大小</span><b class="mono">${formatMB(sizeMB(item.size))}</b>` +
      `<span>时长</span><b class="mono">${formatTimecode(item.duration)}</b>` +
      '</div>'
    $.trimHover.classList.add('is-open')
    const rect = card.getBoundingClientRect()
    const width = $.trimHover.offsetWidth
    const height = $.trimHover.offsetHeight
    let left = rect.right + 12
    if (left + width > window.innerWidth - 10) left = Math.max(10, rect.left - width - 12)
    const top = Math.max(10, Math.min(rect.top - 4, window.innerHeight - height - 10))
    $.trimHover.style.left = `${Math.round(left)}px`
    $.trimHover.style.top = `${Math.round(top)}px`
  }, 240)
}

function renderTrimList(): void {
  hideTrimHover()
  const isEmpty = trim.queue.length === 0
  $.trimEmpty.classList.toggle('is-visible', isEmpty)
  $.trimList.classList.toggle('is-hidden', isEmpty)
  if (!isEmpty) {
    $.trimList.innerHTML = trim.queue
      .map((item) => {
        const selected = item.id === trim.selectedId
        const running = trim.running && selected
        const progress = running
          ? `<div class="clip-progress trim-item-progress"><div class="clip-progress-fill" data-trim-fill="${escapeHtml(item.id)}" style="width:${trim.percent}%"></div></div>`
          : ''
        return (
          `<div class="trim-item${selected ? ' is-selected' : ''}" data-trim-card="${escapeHtml(item.id)}">` +
          '<div class="trim-item-poster">' +
          `<span class="trim-item-ratio">${trimAspectLabel(item)}</span>` +
          '<span class="trim-item-check" aria-hidden="true">✓</span>' +
          '<span class="trim-item-glyph" aria-hidden="true">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M9.5 7.6v8.8l7-4.4z" /></svg>' +
          '</span>' +
          `<span class="trim-item-size">${formatMB(sizeMB(item.size))}</span>` +
          `<span class="trim-item-dur mono">${formatTimecode(item.duration)}</span>` +
          '</div>' +
          `<div class="trim-item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>` +
          progress +
          '</div>'
        )
      })
      .join('')
    $.trimList.querySelectorAll<HTMLDivElement>('[data-trim-card]').forEach((card) => {
      const item = trim.queue.find((entry) => entry.id === card.dataset.trimCard)
      card.addEventListener('click', () => {
        if (trim.running) return
        const id = card.dataset.trimCard ?? ''
        if (id && id !== trim.selectedId) void selectTrimItem(id)
      })
      if (item) {
        card.addEventListener('mouseenter', () => showTrimHover(card, item))
        card.addEventListener('mouseleave', hideTrimHover)
      }
    })
  }
  $.trimCount.textContent = isEmpty
    ? ''
    : `共 ${trim.queue.length} 条${trim.selectedId ? ' · 已载入 1 条' : ''}`
}

/** 进度只改那一条卡片里的细进度条，不重绘整张列表。 */
function updateTrimCardProgress(): void {
  const fill = $.trimList.querySelector<HTMLElement>('[data-trim-fill]')
  if (fill) fill.style.width = `${trim.percent}%`
}

function updateTrimPlayhead(): void {
  const now = $.trimVideo.currentTime || 0
  const ratio = trimPercentOf(now)
  $.trimHead.style.left = `${ratio}%`
  $.trimNow.textContent = formatTimecode(now)
  $.trimTrack.setAttribute('aria-valuenow', now.toFixed(1))
}

/** 时间轴下方的两个大时间戳：跟随手柄位置，靠近两端时向内对齐，太挤时上下错开。 */
function placeTrimTimeLabels(inRatio: number, outRatio: number): void {
  const tight = outRatio - inRatio < 18
  $.trimTimeRow.classList.toggle('is-tight', tight)
  const place = (node: HTMLElement, ratio: number, isStart: boolean): void => {
    const pct = Math.max(0, Math.min(100, ratio))
    node.style.left = `${pct}%`
    let transform = 'translateX(-50%)'
    if (tight) transform = isStart ? 'translateX(2px)' : 'translateX(calc(-100% - 2px))'
    else if (pct < 6) transform = 'translateX(0)'
    else if (pct > 94) transform = 'translateX(-100%)'
    node.style.transform = transform
  }
  place($.trimTimeIn, inRatio, true)
  place($.trimTimeOut, outRatio, false)
}

/** 只更新与拖动相关的几何与读数，拖拽时不重绘关键帧刻度，保证跟手。 */
function renderTrimTimeline(): void {
  const empty = !trimSelected() || trim.duration <= 0
  $.trimTrack.classList.toggle('is-empty', empty)
  $.trimTimeRow.classList.toggle('is-empty', empty)
  const inRatio = trimPercentOf(trim.inSec)
  const outRatio = trimPercentOf(trim.outSec)
  const keepRatio = Math.max(0, outRatio - inRatio)
  $.trimMarkIn.style.left = `${inRatio}%`
  $.trimMarkOut.style.left = `${outRatio}%`
  $.trimKeep.style.left = `${inRatio}%`
  $.trimKeep.style.width = `${keepRatio}%`
  $.trimCutLeft.style.width = `${inRatio}%`
  $.trimCutRight.style.left = `${outRatio}%`
  $.trimCutRight.style.width = `${Math.max(0, 100 - outRatio)}%`
  $.trimKeep.classList.toggle('is-narrow', keepRatio < 7)
  $.trimCutLeft.classList.toggle('is-narrow', inRatio < 7)
  $.trimCutRight.classList.toggle('is-narrow', 100 - outRatio < 7)
  placeTrimTimeLabels(inRatio, outRatio)
  $.trimTimeIn.textContent = formatTimecode(trim.inSec)
  $.trimTimeOut.textContent = formatTimecode(trim.outSec)
  $.trimTimeIn.title = `起点 ${formatTimecode(trim.inSec)}`
  $.trimTimeOut.title = `终点 ${formatTimecode(trim.outSec)}`
  const slice = Math.max(0, trim.outSec - trim.inSec)
  $.trimSliceV.textContent = trim.duration > 0 ? formatTimecode(slice) : '—'
  markKeyframeTicks()
}

/** 轨道上的关键帧刻度：起点 / 终点所在的关键帧常亮，拖动中的那一个高亮。 */
function markKeyframeTicks(): void {
  const activeSec = trim.drag ? (trim.drag.kind === 'in' ? trim.inSec : trim.outSec) : null
  $.trimKfLayer.querySelectorAll<HTMLElement>('.trim-kf-tick').forEach((tick) => {
    const time = Number(tick.dataset.time)
    tick.classList.toggle('is-in', Math.abs(time - trim.inSec) < 0.002)
    tick.classList.toggle('is-out', Math.abs(time - trim.outSec) < 0.002)
    tick.classList.toggle(
      'is-active',
      activeSec != null && Math.abs(time - activeSec) < 0.002
    )
  })
}

function renderTrimStage(): void {
  const item = trimSelected()
  const hasItem = Boolean(item)
  const duration = trim.duration > 0 ? trim.duration : 0
  const blank = trim.queue.length === 0
  $.trimLayout.classList.toggle('is-blank', blank)
  $.trimStage.classList.toggle('is-blank', blank)
  $.trimStageEmpty.classList.toggle('is-visible', blank)

  const kfText = trim.keyframesLoading
    ? '关键帧读取中…'
    : trim.keyframesError
      ? keyframeErrorText(trim.keyframesError)
      : trim.keyframes.length
        ? `关键帧 ${trim.keyframes.length} 个`
        : '关键帧 —'
  $.trimTrack.title = item ? `${kfText} · 拖动起点 / 终点，松手对齐最近关键帧` : ''
  $.trimTrack.setAttribute('aria-valuemax', duration ? duration.toFixed(1) : '0')
  renderTrimTimeline()
  updateTrimPlayhead()

  // 关键帧刻度：让「会吸到哪」有据可依
  $.trimKfLayer.innerHTML = trim.keyframes
    .map((time) => {
      const ratio = trimPercentOf(time)
      return `<span class="trim-kf-tick" data-time="${time}" style="left:${ratio}%"></span>`
    })
    .join('')

  // 播放器角标
  if (item) {
    $.trimPlayerTag.textContent = `${item.name} · ${item.width}×${item.height} · ${Math.round(
      item.fps
    )}fps · ${formatMB(sizeMB(item.size))}${trim.usingPreview ? ' · 兼容预览' : ''}`
  } else {
    $.trimPlayerTag.textContent = '—'
  }

  $.trimPlay.textContent = $.trimVideo.paused ? '▶ 播放' : '⏸ 暂停'
  const locked = !hasItem || trim.running
  ;[$.trimPlay, $.trimIn, $.trimOut, $.trimKfPrev, $.trimKfNext].forEach((button) => {
    button.disabled = locked
  })
  $.trimTrack.classList.toggle('is-locked', locked || duration <= 0)
  $.trimRestore.disabled = trim.running
  $.trimOutdir.disabled = trim.running
  updateTrimOutdir()
  updateTrimFrameBar()
  updateTrimControls()
  updateTrimDock()
}

function updateTrimControls(): void {
  const blocker = trimBlocker()
  const dragging = trim.drag != null
  $.trimStart.disabled = blocker !== '' || dragging
  $.trimStop.disabled = !trim.running
  $.trimStart.title = dragging
    ? '松开手柄后再开始裁剪'
    : blocker || '开始无损裁剪（Ctrl/⌘ + Enter）'
  $.trimStop.title = trim.running ? '停止并清理临时文件' : '当前没有裁剪任务'
  // 裁剪进行中，队列与输出目录的操作一并锁住，避免「点了没反应」
  ;[$.trimAdd, $.trimAddFiles, $.trimAddFolder, $.trimClear, $.trimOutdirBrowse].forEach((button) => {
    button.disabled = trim.running
    button.title = trim.running ? '正在裁剪，等这一条结束再操作' : ''
  })
  if (trim.running) closeTrimAddMenu()

  let text = ''
  let tone: 'muted' | 'busy' | 'error' = 'muted'
  if (trim.error) {
    text = `✕ ${trim.error}`
    tone = 'error'
  } else if (trim.running) {
    text = `正在无损裁剪：${trimSelected()?.name ?? ''} ${Math.round(
      trim.percent
    )}%（点「停止」可中断，临时文件会自动清理）`
    tone = 'busy'
  } else if (dragging) {
    const snapped = trim.drag?.kind === 'in' ? trim.inSec : trim.outSec
    text = `已吸附到关键帧 ${formatTimecode(snapped)}`
  } else if (blocker) {
    text = blocker
  } else if (trimSelected()) {
    if (trim.previewGenerating) {
      text = '正在为当前视频生成兼容预览画面（设点与裁剪仍无损处理原片）…'
    } else if (trim.usingPreview) {
      text = '已启用兼容预览画面 · 设点与裁剪仍无损处理原片'
    } else {
      text = trim.keyframes.length
        ? `关键帧 ${trim.keyframes.length} 个 · 拖动起点 / 终点调整保留段，松手自动对齐`
        : '拖动起点 / 终点调整保留段，松手自动对齐'
    }
  }
  $.trimHint.textContent = text
  $.trimHint.title = text
  $.trimHint.classList.toggle('is-busy', tone === 'busy')
  $.trimHint.classList.toggle('is-error', tone === 'error')
}

function updateTrimOutdir(): void {
  const item = trimSelected()
  // 输入框里只放用户自己的目录；留空就显示占位提示，空 = 默认 _裁剪。
  $.trimOutdir.value = trim.customOutDir
  const resolved = item ? resolveTrimOutDir(item.path, trim.customOutDir) : trim.customOutDir
  $.trimOutdir.title = resolved ? `实际输出到：${resolved}` : ''
}

function hideTrimDone(): void {
  $.trimDone.classList.remove('is-visible', 'is-error')
}

/** 完成条的统一内容：三种成功结果（裁剪 / 导出帧 / 设封面）和失败共用一套结构。 */
interface TrimDoneBanner {
  ok: boolean
  label: string
  pathText: string
  meta: string
  dirText: string
  fullPath: string
  /** 「打开…」按钮文案；省略时用「打开输出文件夹」（原地覆盖时改成「打开所在文件夹」） */
  openLabel?: string
}

/** 完成提示：成品文件名 + 输出目录两行 + 「打开输出文件夹」+ 收起按钮；失败时同一条横幅切成错误样式。 */
function showTrimDone(banner: TrimDoneBanner): void {
  const label = el<HTMLSpanElement>('b-trim-done-label')
  const meta = el<HTMLSpanElement>('b-trim-done-meta')
  const dirLine = el<HTMLDivElement>('b-trim-done-dir')
  const openBtn = el<HTMLButtonElement>('b-trim-open-folder')
  label.textContent = banner.label
  $.trimDonePath.textContent = banner.pathText
  $.trimDonePath.title = banner.fullPath || banner.pathText
  meta.textContent = banner.meta
  dirLine.textContent = banner.dirText
  openBtn.style.display = banner.ok && banner.fullPath ? '' : 'none'
  openBtn.textContent = banner.openLabel ?? '打开输出文件夹'
  $.trimDone.classList.toggle('is-error', !banner.ok)
  $.trimDone.classList.add('is-visible')
}

/** 裁剪完成 → 完成条内容（文件名、时长、是否恢复日期、起点是否被吸附）。 */
function trimDoneFromFinished(event: TrimFinishedPayload): TrimDoneBanner {
  if (!event.ok) {
    return {
      ok: false,
      label: '✕ 裁剪失败：',
      pathText: event.error,
      meta: '',
      dirText: '',
      fullPath: ''
    }
  }
  return {
    ok: true,
    label: '✓ 已完成：',
    pathText: fileNameOf(event.outPath),
    meta: `（${formatTimecode(event.outputDurationSec)}${
      event.dateRestored ? ' · 拍摄日期已恢复' : ''
    }${
      Math.abs(event.startSec - event.requestedStartSec) > 1e-3
        ? ` · 起点已吸附（${formatTimecode(event.requestedStartSec)} → ${formatTimecode(
            event.startSec
          )}）`
        : ''
    }）`,
    dirText: `输出目录：${dirNameOf(event.outPath)}`,
    fullPath: event.outPath
  }
}

function seekTrim(seconds: number): void {
  const video = $.trimVideo
  const target = clampSeconds(seconds, trim.duration)
  if (Number.isFinite(video.duration) && video.duration > 0) {
    try {
      video.currentTime = Math.min(target, video.duration)
    } catch {
      /* 媒体还没加载好时忽略 */
    }
  }
  updateTrimPlayhead()
  updateTrimControls()
}

function setTrimIn(): void {
  const item = trimSelected()
  if (!item || trim.running) return
  const raw = Number(clampSeconds($.trimVideo.currentTime || 0, trim.duration).toFixed(3))
  const next = snapTrimStart(trim.keyframes, raw, trim.outSec, trim.duration)
  trim.inSec = next
  if (!(trim.outSec > trim.inSec)) {
    trim.outSec = trim.duration > trim.inSec ? trim.duration : Number((trim.inSec + 0.1).toFixed(3))
  }
  trim.error = ''
  hideTrimDone()
  renderTrimStage()
  const moved = Math.abs(next - raw) > 0.05
  toast(
    `起点 ${formatTimecode(next)}${moved ? '（已对齐最近关键帧）' : ''}`,
    2400
  )
}

function setTrimOut(): void {
  const item = trimSelected()
  if (!item || trim.running) return
  const raw = Number(clampSeconds($.trimVideo.currentTime || 0, trim.duration).toFixed(3))
  const next = snapTrimEnd(trim.keyframes, raw, trim.inSec, trim.duration)
  trim.outSec = next
  if (!(trim.outSec > trim.inSec)) {
    trim.inSec = snapTrimStart(trim.keyframes, Math.max(0, next - TRIM_STEP_SEC), next, trim.duration)
  }
  trim.error = ''
  hideTrimDone()
  renderTrimStage()
  const moved = Math.abs(next - raw) > 0.05
  toast(
    `终点 ${formatTimecode(next)}${moved ? '（已对齐最近关键帧）' : ''}`,
    2400
  )
}

function nudgeTrim(delta: number): void {
  if (!trimSelected() || trim.running) return
  seekTrim(nudgeSeconds($.trimVideo.currentTime || 0, delta, trim.duration))
}

/** 逐帧微调（`,` / `.`）：按素材 `1/fps` 步进，fps 未知时按 30fps 兜底。 */
function nudgeTrimByFrame(direction: -1 | 1): void {
  const item = trimSelected()
  if (!item || trimBusy()) return
  const step = frameStepSeconds(item.fps)
  seekTrim(nudgeSeconds(Number($.trimVideo.currentTime) || 0, direction * step, trim.duration))
}

function jumpTrimKeyframe(direction: 'prev' | 'next'): void {
  if (!trimSelected() || trim.running) return
  if (!trim.keyframes.length) {
    toast(trim.keyframesLoading ? '正在读取关键帧，请稍候' : trim.keyframesError || '这条片子没有读到关键帧')
    return
  }
  // 容差按素材帧率算：currentTime 会被吸到帧边界，可能比关键帧晚半帧到一帧
  const tolerance = keyframeJumpTolerance(trimSelected()?.fps ?? 0)
  const target = stepToKeyframe(trim.keyframes, $.trimVideo.currentTime || 0, direction, tolerance)
  if (target == null) {
    toast(direction === 'next' ? '已经是最后一个关键帧了' : '已经是第一个关键帧了')
    return
  }
  seekTrim(target)
}

function toggleTrimPlay(): void {
  const video = $.trimVideo
  if (!trimSelected()) return
  if (video.paused) {
    void video.play().catch(() => toast('这个文件暂时播放不了，仍可设点裁剪'))
  } else {
    video.pause()
  }
  renderTrimStage()
}

function setTrimPlayerEmptyText(text: string): void {
  const span = $.trimPlayerEmpty.querySelector('span')
  if (span) span.textContent = text
  else $.trimPlayerEmpty.textContent = text
}

function clearTrimVideoElement(): void {
  const video = $.trimVideo
  video.pause()
  video.removeAttribute('src')
  video.load()
}

async function fallbackToTrimPreview(
  item: CompressItem,
  diag: { noVideoTrack?: boolean; errorCode?: number | null; errorMessage?: string }
): Promise<void> {
  if (trim.usingPreview || trim.previewGenerating) {
    const msg = formatTrimPlaybackError({
      ...diag,
      codec: item.codec,
      bitDepth: item.bitDepth
    })
    trim.error = msg
    setTrimPlayerEmptyText(msg)
    $.trimPlayerEmpty.classList.remove('is-hidden')
    updateTrimControls()
    return
  }

  const reqId = trim.playbackReqId
  trim.previewGenerating = true
  trim.error = ''
  clearTrimVideoElement()
  setTrimPlayerEmptyText('该视频编码不支持直接播放，正在生成兼容预览…')
  $.trimPlayerEmpty.classList.remove('is-hidden')
  updateTrimControls()

  let res: Awaited<ReturnType<typeof api.createTrimPreview>>
  try {
    res = await api.createTrimPreview(item.path)
  } catch (err) {
    res = { ok: false, previewPath: '', cached: false, error: (err as Error).message }
  }

  if (reqId !== trim.playbackReqId || trim.selectedId !== item.id) return
  trim.previewGenerating = false

  if (res.ok && res.previewPath) {
    trim.usingPreview = true
    trim.previewPath = res.previewPath
    trim.error = ''
    setTrimPlayerEmptyText('正在加载兼容预览画面…')
    $.trimVideo.src = api.pathToMediaURL(res.previewPath)
    $.trimVideo.load()
    renderTrimStage()
    return
  }

  if (res.stopped) return
  const msg = formatTrimPlaybackError({
    ...diag,
    codec: item.codec,
    bitDepth: item.bitDepth,
    previewError: res.error || '未能生成兼容预览'
  })
  trim.error = msg
  setTrimPlayerEmptyText(msg)
  $.trimPlayerEmpty.classList.remove('is-hidden')
  updateTrimControls()
}

function loadTrimVideo(item: CompressItem): void {
  const video = $.trimVideo
  trim.playbackReqId += 1
  trim.usingPreview = false
  trim.previewPath = ''
  trim.previewGenerating = false
  void api.cancelTrimPreview()
  setTrimPlayerEmptyText('正在加载视频画面…')
  $.trimPlayerEmpty.classList.add('is-hidden')
  try {
    video.src = api.pathToMediaURL(item.path)
    video.load()
  } catch (err) {
    const msg = formatTrimPlaybackError({
      errorMessage: (err as Error).message,
      codec: item.codec,
      bitDepth: item.bitDepth
    })
    trim.error = msg
    setTrimPlayerEmptyText(msg)
    $.trimPlayerEmpty.classList.remove('is-hidden')
  }
}

async function selectTrimItem(id: string): Promise<void> {
  const item = trim.queue.find((entry) => entry.id === id)
  if (!item) return
  trim.selectedId = id
  trim.duration = item.duration > 0 ? item.duration : 0
  trim.inSec = 0
  trim.outSec = trim.duration
  trim.drag = null
  trim.keyframes = []
  trim.keyframesError = ''
  trim.keyframesLoading = true
  trim.error = ''
  trim.finished = null
  trim.lastOutPath = ''
  // 换片：输出文件名与封面标记都跟着清掉，日期前缀等探测结果回来再填
  trim.customBaseName = ''
  trim.creationPrefix = ''
  trim.coverMarkSec = null
  hideTrimDone()
  loadTrimVideo(item)
  renderTrimList()
  renderTrimStage()

  let result: Awaited<ReturnType<typeof api.listTrimKeyframes>>
  try {
    result = await api.listTrimKeyframes(item.path)
  } catch (err) {
    result = { src: item.path, duration: 0, keyframes: [], error: (err as Error).message }
  }
  // 读取期间用户又点了别的卡片：丢掉这次的结果
  if (trim.selectedId !== id) return
  trim.keyframesLoading = false
  trim.creationPrefix = result.creationDatePrefix ?? ''
  if (result.error) {
    trim.keyframesError = result.error
    trim.keyframes = []
  } else {
    trim.keyframes = result.keyframes.slice().sort((a, b) => a - b)
    if (result.duration > 0) trim.duration = result.duration
    if (!(trim.outSec > 0)) trim.outSec = trim.duration
    if (trim.outSec > trim.duration && trim.duration > 0) trim.outSec = trim.duration
    if (trim.inSec > trim.outSec) trim.inSec = 0
    // 关键帧读得晚时，之前设的点（或默认片尾）在这里补一次吸附，保证界面上的值就是会裁出来的值。
    if (trim.keyframes.length) {
      trim.inSec = snapTrimStart(trim.keyframes, trim.inSec, trim.outSec, trim.duration)
      trim.outSec = snapTrimEnd(trim.keyframes, trim.outSec, trim.inSec, trim.duration)
    }
  }
  renderTrimStage()
}

async function addTrimPaths(paths: string[]): Promise<void> {
  if (!paths.length) return
  try {
    toast(`正在扫描 ${paths.length} 个路径…`, 1800)
    const scan = await api.scanPaths(paths, $.includeSubdir.checked)
    if (!scan.paths.length) {
      toast(scan.skippedLrf ? `未找到视频 · 已忽略 ${scan.skippedLrf} 个 .LRF 缓存` : '未检测到支持的视频文件')
      return
    }
    const known = new Set(trim.queue.map((item) => item.path.toLowerCase()))
    const fresh = scan.paths.filter((path) => !known.has(path.toLowerCase()))
    if (!fresh.length) {
      toast('这些视频已经在裁剪列表里了')
      return
    }
    toast(`正在探测 ${fresh.length} 个视频…`, 1800)
    const probed = await api.probeFiles(fresh)
    trim.queue.push(...probed)
    if (!trim.selectedId && probed[0]) {
      await selectTrimItem(probed[0].id)
    } else {
      renderTrimList()
    }
    toast(`已加入 ${probed.length} 条可裁剪视频`)
  } catch (err) {
    toast(`添加视频失败：${(err as Error).message}`, 5500)
  }
}

function updateTrimDock(): void {
  if (state.tab !== 'trim') return
  // 压片 / 恢复在跑时底部进度条归它们，裁剪页只用提示行说明「等它结束」
  if (state.running || state.recoveryRunning) return
  if (trim.running) {
    $.runLabel.textContent = `正在无损裁剪：${trimSelected()?.name ?? ''}`
    $.runStat.textContent = `${Math.round(trim.percent)}%`
    $.runBar.style.width = `${trim.percent}%`
    return
  }
  if (trim.finished?.ok) {
    $.runLabel.textContent = `裁剪完成：${trim.finished.name}`
    $.runStat.textContent = formatTimecode(trim.finished.outputDurationSec)
    $.runBar.style.width = '100%'
    return
  }
  const preview = trimPreview()
  if (trimSelected() && preview.ok) {
    $.runLabel.textContent = '就绪 · 可拖动起点 / 终点'
    $.runStat.textContent = ''
    $.runBar.style.width = '0%'
    return
  }
  $.runLabel.textContent = trim.queue.length
    ? '选中左侧卡片，设好起点 / 终点后开始裁剪'
    : '等待拖入视频…'
  $.runStat.textContent = ''
  $.runBar.style.width = '0%'
}

async function startTrim(): Promise<void> {
  const item = trimSelected()
  if (!item) {
    toast('先在左侧列表中选中一条视频')
    return
  }
  if (trim.drag) {
    toast('先松开时间轴上的手柄')
    return
  }
  const blocker = trimBlocker()
  if (blocker) {
    toast(blocker, 5200)
    return
  }
  const preview = trimPreview()
  if (!preview.ok) {
    toast(preview.reason, 5200)
    return
  }
  const outDir = resolveTrimOutDir(item.path, trim.customOutDir)
  trim.running = true
  trim.percent = 0
  trim.error = ''
  trim.finished = null
  trim.lastOutPath = ''
  hideTrimDone()
  $.trimVideo.pause()
  renderTrimList()
  renderTrimStage()
  updateTrimDock()
  // 裁剪一开始就把「开始批量处理」禁掉（引擎已互斥，界面同步提示原因）
  updateStartButtons()
  $.runBar.style.width = '0%'
  $.runStat.textContent = '0%'
  $.runLabel.textContent = `正在无损裁剪：${item.name}`

  let result: Awaited<ReturnType<typeof api.startTrim>>
  try {
    // 传给引擎的是「用户设的原始入点/出点」，吸附由引擎自己算（界面预览只是同语义的预告）
    result = await api.startTrim({
      src: item.path,
      startSec: trim.inSec,
      endSec: trim.outSec,
      snap: TRIM_ENGINE_SNAP,
      outDir,
      restoreDate: trim.restoreDate,
      customBaseName: trim.customBaseName.trim() || undefined,
      coverTimeSec: trim.coverMarkSec ?? undefined
    })
  } catch (err) {
    trim.running = false
    trim.error = `启动裁剪失败：${(err as Error).message}`
    renderTrimList()
    renderTrimStage()
    toast(trim.error, 6000)
    return
  }
  if (!result.ok) {
    trim.running = false
    trim.error = result.error || '启动裁剪失败'
    renderTrimList()
    renderTrimStage()
    toast(trim.error, 6000)
  }
}

function stopTrim(): void {
  if (!trim.running) return
  $.runLabel.textContent = '正在停止并清理临时文件…'
  void api.stopTrim()
}

function openTrimOutput(): void {
  const target = trim.lastOutPath || trim.finished?.outPath || ''
  if (!target) {
    toast('还没有裁剪好的成品')
    return
  }
  void api.openOutput({ dir: dirNameOf(target), revealPath: target })
}

function handleTrimKey(action: TrimKeyAction): void {
  switch (action) {
    case 'set-in':
      setTrimIn()
      break
    case 'set-out':
      setTrimOut()
      break
    case 'step-back':
      nudgeTrim(-TRIM_STEP_SEC)
      break
    case 'step-forward':
      nudgeTrim(TRIM_STEP_SEC)
      break
    case 'frame-back':
      nudgeTrimByFrame(-1)
      break
    case 'frame-forward':
      nudgeTrimByFrame(1)
      break
    case 'kf-prev':
      jumpTrimKeyframe('prev')
      break
    case 'kf-next':
      jumpTrimKeyframe('next')
      break
    case 'toggle-play':
      toggleTrimPlay()
      break
  }
}

/** 时间轴：点空白处定位播放头；拖起点 / 终点手柄实时改区间，松手吸附关键帧。 */
function bindTrimTimeline(): void {
  const track = $.trimTrack

  const timeFromClientX = (clientX: number, rect: DOMRect): number => {
    if (!(rect.width > 0) || !(trim.duration > 0)) return 0
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    return ratio * trim.duration
  }

  let seeking = false
  track.addEventListener('pointerdown', (event) => {
    if (!trimSelected() || trim.running || trim.duration <= 0) return
    if ((event.target as Element | null)?.closest?.('.trim-handle')) return
    seeking = true
    try {
      track.setPointerCapture(event.pointerId)
    } catch {
      /* 合成事件 / 指针已失效时忽略 */
    }
    seekTrim(timeFromClientX(event.clientX, track.getBoundingClientRect()))
  })
  track.addEventListener('pointermove', (event) => {
    if (!seeking) return
    seekTrim(timeFromClientX(event.clientX, track.getBoundingClientRect()))
  })
  const stopSeek = (event: PointerEvent): void => {
    if (!seeking) return
    seeking = false
    try {
      track.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已释放 */
    }
  }
  track.addEventListener('pointerup', stopSeek)
  track.addEventListener('pointercancel', stopSeek)

  const bindHandle = (handle: HTMLElement, kind: 'in' | 'out'): void => {
    let active = false
    let startX = 0
    let startSec = 0
    let rect: DOMRect | null = null

    const apply = (clientX: number): void => {
      if (!rect || !(trim.duration > 0)) return
      const delta = ((clientX - startX) / Math.max(1, rect.width)) * trim.duration
      const raw = Math.max(0, Math.min(trim.duration, Number((startSec + delta).toFixed(3))))
      // 拖动过程中直接吸附到关键帧：手柄、画面、读数始终是「会裁出来的位置」
      let sec = raw
      if (trim.keyframes.length) {
        sec =
          kind === 'in'
            ? snapTrimStart(trim.keyframes, raw, trim.outSec, trim.duration)
            : snapTrimEnd(trim.keyframes, raw, trim.inSec, trim.duration)
      }
      if (kind === 'in') trim.inSec = sec
      else trim.outSec = sec
      trim.drag = { kind, rawSec: sec }
      try {
        $.trimVideo.currentTime = sec
      } catch {
        /* 媒体还没加载好时忽略 */
      }
      $.trimNow.textContent = formatTimecode(sec)
      renderTrimTimeline()
      updateTrimControls()
    }

    handle.addEventListener('pointerdown', (event) => {
      if (!trimSelected() || trim.running || !(trim.duration > 0)) return
      event.preventDefault()
      event.stopPropagation()
      active = true
      startX = event.clientX
      startSec = kind === 'in' ? trim.inSec : trim.outSec
      rect = track.getBoundingClientRect()
      trim.drag = { kind, rawSec: startSec }
      handle.classList.add('is-dragging')
      try {
        handle.setPointerCapture(event.pointerId)
      } catch {
        /* 指针捕获不可用时仍靠 pointermove 的 active 标记 */
      }
      updateTrimControls()
    })
    handle.addEventListener('pointermove', (event) => {
      if (!active) return
      event.preventDefault()
      apply(event.clientX)
    })

    const finish = (event: PointerEvent): void => {
      if (!active) return
      active = false
      handle.classList.remove('is-dragging')
      try {
        handle.releasePointerCapture(event.pointerId)
      } catch {
        /* 指针已释放 */
      }
      const snapped = kind === 'in' ? trim.inSec : trim.outSec
      trim.drag = null
      trim.error = ''
      hideTrimDone()
      seekTrim(snapped)
      renderTrimStage()
      toast(`${kind === 'in' ? '起点' : '终点'}已吸附关键帧 ${formatTimecode(snapped)}`, 1800)
    }
    handle.addEventListener('pointerup', finish)
    handle.addEventListener('pointercancel', finish)
  }

  bindHandle($.trimMarkIn, 'in')
  bindHandle($.trimMarkOut, 'out')
}

function bindTrimEvents(): void {
  $.trimAdd.addEventListener('click', (event) => {
    event.stopPropagation()
    toggleTrimAddMenu()
  })
  $.trimAddFiles.addEventListener('click', async () => {
    closeTrimAddMenu()
    await addTrimPaths(await api.chooseFiles())
  })
  $.trimAddFolder.addEventListener('click', async () => {
    closeTrimAddMenu()
    const dir = await api.chooseFolder()
    if (dir) await addTrimPaths([dir])
  })
  document.addEventListener('click', (event) => {
    if (!$.trimAddMenu.classList.contains('is-open')) return
    const target = event.target as Node | null
    if (target && ($.trimAddMenu.contains(target) || $.trimAdd.contains(target))) return
    closeTrimAddMenu()
  })
  el<HTMLButtonElement>('b-trim-empty-files').addEventListener('click', async () => {
    await addTrimPaths(await api.chooseFiles())
  })
  el<HTMLButtonElement>('b-trim-empty-folder').addEventListener('click', async () => {
    const dir = await api.chooseFolder()
    if (dir) await addTrimPaths([dir])
  })
  bindDropzone(el<HTMLDivElement>('b-trim-empty-zone'), (paths) => void addTrimPaths(paths))
  $.trimClear.addEventListener('click', () => {
    if (trim.running) return
    trim.queue = []
    trim.selectedId = ''
    trim.keyframes = []
    trim.duration = 0
    trim.inSec = 0
    trim.outSec = 0
    trim.drag = null
    trim.finished = null
    trim.lastOutPath = ''
    trim.error = ''
    trim.customBaseName = ''
    trim.creationPrefix = ''
    trim.coverMarkSec = null
    trim.playbackReqId += 1
    trim.usingPreview = false
    trim.previewPath = ''
    trim.previewGenerating = false
    void api.cancelTrimPreview()
    clearTrimVideoElement()
    setTrimPlayerEmptyText(DEFAULT_TRIM_EMPTY_TEXT)
    $.trimPlayerEmpty.classList.remove('is-hidden')
    hideTrimDone()
    renderTrimList()
    renderTrimStage()
    updateTrimDock()
  })

  $.trimPlay.addEventListener('click', toggleTrimPlay)
  $.trimList.addEventListener('scroll', hideTrimHover, { passive: true })
  window.addEventListener('resize', hideTrimHover)
  $.trimIn.addEventListener('click', setTrimIn)
  $.trimOut.addEventListener('click', setTrimOut)
  $.trimKfPrev.addEventListener('click', () => jumpTrimKeyframe('prev'))
  $.trimKfNext.addEventListener('click', () => jumpTrimKeyframe('next'))
  $.trimRestore.addEventListener('change', () => {
    trim.restoreDate = $.trimRestore.checked
    renderTrimStage()
  })
  $.trimOutdir.addEventListener('input', () => {
    if (trim.running) return
    trim.customOutDir = $.trimOutdir.value
  })
  $.trimOutdir.addEventListener('change', () => {
    if (trim.running) return
    trim.customOutDir = $.trimOutdir.value.trim()
    updateTrimOutdir()
  })
  $.trimOutdirBrowse.addEventListener('click', async () => {
    const dir = await api.chooseFolder()
    if (!dir) return
    trim.customOutDir = dir
    updateTrimOutdir()
    toast(`输出目录改为：${dir}`, 2600)
  })
  /* ---- 输出文件名 ---- */
  $.trimOutName.addEventListener('input', () => {
    if (trimBusy()) return
    trim.customBaseName = $.trimOutName.value
  })
  $.trimOutName.addEventListener('change', () => {
    if (trimBusy()) return
    trim.customBaseName = $.trimOutName.value.trim()
    $.trimOutName.value = trim.customBaseName
  })
  $.trimNameDate.addEventListener('click', applyTrimDatePrefix)
  /* ---- 画帧工具条：导出当前帧 / 标记封面 / 设为原视频封面 ---- */
  $.trimExportFrame.addEventListener('click', () => void exportTrimFrameNow())
  $.trimFrameFmt.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest?.(
      'button[data-fmt]'
    ) as HTMLButtonElement | null
    if (!button) return
    if (button.disabled) return
    setTrimFrameFormat(button.dataset.fmt === 'png' ? 'png' : 'jpg')
  })
  $.trimCoverClear.addEventListener('click', (event) => {
    event.stopPropagation()
    clearTrimCoverMark()
  })
  $.trimCoverClear.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    clearTrimCoverMark()
  })
  $.trimMarkCover.addEventListener('click', (event) => {
    if ((event.target as Element | null)?.closest?.('.trim-cover-clear')) return
    markTrimCoverFrame()
  })
  $.trimSetCover.addEventListener('click', () => void setTrimCoverNow())
  $.trimDoneClose.addEventListener('click', hideTrimDone)
  $.trimStart.addEventListener('click', () => void startTrim())
  $.trimStop.addEventListener('click', stopTrim)
  el<HTMLButtonElement>('b-trim-open-folder').addEventListener('click', openTrimOutput)

  $.trimVideo.addEventListener('loadedmetadata', () => {
    const selected = trimSelected()
    if (selected && selected.width > 0 && $.trimVideo.videoWidth === 0) {
      void fallbackToTrimPreview(selected, { noVideoTrack: true })
      return
    }
    setTrimPlayerEmptyText(DEFAULT_TRIM_EMPTY_TEXT)
    $.trimPlayerEmpty.classList.add('is-hidden')
    const mediaDuration = Number($.trimVideo.duration)
    if (!(trim.duration > 0) && Number.isFinite(mediaDuration)) trim.duration = mediaDuration
    if (!(trim.outSec > 0)) trim.outSec = trim.duration
    renderTrimStage()
  })
  $.trimVideo.addEventListener('timeupdate', updateTrimPlayhead)
  $.trimVideo.addEventListener('play', () => {
    $.trimPlay.textContent = '⏸ 暂停'
  })
  $.trimVideo.addEventListener('pause', () => {
    $.trimPlay.textContent = '▶ 播放'
  })
  $.trimVideo.addEventListener('error', () => {
    // 原地设封面或主动清空 src 期间没有媒体源，这段空窗期不是真的播放失败
    if (trim.settingCover || !$.trimVideo.getAttribute('src')) return
    const selected = trimSelected()
    const mediaErr = $.trimVideo.error
    const diag = {
      errorCode: mediaErr?.code ?? null,
      errorMessage: mediaErr?.message ?? ''
    }
    if (selected && !trim.usingPreview && !trim.previewGenerating) {
      void fallbackToTrimPreview(selected, diag)
      return
    }
    const msg = formatTrimPlaybackError({
      ...diag,
      codec: selected?.codec,
      bitDepth: selected?.bitDepth
    })
    setTrimPlayerEmptyText(msg)
    $.trimPlayerEmpty.classList.remove('is-hidden')
    trim.error = msg
    updateTrimControls()
  })
  bindTrimTimeline()
}

/* ------------------------------------------------------------------ */
/* start / stop                                                        */
/* ------------------------------------------------------------------ */

async function startCompress(): Promise<void> {
  if (state.running || state.recoveryRunning || !state.ffmpeg?.ready) return
  // 裁剪与压片互斥：引擎里已经拦了，界面也要说清楚为什么点不动。
  if (trim.running) {
    toast('正在无损裁剪，等这一条结束再开始压片', 5000)
    return
  }
  // 启动瞬间 ffmpeg 可能还在后台校验：按钮已禁用，但快捷键仍可能触发，这里再拦一道。
  if (state.ffmpeg.pending) {
    toast('正在检测 ffmpeg，请稍候再开始')
    return
  }
  const targets = state.queue.filter((item) => item.checked && !item.error)
  if (!targets.length) {
    toast('队列中没有勾选的文件')
    return
  }
  if (state.params.preserve_metadata) {
    const missing = targets.filter((item) => item.shootDate == null)
    if (missing.length && !window.confirm(`${missing.length} 个文件无可用拍摄日期。\n继续将不写入拍摄日期，也不修改系统文件时间。仍要继续？`)) {
      return
    }
  }
  const layout = {
    mode: state.outCfg.mode,
    dir: state.outCfg.dir,
    subdir: state.outCfg.subdir,
    suffix: state.outCfg.suffix
  }
  const overwrites = targets.filter((item) =>
    wouldOverwriteSource(item.path, layout, state.settings.protectOriginal)
  )
  if (overwrites.length) {
    const names = overwrites
      .slice(0, 5)
      .map((item) => item.name)
      .join('、')
    const more = overwrites.length > 5 ? ` 等 ${overwrites.length} 个文件` : ''
    if (
      !window.confirm(
        `输出会覆盖原片${more}：\n${names}\n\n覆盖后无法撤销，确定继续？`
      )
    ) {
      return
    }
  }
  const payload = {
    items: targets.map((item) => ({
      id: item.id,
      path: item.path,
      date: item.shootDate,
      name: item.name
    })),
    params: state.params,
    settings: {
      outputMode: state.outCfg.mode,
      customDir: state.outCfg.dir,
      subdir: state.outCfg.subdir,
      suffix: state.outCfg.suffix,
      openFolder: $.openFolder.checked,
      protectOriginal: state.settings.protectOriginal
    }
  }
  state.running = true
  state.stopRequested = false
  targets.forEach((item) => {
    item.progress = 0
    item.error = ''
    item.statusState = 'ready'
    item.statusText = '正在压制…'
  })
  renderCards()
  updateStartButtons()
  $.runLabel.textContent = `准备处理 ${targets.length} 个文件…`
  $.runBar.style.width = '0%'
  let result
  try {
    result = await api.startCompress(payload)
  } catch (err) {
    state.running = false
    targets.forEach((item) => {
      item.statusState = 'ready'
      item.statusText = '等待处理'
    })
    updateStartButtons()
    renderCards()
    toast(`启动压制失败：${(err as Error).message}`)
    return
  }
  if (!result.ok) {
    state.running = false
    targets.forEach((item) => {
      item.statusState = 'ready'
      item.statusText = '等待处理'
    })
    updateStartButtons()
    renderCards()
    toast(result.error || '启动压制失败')
    return
  }
  $.runStat.textContent = `0 / ${targets.length}`
}

async function startRecovery(mode: 'A' | 'B'): Promise<void> {
  if (state.recoveryRunning || state.running) return
  if (trim.running) {
    toast('正在无损裁剪，等这一条结束再开始恢复', 5000)
    return
  }
  const pool = mode === 'A' ? state.modeA : state.modeB
  const targets = pool.filter((item) => item.checked && item.targetDate != null)
  if (!targets.length) {
    toast('没有勾选可恢复的条目（缺失日期的请先手动指定）')
    return
  }
  state.recoveryRunning = true
  state.activeRecoveryMode = mode
  state.stopRequested = false
  $.runBar.style.width = '0%'
  $.runStat.textContent = `0 / ${targets.length}`
  updateStartButtons()
  targets.forEach((item) => {
    item.progress = 0
    item.error = ''
  })
  renderRecovery()
  let result
  try {
    result = await api.startRecovery(targets, mode)
  } catch (err) {
    state.recoveryRunning = false
    state.activeRecoveryMode = null
    updateStartButtons()
    toast(`启动恢复失败：${(err as Error).message}`)
    return
  }
  if (!result.ok) {
    state.recoveryRunning = false
    state.activeRecoveryMode = null
    updateStartButtons()
    toast(result.error || '启动恢复失败')
  }
}

/* ------------------------------------------------------------------ */
/* drag & drop                                                         */
/* ------------------------------------------------------------------ */

function pathsFromDrop(event: DragEvent): string[] {
  const files = Array.from(event.dataTransfer?.files ?? [])
  return files.map((file) => api.getPathForFile(file)).filter(Boolean)
}

function bindDropzone(
  element: HTMLElement,
  onPaths: (paths: string[]) => void,
  onHint?: (active: boolean) => void
): void {
  let depth = 0
  element.addEventListener('dragenter', (event) => {
    event.preventDefault()
    event.stopPropagation()
    depth += 1
    element.classList.add('is-dragover')
    onHint?.(true)
  })
  element.addEventListener('dragover', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  })
  element.addEventListener('dragleave', (event) => {
    event.preventDefault()
    event.stopPropagation()
    depth = Math.max(0, depth - 1)
    if (depth === 0) {
      element.classList.remove('is-dragover')
      onHint?.(false)
    }
  })
  element.addEventListener('drop', (event) => {
    event.preventDefault()
    event.stopPropagation()
    depth = 0
    element.classList.remove('is-dragover')
    onHint?.(false)
    const paths = pathsFromDrop(event)
    if (paths.length) onPaths(paths)
  })
}

async function dropToBWell(kind: 'source' | 'output', paths: string[]): Promise<void> {
  if (!paths.length) return
  const first = paths[0]
  const ext = first.toLowerCase().split('.').pop() || ''
  const candidateDir = ['mp4', 'mov', 'm4v', 'mkv'].includes(ext) ? dirNameOf(first) : first
  if (kind === 'source') {
    state.sourceDir = candidateDir
    $.srcDirLabel.textContent = candidateDir
    saveSettings({ customDir: state.settings.customDir })
  } else {
    state.outputDir = candidateDir
    $.outDirLabel.textContent = candidateDir
  }
  await scanModeB()
}

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

let appVersion = ''

function setMaximizedUi(maximized: boolean): void {
  const button = el<HTMLButtonElement>('b-win-max')
  button.classList.toggle('is-maximized', maximized)
  const label = maximized ? '还原' : '最大化'
  button.title = label
  button.setAttribute('aria-label', label)
}

function setAppMenu(open: boolean): void {
  const menu = el<HTMLDivElement>('b-app-menu')
  const button = el<HTMLButtonElement>('b-app-menu-btn')
  menu.classList.toggle('is-open', open)
  button.classList.toggle('is-open', open)
  button.setAttribute('aria-expanded', String(open))
}

/** 当前页签的「打开视频」入口：菜单和 Ctrl+O 共用。 */
function openFilesForActiveTab(): void {
  if (state.tab === 'compress') {
    void api.chooseFiles().then((paths) => addPaths(paths))
  } else if (state.tab === 'trim') {
    void api.chooseFiles().then((paths) => addTrimPaths(paths))
  } else {
    void api.chooseFiles().then((paths) => addRecoveryA(paths))
  }
}

/* ---------------------------- 添加视频 ▾ ---------------------------- */

let addMenuTrigger: HTMLElement | null = null

function closeAddMenu(): void {
  $.addMenu.classList.remove('is-open')
  addMenuTrigger?.setAttribute('aria-expanded', 'false')
  addMenuTrigger = null
}

function openAddMenu(trigger: HTMLElement): void {
  // 菜单用 fixed 定位，挂在哪个按钮下面就把菜单贴到那个按钮下面
  $.addMenu.classList.add('is-open')
  trigger.setAttribute('aria-expanded', 'true')
  addMenuTrigger = trigger
  const rect = trigger.getBoundingClientRect()
  const width = $.addMenu.offsetWidth || 210
  const height = $.addMenu.offsetHeight || 84
  const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.left))
  const below = rect.bottom + 6
  const top = below + height > window.innerHeight - 10 ? Math.max(10, rect.top - height - 6) : below
  $.addMenu.style.left = `${Math.round(left)}px`
  $.addMenu.style.top = `${Math.round(top)}px`
}

function toggleAddMenu(trigger: HTMLElement): void {
  if (addMenuTrigger === trigger && $.addMenu.classList.contains('is-open')) closeAddMenu()
  else openAddMenu(trigger)
}

/* ------------------------- 裁剪页 添加视频 ▾ ------------------------- */

function closeTrimAddMenu(): void {
  $.trimAddMenu.classList.remove('is-open')
  $.trimAdd.setAttribute('aria-expanded', 'false')
}

function openTrimAddMenu(): void {
  if (trim.running) return
  $.trimAddMenu.classList.add('is-open')
  $.trimAdd.setAttribute('aria-expanded', 'true')
  const rect = $.trimAdd.getBoundingClientRect()
  const width = $.trimAddMenu.offsetWidth || 200
  const height = $.trimAddMenu.offsetHeight || 84
  const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.left))
  const below = rect.bottom + 6
  const top = below + height > window.innerHeight - 10 ? Math.max(10, rect.top - height - 6) : below
  $.trimAddMenu.style.left = `${Math.round(left)}px`
  $.trimAddMenu.style.top = `${Math.round(top)}px`
}

function toggleTrimAddMenu(): void {
  if ($.trimAddMenu.classList.contains('is-open')) closeTrimAddMenu()
  else openTrimAddMenu()
}

async function pickForAdd(kind: 'files' | 'folder'): Promise<void> {
  closeAddMenu()
  if (state.running) return
  if (kind === 'files') {
    await addPaths(await api.chooseFiles())
    return
  }
  const dir = await api.chooseFolder()
  if (dir) await addPaths([dir])
}

function bindStaticEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      const raw = button.dataset.tab
      const tab: UiState['tab'] =
        raw === 'recovery' ? 'recovery' : raw === 'trim' ? 'trim' : 'compress'
      state.tab = tab
      document.body.classList.toggle('tab-trim', tab === 'trim')
      closeTrimAddMenu()
      document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((node) => {
        node.classList.toggle('is-active', node === button)
      })
      $.panelCompress.classList.toggle('is-active', tab === 'compress')
      $.panelRecovery.classList.toggle('is-active', tab === 'recovery')
      $.panelTrim.classList.toggle('is-active', tab === 'trim')
      $.dockTab1.style.display = tab === 'compress' ? 'flex' : 'none'
      $.dockTab2.style.display = tab === 'recovery' ? 'flex' : 'none'
      $.dockTab3.style.display = tab === 'trim' ? 'flex' : 'none'
      // 离开裁剪页时把播放器停下来，别在后台偷偷出声
      if (tab !== 'trim' && !$.trimVideo.paused) $.trimVideo.pause()
      if (tab === 'recovery') {
        setDrawer(false)
        $.runBar.style.width = trim.running ? `${trim.percent}%` : '0%'
        if (!state.recoveryRunning) {
          $.runLabel.textContent = trim.running
            ? '无损裁剪仍在后台进行，切回「无损裁剪」看进度'
            : '点击「开始恢复」或「开始原片恢复」找回拍摄日期'
          $.runStat.textContent = trim.running ? `${Math.round(trim.percent)}%` : '不重新编码'
        }
      } else if (tab === 'trim') {
        setDrawer(false)
        renderTrimList()
        renderTrimStage()
        updateTrimDock()
      } else if (state.running) {
        // 正在压制：底部进度由压制进度事件继续驱动
      } else if (trim.running) {
        $.runLabel.textContent = '无损裁剪仍在后台进行，切回「无损裁剪」查看进度'
        $.runStat.textContent = `${Math.round(trim.percent)}%`
        $.runBar.style.width = `${trim.percent}%`
      } else {
        renderCards()
      }
    })
  })

  $.addBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    if (state.running) return
    toggleAddMenu($.addBtn)
  })
  $.emptyAdd.addEventListener('click', (event) => {
    event.stopPropagation()
    if (state.running) return
    toggleAddMenu($.emptyAdd)
  })
  $.addMenu.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((item) => {
    item.addEventListener('click', () => void pickForAdd(item.dataset.add === 'folder' ? 'folder' : 'files'))
  })
  document.addEventListener('click', (event) => {
    if (!$.addMenu.classList.contains('is-open')) return
    const target = event.target as Node | null
    if (target && ($.addMenu.contains(target) || $.addBtn.contains(target) || $.emptyAdd.contains(target))) return
    closeAddMenu()
  })

  $.includeSubdir.addEventListener('change', () => {
    saveSettings({ includeSubdir: $.includeSubdir.checked })
  })
  $.openFolder.addEventListener('change', () => saveSettings({ openFolder: $.openFolder.checked }))
  $.preferFn.addEventListener('change', () => saveSettings({ preferFilename: $.preferFn.checked }))

  el<HTMLButtonElement>('b-clear-queue').addEventListener('click', () => {
    if (state.running) return
    state.queue = []
    renderCards()
  })
  el<HTMLButtonElement>('b-check-all').addEventListener('click', () => {
    if (state.running || !state.queue.length) return
    const allChecked = state.queue.every((item) => item.checked)
    state.queue.forEach((item) => {
      item.checked = !allChecked
      item.userTouched = true
    })
    applyRisk()
    renderCards()
    if (!allChecked) refreshSampling()
  })

  $.startBtn.addEventListener('click', () => void startCompress())
  $.stopBtn.addEventListener('click', () => {
    state.stopRequested = true
    $.runLabel.textContent = '正在停止并清理临时文件…'
    void api.stopCompress()
  })
  $.stopRecoverBtn.addEventListener('click', () => {
    state.stopRequested = true
    $.runLabel.textContent = '正在停止并清理临时文件…'
    void api.stopRecovery()
  })

  el<HTMLButtonElement>('b-open-drawer').addEventListener('click', () => setDrawer(true))
  el<HTMLButtonElement>('b-close-drawer').addEventListener('click', () => setDrawer(false))
  $.drawerMask.addEventListener('click', () => setDrawer(false))

  const drawerInputs = [
    'bw-encoder', 'bw-bitdepth', 'bw-crf', 'bw-maxrate-en', 'bw-maxrate',
    'bw-fps', 'bw-res', 'bw-speed', 'bw-audio', 'bw-subdir', 'bw-suffix',
    'bw-meta', 'bw-anti', 'bw-outmode', 'bw-protect'
  ]
  drawerInputs.forEach((id) => {
    const node = el<HTMLInputElement | HTMLSelectElement>(id)
    node.addEventListener('input', onDrawerEdit)
    node.addEventListener('change', onDrawerEdit)
  })
  el<HTMLButtonElement>('bw-custom-browse').addEventListener('click', async () => {
    const dir = await api.chooseFolder()
    if (!dir) return
    $.customDir.value = dir
    onDrawerEdit()
  })
  el<HTMLButtonElement>('bw-save').addEventListener('click', async () => {
    const preset = currentPreset()
    if (!preset) return
    if (state.accel === 'gpu' && isGpuEncoder(state.params.encoder)) {
      preset.gpu_params = { ...state.params }
      state.presets = await api.savePresets(state.presets)
      toast(`已保存显卡参数到「${preset.name}」`)
    } else {
      preset.params = { ...state.params }
      state.presets = await api.savePresets(state.presets)
      toast(`已保存到「${preset.name}」`)
    }
    renderPresets()
  })
  el<HTMLButtonElement>('bw-reset').addEventListener('click', async () => {
    if (!window.confirm('恢复当前预设的默认参数？输出设置（目录、后缀、覆盖保护）不会变。')) return
    state.params = presetParamsFor(currentPreset())
    syncDrawer()
    renderPresets()
    renderSummary()
    applyRisk()
    renderCards()
    refreshSampling()
    toast('已恢复当前预设的默认参数')
  })

  $.accelCpu.addEventListener('click', () => setAccel('cpu'))
  $.accelGpu.addEventListener('click', () => setAccel('gpu'))
  $.gpuStatus.addEventListener('click', () => {
    if (!state.gpu) {
      toast('正在检测显卡编码…')
      return
    }
    if (!state.gpu.vendor) {
      toast(state.gpu.label, 5000)
      return
    }
    toast(
      `显卡加速 · ${gpuVendorLabel(state.gpu.vendor)} · H.265 ${
        state.gpu.hevc10 ? '支持 10bit' : '仅 8bit'
      } · H.264 ${state.gpu.h264 ? '可用' : '不可用'}`,
      6000
    )
  })

  el<HTMLButtonElement>('b-mode-a').addEventListener('click', () => setRecoveryMode('A'))
  el<HTMLButtonElement>('b-mode-b').addEventListener('click', () => setRecoveryMode('B'))
  el<HTMLButtonElement>('b-a-pick').addEventListener('click', async () => {
    const paths = await api.chooseFiles()
    await addRecoveryA(paths)
  })
  $.aClear.addEventListener('click', () => {
    if (state.recoveryRunning) return
    state.modeA = []
    state.selectedA = ''
    renderRecovery()
    toast('已清空待恢复列表')
  })
  $.bClear.addEventListener('click', () => {
    if (state.recoveryRunning) return
    state.modeB = []
    state.selectedB = ''
    renderRecovery()
    toast('已清空配对列表')
  })
  el<HTMLButtonElement>('b-a-manual').addEventListener('click', () => {
    const item = state.modeA.find((entry) => entry.id === state.selectedA) ?? state.modeA[0]
    if (!item) return toast('请先加入一条成品')
    openDateModal('A', item.id)
  })
  el<HTMLButtonElement>('b-a-run').addEventListener('click', () => void startRecovery('A'))
  el<HTMLButtonElement>('b-b-run').addEventListener('click', () => void startRecovery('B'))
  el<HTMLButtonElement>('b-b-src-browse').addEventListener('click', () => void pickSourceDir())
  el<HTMLButtonElement>('b-b-out-browse').addEventListener('click', () => void pickOutputDir())
  el<HTMLButtonElement>('b-b-src').addEventListener('click', () => {
    const item = state.modeB.find((entry) => entry.id === state.selectedB) ?? state.modeB[0]
    if (!item) return toast('请先扫描出成品')
    void openSourceModal(item.id)
  })
  el<HTMLButtonElement>('b-b-date').addEventListener('click', () => {
    const item = state.modeB.find((entry) => entry.id === state.selectedB) ?? state.modeB[0]
    if (!item) return toast('请先扫描出成品')
    openDateModal('B', item.id)
  })
  $.bRecursive.addEventListener('change', () => {
    if (state.sourceDir && state.outputDir) scanModeBDebounced()
  })

  // 自绘顶栏：窗口控制 + 应用菜单
  el<HTMLButtonElement>('b-win-min').addEventListener('click', () => void api.minimizeWindow())
  el<HTMLButtonElement>('b-win-max').addEventListener('click', () => void api.toggleMaximizeWindow())
  el<HTMLButtonElement>('b-win-close').addEventListener('click', () => void api.closeWindow())

  const appMenu = el<HTMLDivElement>('b-app-menu')
  const appMenuButton = el<HTMLButtonElement>('b-app-menu-btn')
  appMenuButton.addEventListener('click', (event) => {
    event.stopPropagation()
    setAppMenu(!appMenu.classList.contains('is-open'))
  })
  appMenu.querySelectorAll<HTMLButtonElement>('[data-app-menu]').forEach((item) => {
    item.addEventListener('click', () => {
      setAppMenu(false)
      switch (item.dataset.appMenu) {
        case 'open':
          openFilesForActiveTab()
          break
        case 'drawer':
          setDrawer(true)
          break
        case 'guide':
          el<HTMLDivElement>('b-modal-guide').classList.add('is-open')
          break
        case 'devtools':
          void api.toggleDevTools()
          break
        case 'about':
          toast(appVersion ? `ClipPress · 轻压影匣 v${appVersion}` : 'ClipPress · 轻压影匣', 5000)
          break
        case 'quit':
          void api.quitApp()
          break
      }
    })
  })
  document.addEventListener('click', (event) => {
    if (!appMenu.classList.contains('is-open')) return
    const target = event.target as Node | null
    if (target && (appMenu.contains(target) || appMenuButton.contains(target))) return
    setAppMenu(false)
  })

  // 顶栏拖拽区双击最大化 / 还原（窗口按钮与页签不参与）
  el<HTMLElement>('b-titlebar').addEventListener('dblclick', (event) => {
    const target = event.target as HTMLElement | null
    if (target?.closest('button, .pill-nav, .win-controls, .app-menu')) return
    void api.toggleMaximizeWindow()
  })

  document.querySelectorAll<HTMLButtonElement>('[data-bclose]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.bclose
      if (id) el<HTMLDivElement>(id).classList.remove('is-open')
    })
  })
  el<HTMLDivElement>('b-modal-date').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) el<HTMLDivElement>('b-modal-date').classList.remove('is-open')
  })
  el<HTMLDivElement>('b-modal-src').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) el<HTMLDivElement>('b-modal-src').classList.remove('is-open')
  })

  ;[$.dateInput, $.hh, $.mm, $.ss].forEach((node) => {
    node.addEventListener('input', updateDatePreview)
    node.addEventListener('change', updateDatePreview)
  })
  el<HTMLButtonElement>('b-dp-parse').addEventListener('click', () => runSmartParse(true))
  $.smartInput.addEventListener('paste', () => window.setTimeout(() => runSmartParse(true), 20))
  $.smartInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      runSmartParse(true)
    }
  })
  $.smartInput.addEventListener('blur', () => runSmartParse(true))
  el<HTMLButtonElement>('b-dp-prev').addEventListener('click', () => {
    if (!state.lastManualDate) return toast('还没有手动指定过日期')
    const parsed = parseSmartDateInput(state.lastManualDate)
    if (!parsed.ok) return toast(parsed.reason)
    $.dateInput.value = parsed.date
    $.hh.value = parsed.hh
    $.mm.value = parsed.mm
    $.ss.value = parsed.ss
    updateDatePreview()
  })
  el<HTMLButtonElement>('b-dp-now').addEventListener('click', () => setPickerFromEpoch(Date.now()))
  $.dateOk.addEventListener('click', confirmManualDate)

  $.ffmpegStatus.addEventListener('click', () => {
    if (state.ffmpeg) toast(state.ffmpeg.message, 6000)
  })

  bindDropzone($.compressDrop, (paths) => void addPaths(paths))
  bindDropzone($.paneA, (paths) => void addRecoveryA(paths))
  bindDropzone(el<HTMLDivElement>('b-well-src'), (paths) => void dropToBWell('source', paths))
  bindDropzone(el<HTMLDivElement>('b-well-out'), (paths) => void dropToBWell('output', paths))
  bindDropzone($.trimDrop, (paths) => void addTrimPaths(paths))
  bindTrimEvents()

  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null
    const editable = Boolean(target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName))
    // 窗口级快捷键：输入框里也要生效
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'i' || event.key === 'I')) {
      event.preventDefault()
      void api.toggleDevTools()
      return
    }
    if ((event.ctrlKey || event.metaKey) && (event.key === 'q' || event.key === 'Q')) {
      event.preventDefault()
      void api.quitApp()
      return
    }
    // 裁剪页优先吃掉自己的快捷键（I/O/←/→/Shift+←/→/空格），其余照旧
    if (state.tab === 'trim') {
      const action = trimKeyAction(event, { editable })
      if (action) {
        event.preventDefault()
        handleTrimKey(action)
        return
      }
    }
    if (editable) return
    if ((event.key === 'i' || event.key === 'I') && !event.ctrlKey && !event.metaKey && !event.altKey && state.tab === 'compress') {
      setDrawer(!$.drawer.classList.contains('is-open'))
    } else if (event.key === 'Escape') {
      setDrawer(false)
      setAppMenu(false)
      closeAddMenu()
      closeTrimAddMenu()
      closeCSelect()
      document.querySelectorAll<HTMLDivElement>('.modal-mask.is-open').forEach((mask) => mask.classList.remove('is-open'))
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      if (state.tab === 'compress') void startCompress()
      else if (state.tab === 'trim') void startTrim()
      else void startRecovery(state.recoveryMode)
    } else if ((event.ctrlKey || event.metaKey) && (event.key === 'o' || event.key === 'O')) {
      event.preventDefault()
      openFilesForActiveTab()
    }
  })

  window.addEventListener('resize', () => {
    const width = window.innerWidth
    document.body.classList.toggle('compact', width < 960)
  })
}

/**
 * 试压进度：只改对应卡片的那一条细进度条和角标，不重绘整张列表
 * （列表重绘会打断勾选动画，也在 3 段并行时刷得太频繁）。
 */
function updateSampleProgress(item: CompressItem): void {
  const card = $.cardList.querySelector(`[data-card="${item.id}"]`)
  if (!card) return
  const fill = card.querySelector('.clip-progress.is-sample .clip-progress-fill') as HTMLElement | null
  if (fill) fill.style.width = `${item.sampleProgress}%`
  const tag = card.querySelector('.save-tag')
  if (tag) {
    const current = tag.textContent ?? ''
    tag.textContent = current.replace(/试压[^·]*·/, `试压 ${Math.round(item.sampleProgress)}% ·`)
  }
}

function bindIpcEvents(): void {
  api.onWindowMaximized((maximized) => setMaximizedUi(maximized))
  void api.isWindowMaximized().then(setMaximizedUi)
  api.onGpuDetected((gpu) => applyGpuInfo(gpu, true))

  api.onEstimateProgress((event) => {
    const item = state.queue.find((entry) => entry.path === event.path)
    if (!item || item.sampleState !== 'running') return
    // 进度只增不减，避免并行段之间来回跳
    if (event.percent <= item.sampleProgress) return
    item.sampleProgress = Math.min(99.5, event.percent)
    updateSampleProgress(item)
  })

  // 后台 ffmpeg 探测完成后主进程推送最终状态：状态条从「检测 ffmpeg…」更新为真实版本 / 10bit。
  api.onFfmpegStatus((status) => {
    setFfmpegStatus(status)
    logStartup('renderer:ffmpeg-status', {
      ready: status.ready,
      pending: status.pending,
      source: status.source,
      has10Bit: status.has10BitX265,
      text: $.ffmpegStatus.querySelector('.status-text')?.textContent ?? ''
    })
  })

  api.onCompressProgress((event) => {
    const item = state.queue.find((entry) => entry.id === event.itemId)
    if (item) {
      item.progress = event.percent
      if (event.phase === 'start') {
        item.statusText = '正在压制…'
        item.statusState = 'ready'
      } else if (event.phase === 'done') {
        item.progress = 100
        item.afterSize = event.afterSize ?? item.afterSize
        item.statusState = 'ok'
        item.statusText = '完成 · 拍摄日期已保留'
      } else if (event.phase === 'error') {
        item.statusState = 'error'
        item.statusText = event.error || '压制失败'
        item.error = event.error || '压制失败'
      } else if (event.phase === 'stopped') {
        item.statusText = '已停止，临时文件已清理'
      }
      renderCards()
    }
    $.runLabel.textContent =
      event.phase === 'start'
        ? `正在压制：${event.name}`
        : event.phase === 'done'
          ? `完成：${event.name}`
          : `正在压制：${event.name}`
    $.runStat.textContent = `${event.index} / ${event.total}`
    $.runBar.style.width = `${event.overallPercent}%`
  })

  api.onCompressFinished((event) => {
    state.running = false
    updateStartButtons()
    $.runBar.style.width = event.stopped ? '0%' : '100%'
    $.runStat.textContent = `${event.ok} / ${event.total}`
    if (event.stopped) {
      $.runLabel.textContent = '已停止并清理临时文件'
      toast('已停止并清理临时文件')
    } else if (event.fail) {
      $.runLabel.textContent = `完成 ${event.ok} 条，失败 ${event.fail} 条`
      toast(`处理结束：成功 ${event.ok} 条，失败 ${event.fail} 条`, 5500)
    } else {
      $.runLabel.textContent = '全部处理完成！拍摄日期已保留'
      toast(event.outputDirs.length ? '全部压制完成，输出目录已准备好' : '全部压制完成')
    }
    renderCards()
    refreshSampling()
  })

  api.onRecoveryProgress((event) => {
    const mode = state.activeRecoveryMode ?? 'A'
    const item = findRecovery(mode, event.itemId)
    if (item) {
      item.progress = event.percent
      item.elapsed = event.elapsed ?? item.elapsed
      if (event.phase === 'start') item.status = '正在找回拍摄日期…'
      else if (event.phase === 'done') {
        item.progress = 100
        item.action = 'none'
        item.needsRemux = false
        item.layers = { container: 'ok', apple: 'ok', fs: 'ok' }
        item.status = '拍摄日期已找回'
        item.dateSource = '已写入 +08:00'
      } else if (event.phase === 'error') {
        item.error = event.error || '恢复失败'
        item.status = item.error
      } else if (event.phase === 'stopped') {
        item.status = '已停止，临时文件已清理'
      }
      renderRecovery()
    }
    $.runLabel.textContent = `正在恢复：${event.name}`
    $.runStat.textContent = `${event.index} / ${event.total}`
    $.runBar.style.width = `${event.overallPercent}%`
  })

  api.onRecoveryFinished((event) => {
    state.recoveryRunning = false
    state.activeRecoveryMode = null
    updateStartButtons()
    $.runBar.style.width = event.stopped ? '0%' : '100%'
    $.runStat.textContent = `${event.ok} / ${event.total}`
    if (event.stopped) {
      $.runLabel.textContent = '已停止并清理临时文件'
      toast('已停止并清理临时文件')
    } else if (event.fail) {
      $.runLabel.textContent = `恢复完成 ${event.ok} 条，失败 ${event.fail} 条`
      toast(`恢复结束：成功 ${event.ok} 条，失败 ${event.fail} 条`, 5500)
    } else {
      $.runLabel.textContent = '拍摄日期恢复完成'
      toast('拍摄日期已全部同步')
    }
    renderRecovery()
    updateTrimControls()
  })

  /* ---- 无损裁剪：每条进度复用压制那条底部进度 + 卡片里的细进度条 ---- */

  api.onTrimProgress((event) => {
    if (event.phase === 'done') trim.percent = 100
    else if (event.phase === 'progress') trim.percent = event.percent
    else if (event.phase === 'start') trim.percent = 0
    if (event.phase === 'start' || event.phase === 'progress') {
      trim.running = true
      if (state.tab === 'trim') {
        $.runLabel.textContent = `正在无损裁剪：${event.name}`
        $.runStat.textContent = `${Math.round(trim.percent)}%`
        $.runBar.style.width = `${trim.percent}%`
      }
      // 'start' 时补一次列表重绘，卡片里的细进度条才会出现
      if (event.phase === 'start') renderTrimList()
      updateTrimCardProgress()
      updateTrimControls()
    }
  })

  api.onTrimFinished((event) => {
    trim.running = false
    trim.finished = event
    if (event.ok) {
      trim.percent = 100
      trim.error = ''
      trim.lastOutPath = event.outPath
      showTrimDone(trimDoneFromFinished(event))
      toast(
        event.dateRestored
          ? `无损裁剪完成，拍摄日期已恢复：${event.name}`
          : `无损裁剪完成：${event.name}`,
        5500
      )
    } else if (event.stopped) {
      trim.percent = 0
      trim.error = ''
      hideTrimDone()
      toast('已停止并清理临时文件')
    } else {
      trim.percent = 0
      trim.error = event.error || '裁剪失败'
      trim.lastOutPath = ''
      showTrimDone(trimDoneFromFinished(event))
      toast(`裁剪失败：${trim.error}`, 7000)
    }
    renderTrimList()
    renderTrimStage()
    updateTrimDock()
    updateStartButtons()
    // 裁剪一结束就补一次试压调度（裁剪期间试压是暂停的）
    refreshSampling()
  })
}

async function boot(): Promise<void> {
  fillRange($.hh, 23)
  fillRange($.mm, 59)
  fillRange($.ss, 59)
  el<HTMLDivElement>('b-guide-cards').innerHTML = GUIDE_CARDS.map(
    (card) =>
      `<div class="guide-card"><span class="layer-pill ok">${escapeHtml(card.badge)}</span>` +
      `<h4>${escapeHtml(card.title)}</h4><ol>` +
      card.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('') +
      '</ol></div>'
  ).join('')

  initCustomSelects()
  bindStaticEvents()
  bindIpcEvents()
  initHelpEngine()
  logStartup('renderer:events-bound')

  try {
    const startup = await api.getStartupState()
    appVersion = startup.version
    logStartup('renderer:startup-state', {
      ready: startup.ffmpeg.ready,
      pending: startup.ffmpeg.pending,
      source: startup.ffmpeg.source
    })
    state.presets = startup.presets.map((preset) => ({
      ...preset,
      ...(STORY_META[preset.id] ?? {})
    }))
    state.settings = startup.settings
    state.lastManualDate = startup.settings.lastManualDate || ''
    state.accel =
      startup.settings.accel === 'gpu' && startup.ffmpeg.gpu?.vendor ? 'gpu' : 'cpu'
    state.outCfg = {
      mode: startup.settings.outputMode,
      dir: startup.settings.customDir,
      subdir: startup.settings.subdir,
      suffix: startup.settings.suffix
    }
    $.includeSubdir.checked = startup.settings.includeSubdir
    $.openFolder.checked = startup.settings.openFolder
    $.preferFn.checked = startup.settings.preferFilename
    state.presetIdx = 0
    // 先落地 ffmpeg / 显卡状态，再按当前 CPU/显卡模式取预设参数
    setFfmpegStatus(startup.ffmpeg)
    state.params = presetParamsFor(state.presets[0])
    syncDrawer()
    renderPresets()
    renderSummary()
    applyRisk()
    renderCards()
    renderRecovery()
    renderTrimList()
    renderTrimStage()
    if (startup.settings.customDir) $.customDir.value = startup.settings.customDir
    logStartup('renderer:ready')
    window.requestAnimationFrame(() => logStartup('renderer:first-frame'))
  } catch (err) {
    toast(`初始化失败：${(err as Error).message}`, 8000)
  }
}

void boot()
