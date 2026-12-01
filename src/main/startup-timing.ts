import fs from 'node:fs'
import type { BrowserWindow } from 'electron'

/**
 * 启动耗时诊断。
 *
 * 只有设置了环境变量 `CLIPPRESS_STARTUP_LOG` 才会记录（值可以是日志文件路径，
 * 也可以是 `1` / `console` 表示只打到 stdout），正常启动没有任何额外开销。
 *
 * 每条日志记录「自 Electron 主进程创建」的毫秒数（`process.uptime()` 反推），
 * 这样双击启动时主进程自身的加载时间也算在内，比在 app ready 处打点更接近用户感受。
 */
const LOG_TARGET = (process.env['CLIPPRESS_STARTUP_LOG'] ?? '').trim()
const FILE_TARGET =
  LOG_TARGET.length > 0 && LOG_TARGET !== '1' && LOG_TARGET.toLowerCase() !== 'console'
    ? LOG_TARGET
    : ''
const ENABLED = LOG_TARGET.length > 0

const PROCESS_START_EPOCH = Date.now() - Math.round(process.uptime() * 1000)

/** 渲染进程是否需要发送启动计时（由 preload 透出给页面）。 */
export const startupTimingEnabled = ENABLED

function append(line: string): void {
  if (!FILE_TARGET) return
  try {
    fs.appendFileSync(FILE_TARGET, `${line}\n`, 'utf-8')
  } catch {
    /* 诊断日志写失败不能影响启动 */
  }
}

/** 记录一个启动节点；`extra` 会作为 JSON 附在行尾。 */
export function markStartup(name: string, extra?: Record<string, unknown>): void {
  if (!ENABLED) return
  const now = Date.now()
  const delta = now - PROCESS_START_EPOCH
  const suffix = extra && Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : ''
  const line = `${now}\t+${delta}ms\t${name}${suffix}`
  console.log(`[startup] ${line}`)
  append(line)
}

/** 把渲染进程的启动计时（console 里的 `[startup]` 行）转发进同一个日志文件。 */
export function attachRendererTiming(win: BrowserWindow): void {
  if (!ENABLED) return
  win.webContents.on('console-message', (event) => {
    const message = (event as unknown as { message?: string }).message ?? ''
    if (!message.includes('[startup]')) return
    const now = Date.now()
    append(`${now}\t+${now - PROCESS_START_EPOCH}ms\trenderer\t${message}`)
  })
}
