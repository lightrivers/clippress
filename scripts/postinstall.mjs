#!/usr/bin/env node
/**
 * Electron 45 不再通过自身 postinstall 自动下载运行时。
 * - 本地 npm install 后自动补下载，保证 npm run dev / electron . 可直接用；
 * - CI 里 electron-builder 会自行下载对应平台 Electron，跳过以节省时间。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.env.CI === 'true' || process.env.CLIPPRESS_SKIP_ELECTRON_DOWNLOAD === '1') {
  console.log('[clippress postinstall] CI / 显式跳过 Electron 下载（electron-builder 会按需准备）')
  process.exit(0)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const installer = path.join(root, 'node_modules', 'electron', 'install.js')
if (!fs.existsSync(installer)) {
  console.log('[clippress postinstall] 未找到 electron/install.js，跳过')
  process.exit(0)
}

const result = spawnSync(process.execPath, [installer], { stdio: 'inherit' })
if (result.error) {
  console.error(`[clippress postinstall] Electron 下载失败：${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 0)
