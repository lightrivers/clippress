import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, screen, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { createFfmpegRuntime } from './ffmpeg-runtime'
import type { LocateEnv } from './ffmpeg-locator'
import { abortAllJobs, pushFfmpegStatus, pushGpuInfo, registerIpc } from './ipc'
import { registerMediaProtocol, registerMediaScheme } from './media-protocol'
import { cleanupPreviewCache } from '../core/trim-preview'
import { Store } from './store'
import { attachRendererTiming, markStartup } from './startup-timing'
import { IPC } from '../shared/ipc'

const APP_ID = 'io.github.lightrivers.clippress'

markStartup('main:module-load')

registerMediaScheme()
app.setName('ClipPress')
app.setAppUserModelId(APP_ID)

let mainWindow: BrowserWindow | null = null

const DEFAULT_WINDOW_WIDTH = 1060
const DEFAULT_WINDOW_HEIGHT = 700

interface SavedWindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

function windowStateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}

/** 读取上次窗口位置/大小；坏文件或越界时回退到默认值，绝不让窗口跑到屏幕外。 */
function loadWindowState(): SavedWindowState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(windowStateFile(), 'utf-8')) as Partial<SavedWindowState>
    const width = Math.min(4096, Math.max(880, Number(raw.width) || DEFAULT_WINDOW_WIDTH))
    const height = Math.min(3000, Math.max(620, Number(raw.height) || DEFAULT_WINDOW_HEIGHT))
    const x = Number.isFinite(raw.x) ? Math.round(Number(raw.x)) : undefined
    const y = Number.isFinite(raw.y) ? Math.round(Number(raw.y)) : undefined
    if (x != null && y != null) {
      const visible = screen.getAllDisplays().some(({ workArea }) => {
        const overlapW =
          Math.min(x + width, workArea.x + workArea.width) - Math.max(x, workArea.x)
        const overlapH =
          Math.min(y + height, workArea.y + workArea.height) - Math.max(y, workArea.y)
        return overlapW >= 120 && overlapH >= 80
      })
      if (!visible) return { width, height, maximized: raw.maximized === true }
    }
    return { x, y, width, height, maximized: raw.maximized === true }
  } catch {
    return null
  }
}

function saveWindowState(win: BrowserWindow): void {
  try {
    const bounds = win.getNormalBounds()
    const state: SavedWindowState = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: win.isMaximized()
    }
    fs.mkdirSync(path.dirname(windowStateFile()), { recursive: true })
    fs.writeFileSync(windowStateFile(), JSON.stringify(state))
  } catch {
    // 窗口状态只是便利功能，写失败不影响主流程。
  }
}

/** 定位候选目录所需的 Electron 环境信息（locator 本身不依赖 electron）。 */
function locateEnv(): LocateEnv {
  return {
    platform: process.platform,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    cwd: process.cwd()
  }
}

function buildMenu(): void {
  if (process.platform === 'darwin') {
    const template: MenuItemConstructorOptions[] = [
      {
        label: 'ClipPress',
        submenu: [
          { role: 'about', label: '关于 ClipPress' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 ClipPress' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: '退出 ClipPress' }
        ]
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '拷贝' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' }
        ]
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { role: 'togglefullscreen', label: '全屏' }
        ]
      }
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  } else {
    Menu.setApplicationMenu(null)
  }
}

async function createWindow(): Promise<void> {
  markStartup('window:create-start')
  const saved = loadWindowState()
  mainWindow = new BrowserWindow({
    width: saved?.width ?? DEFAULT_WINDOW_WIDTH,
    height: saved?.height ?? DEFAULT_WINDOW_HEIGHT,
    ...(saved?.x != null && saved?.y != null ? { x: saved.x, y: saved.y } : {}),
    minWidth: 880,
    minHeight: 620,
    backgroundColor: '#F5F2EE',
    title: 'ClipPress · 轻压影匣',
    // 无边框 + 渲染层自绘顶栏：Windows 上不再出现原生标题栏/菜单黑条。
    // thickFrame 保留系统缩放边框与阴影，窗口仍可从四边拖拽改变大小。
    frame: false,
    thickFrame: true,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })

  const pushMaximized = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(IPC.windowMaximized, mainWindow.isMaximized())
  }
  mainWindow.on('maximize', pushMaximized)
  mainWindow.on('unmaximize', pushMaximized)
  mainWindow.on('enter-full-screen', pushMaximized)
  mainWindow.on('leave-full-screen', pushMaximized)

  // 记住窗口位置/大小：移动、缩放、最大化后防抖落盘；关闭前再存一次。
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  const saveSoon = (): void => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow)
    }, 300)
  }
  mainWindow.on('resize', saveSoon)
  mainWindow.on('move', saveSoon)
  mainWindow.on('maximize', saveSoon)
  mainWindow.on('unmaximize', saveSoon)
  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow)
  })

  if (saved?.maximized) mainWindow.maximize()

  markStartup('window:created')
  attachRendererTiming(mainWindow)

  // 后台任务的闸门：窗口真正显示后才放行。
  // 6 个显卡测试编码会和首屏绘制抢 CPU，抢在前面会把 ready-to-show 拖后几百毫秒
  //（改前实测最慢一次从 ~0.8s 拖到 3.9s）；ffmpeg 的 -version 探测同理，让首屏先画。
  let releaseWindowGate: () => void = () => undefined
  const windowShown = new Promise<void>((resolve) => {
    releaseWindowGate = resolve
  })

  const store = new Store()
  markStartup('store:ready')

  // 关键改造：ffmpeg 只做同步的文件存在检查就给出「初步可用」状态，
  // 版本 / 10bit / 显卡检测全部丢到后台，窗口内容立刻开始加载。
  const runtime = createFfmpegRuntime({
    env: locateEnv(),
    waitForWindow: () => windowShown,
    onStatus: (status) => {
      markStartup('ffmpeg:probe-done', {
        ready: status.ready,
        source: status.source,
        has10Bit: status.has10BitX265
      })
      pushFfmpegStatus(status)
    },
    onGpu: (gpu) => {
      markStartup('gpu:detected', { vendor: gpu.vendor, label: gpu.label })
      pushGpuInfo(gpu)
    }
  })

  // 窗口一可见就开始后台探测：先补版本 / 10bit（状态条从「检测 ffmpeg…」变成真实版本），
  // 探测结束后才开始显卡检测（runtime 内部串行），两段都不占首屏。
  let windowGateFallback: ReturnType<typeof setTimeout> | null = null
  let backgroundStarted = false
  const startBackgroundWork = (): void => {
    if (windowGateFallback) {
      clearTimeout(windowGateFallback)
      windowGateFallback = null
    }
    if (backgroundStarted) return
    backgroundStarted = true
    releaseWindowGate()
    markStartup('ffmpeg:probe-start')
    runtime.start()
  }
  // 兜底：某些平台/隐藏窗口可能不触发 ready-to-show，别让后台探测永远不跑。
  windowGateFallback = setTimeout(() => {
    markStartup('window:gate-fallback')
    startBackgroundWork()
  }, 5000)
  windowGateFallback.unref?.()

  mainWindow.once('ready-to-show', () => {
    markStartup('window:ready-to-show')
    mainWindow?.show()
    markStartup('window:shown')
    startBackgroundWork()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.on('did-finish-load', () => markStartup('load:did-finish-load'))
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
  })

  // tools 延迟解析：IPC 立即注册，需要 ffmpeg 的 handler 内部 await 就绪。
  registerIpc({
    win: mainWindow,
    store,
    tools: runtime.toolsAsync,
    ffmpeg: runtime.status,
    whenFfmpegReady: runtime.whenReady
  })
  markStartup('ipc:registered')

  const preliminary = runtime.status()
  markStartup('ffmpeg:preliminary', {
    ready: preliminary.ready,
    source: preliminary.source,
    pending: preliminary.pending
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  markStartup('load:start')
  if (devUrl) {
    await mainWindow.loadURL(devUrl)
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
  markStartup('load:done')
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    markStartup('app:second-instance')
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    markStartup('app:ready')
    registerMediaProtocol()
    buildMenu()
    await createWindow()
    markStartup('window:create-done')
    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length === 0) await createWindow()
    })
  })

  app.on('before-quit', () => {
    abortAllJobs()
    cleanupPreviewCache()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
