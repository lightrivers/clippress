import path from 'node:path'
import { app, BrowserWindow, Menu, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { detectGpuEncoders } from '../core/gpu'
import { locateFfmpeg } from './ffmpeg-locator'
import { abortAllJobs, registerIpc, setGpuInfo } from './ipc'
import { Store } from './store'

const APP_ID = 'io.github.lightrivers.clippress'

app.setName('ClipPress')
app.setAppUserModelId(APP_ID)

let mainWindow: BrowserWindow | null = null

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

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })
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

  const store = new Store()
  const { status, tools } = await locateFfmpeg()
  registerIpc({ win: mainWindow, store, tools, ffmpeg: status })

  // 显卡检测异步进行，绝不阻塞窗口显示；检测完再通过 IPC 通知渲染进程。
  void (async () => {
    if (!status.ready) {
      setGpuInfo({ vendor: null, hevc: false, hevc10: false, h264: false, label: '缺少 ffmpeg，无法检测显卡' })
      return
    }
    try {
      setGpuInfo(await detectGpuEncoders(tools))
    } catch {
      setGpuInfo({ vendor: null, hevc: false, hevc10: false, h264: false, label: '显卡检测失败' })
    }
  })()

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    await mainWindow.loadURL(devUrl)
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    buildMenu()
    await createWindow()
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
