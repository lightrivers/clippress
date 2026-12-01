import path from 'node:path'
import { app, BrowserWindow, Menu, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { createFfmpegRuntime } from './ffmpeg-runtime'
import type { LocateEnv } from './ffmpeg-locator'
import { abortAllJobs, pushFfmpegStatus, pushGpuInfo, registerIpc } from './ipc'
import { Store } from './store'
import { attachRendererTiming, markStartup } from './startup-timing'

const APP_ID = 'io.github.lightrivers.clippress'

markStartup('main:module-load')

app.setName('ClipPress')
app.setAppUserModelId(APP_ID)

let mainWindow: BrowserWindow | null = null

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
  mainWindow = new BrowserWindow({
    width: 1060,
    height: 700,
    minWidth: 880,
    minHeight: 620,
    backgroundColor: '#F6F3EC',
    title: 'ClipPress · 轻压影匣',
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
    buildMenu()
    await createWindow()
    markStartup('window:create-done')
    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length === 0) await createWindow()
    })
  })

  app.on('before-quit', () => {
    abortAllJobs()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
