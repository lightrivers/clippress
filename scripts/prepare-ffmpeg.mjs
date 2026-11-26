#!/usr/bin/env node
/**
 * ClipPress · 内置 FFmpeg 准备脚本
 *
 * 把 ffmpeg / ffprobe 放进 resources/bin/，供 electron-builder 的
 * extraResources 打进安装包（运行时路径 <app>/resources/bin）。
 *
 * 用法：
 *   node scripts/prepare-ffmpeg.mjs                        # 按当前平台/架构自动判断
 *   node scripts/prepare-ffmpeg.mjs --platform win32       # Windows x64
 *   node scripts/prepare-ffmpeg.mjs --platform darwin-arm64
 *   node scripts/prepare-ffmpeg.mjs --platform darwin-x64
 *
 * 选项：
 *   --platform <win32|darwin-arm64|darwin-x64>
 *   --allow-cross   允许为「非本机平台」准备二进制（只做文件头静态校验，无法执行验证）
 *   --help
 *
 * 来源：
 *   Windows  优先复制本机 D:\AIWorkSpace\tools\opt\ffmpeg_9.0-essentials\bin
 *            （可用 CLIPPRESS_FFMPEG_DIR 覆盖），否则下载 BtbN GPL 静态包。
 *   macOS    下载 https://ffmpeg.martin-riedl.de/redirect/latest/macos/<arch>/release
 *
 * 约束：
 *   - 只用 Node 内置模块（fetch / fs / zlib）+ 系统解压工具，不新增 npm 依赖。
 *   - 最终一定会运行 ffmpeg/ffprobe 校验：版本可读，且 libx265 支持 yuv420p10le。
 *     校验失败会删除产物并以非 0 退出。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'resources', 'bin')

// Windows：本机优先复制的候选目录（按顺序）
const WIN_LOCAL_DIRS = [
  process.env.CLIPPRESS_FFMPEG_DIR,
  'D:\\AIWorkSpace\\tools\\opt\\ffmpeg_9.0-essentials\\bin'
].filter(Boolean)

// Windows：本地缺失时，在 tools\opt 下扫描 ffmpeg*\bin 作为兜底
const WIN_LOCAL_SCAN_ROOT = 'D:\\AIWorkSpace\\tools\\opt'

// BtbN 的 GPL 静态包（含 libx265，10bit 编码可用）
const BTBN_WIN64_GPL_URL =
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'

// macOS 静态构建（arm64 / amd64）
const MARTIN_RIEDL_BASE = 'https://ffmpeg.martin-riedl.de/redirect/latest/macos'

const SUPPORTED = ['win32', 'darwin-arm64', 'darwin-x64']
const X265_10BIT = /yuv420p10le/i

// ---------------------------------------------------------------- logging

function log(msg) {
  process.stdout.write(`${msg}\n`)
}

function step(msg) {
  process.stdout.write(`\n▸ ${msg}\n`)
}

function warn(msg) {
  process.stderr.write(`  ! ${msg}\n`)
}

function fail(msg) {
  process.stderr.write(`\n✗ ${msg}\n`)
  process.exit(1)
}

// ---------------------------------------------------------------- helpers

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function hostFamily() {
  if (process.platform === 'win32') return 'win32'
  if (process.platform === 'darwin') return 'darwin'
  return process.platform
}

function defaultPlatform() {
  if (process.platform === 'win32') return 'win32'
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  }
  return null
}

function platformFamily(platform) {
  return platform === 'win32' ? 'win32' : 'darwin'
}

function binName(platform, base) {
  return platform === 'win32' ? `${base}.exe` : base
}

/** 同步跑一个命令并捕获输出（不弹控制台窗口）。 */
function run(cmd, args, timeoutMs = 120_000) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error
  }
}

function formatMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function rmQuiet(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

/** 递归列出目录下所有文件（跳过符号链接，防止死循环）。 */
function walkFiles(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

function isCommandAvailable(cmd) {
  const probe = spawnSync(cmd, ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 })
  return !probe.error
}

// ---------------------------------------------------------------- download

async function download(url, dest, label) {
  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      log(`  下载 ${label}（第 ${attempt}/${maxAttempts} 次）：${url}`)
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'user-agent': 'clippress-build' },
        signal: AbortSignal.timeout(15 * 60 * 1000)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)

      const total = Number(res.headers.get('content-length') || 0)
      const chunks = []
      let received = 0
      let lastReport = Date.now()
      for await (const chunk of res.body) {
        chunks.push(chunk)
        received += chunk.length
        if (Date.now() - lastReport > 5000) {
          const totalText = total ? ` / ${formatMB(total)}` : ''
          log(`    ... ${formatMB(received)}${totalText}`)
          lastReport = Date.now()
        }
      }
      const buffer = Buffer.concat(chunks)
      if (total && buffer.length !== total) {
        throw new Error(`下载不完整：${buffer.length} != ${total} 字节`)
      }
      if (buffer.length < 1024 * 1024) {
        throw new Error(`下载内容过小（${buffer.length} 字节），疑似错误页面`)
      }
      await fsp.writeFile(dest, buffer)
      log(`  ✓ ${formatMB(buffer.length)} → ${path.basename(dest)}`)
      return
    } catch (err) {
      warn(`下载失败：${err.message}`)
      if (attempt === maxAttempts) throw new Error(`下载失败（已重试 ${maxAttempts} 次）：${url}\n${err.message}`)
      await sleep(2000 * attempt)
    }
  }
}

// ---------------------------------------------------------------- extract

/** 解压 zip：Windows 用 PowerShell Expand-Archive，macOS 用系统 unzip。 */
function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true })

  if (process.platform === 'win32') {
    const quote = (value) => `'${value.replace(/'/g, "''")}'`
    const script = `Expand-Archive -LiteralPath ${quote(zipPath)} -DestinationPath ${quote(destDir)} -Force`
    const candidates = ['pwsh', 'powershell.exe']
    let lastError = ''
    for (const exe of candidates) {
      const result = spawnSync(
        exe,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { stdio: 'inherit', windowsHide: true, timeout: 10 * 60 * 1000 }
      )
      if (!result.error && result.status === 0) return
      lastError = result.error ? result.error.message : `exit ${result.status}`
    }
    throw new Error(`PowerShell Expand-Archive 解压失败（${lastError}）：${zipPath}`)
  }

  const result = spawnSync('unzip', ['-o', '-q', zipPath, '-d', destDir], {
    stdio: 'inherit',
    timeout: 10 * 60 * 1000
  })
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : `exit ${result.status}`
    throw new Error(`unzip 解压失败（${detail}）：${zipPath}`)
  }
}

/** 在解压目录里找到指定二进制；优先 .../bin/ 下的那份。 */
function findBinary(rootDir, name) {
  const matches = walkFiles(rootDir).filter(
    (file) => path.basename(file).toLowerCase() === name.toLowerCase()
  )
  if (matches.length === 0) {
    throw new Error(`解压后找不到 ${name}（目录：${rootDir}）`)
  }
  matches.sort((a, b) => {
    const score = (file) => (path.dirname(file).toLowerCase().endsWith(`${path.sep}bin`) ? 2 : 1)
    return score(b) - score(a)
  })
  return matches[0]
}

// ---------------------------------------------------------------- verify

function readMagic(filePath) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(4)
    fs.readSync(fd, buf, 0, 4, 0)
    return buf
  } finally {
    fs.closeSync(fd)
  }
}

/** 非本机平台只能做文件头校验：PE = MZ，Mach-O = cf fa ed fe / ca fe ba be 等。 */
function staticCheck(filePath, platform) {
  const magic = readMagic(filePath)
  if (platform === 'win32') {
    if (magic[0] !== 0x4d || magic[1] !== 0x5a) {
      throw new Error(`${path.basename(filePath)} 不是 PE 可执行文件（magic 不符）`)
    }
    return
  }
  const hex = magic.toString('hex')
  const machO = ['cffaedfe', 'cefaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']
  if (!machO.includes(hex)) {
    throw new Error(`${path.basename(filePath)} 不是 Mach-O 可执行文件（magic=${hex}）`)
  }
}

/**
 * 运行 resources/bin 下的 ffmpeg / ffprobe，断言：
 *   1) ffmpeg -version 能输出版本号
 *   2) ffprobe -version 能输出版本号
 *   3) ffmpeg -h encoder=libx265 的输出里含 yuv420p10le
 */
function verifyBinaries(platform) {
  const ffmpeg = path.join(OUT_DIR, binName(platform, 'ffmpeg'))
  const ffprobe = path.join(OUT_DIR, binName(platform, 'ffprobe'))

  for (const file of [ffmpeg, ffprobe]) {
    if (!fs.existsSync(file)) throw new Error(`缺少文件：${file}`)
    if (fs.statSync(file).size < 1024 * 1024) throw new Error(`文件过小，疑似损坏：${file}`)
  }

  const versionRun = run(ffmpeg, ['-version'])
  if (versionRun.error) throw new Error(`无法执行 ffmpeg：${versionRun.error.message}`)
  const versionText = `${versionRun.stdout}\n${versionRun.stderr}`
  const versionMatch = /ffmpeg version (\S+)/i.exec(versionText)
  if (!versionMatch) {
    throw new Error(`ffmpeg -version 输出异常（exit ${versionRun.status}）：\n${versionText.slice(0, 800)}`)
  }
  const version = versionMatch[1]

  const encoderRun = run(ffmpeg, ['-hide_banner', '-h', 'encoder=libx265'])
  if (encoderRun.error) throw new Error(`无法执行 ffmpeg -h encoder=libx265：${encoderRun.error.message}`)
  const encoderText = `${encoderRun.stdout}\n${encoderRun.stderr}`
  if (!X265_10BIT.test(encoderText)) {
    throw new Error(
      '该 ffmpeg 的 libx265 不支持 yuv420p10le（缺 10bit 编码能力），预设 1 会失败：\n' +
        encoderText.slice(0, 1200)
    )
  }

  const probeRun = run(ffprobe, ['-version'])
  if (probeRun.error) throw new Error(`无法执行 ffprobe：${probeRun.error.message}`)
  const probeText = `${probeRun.stdout}\n${probeRun.stderr}`
  const probeMatch = /ffprobe version (\S+)/i.exec(probeText)
  if (!probeMatch) {
    throw new Error(`ffprobe -version 输出异常（exit ${probeRun.status}）：\n${probeText.slice(0, 800)}`)
  }

  return {
    version,
    probeVersion: probeMatch[1],
    sizes: {
      ffmpeg: fs.statSync(ffmpeg).size,
      ffprobe: fs.statSync(ffprobe).size
    }
  }
}

// ---------------------------------------------------------------- install

/** 把一对二进制复制进 resources/bin，并赋予可执行权限。 */
async function installPair(sourceFfmpeg, sourceFfprobe, platform) {
  await fsp.mkdir(OUT_DIR, { recursive: true })
  const ffmpeg = path.join(OUT_DIR, binName(platform, 'ffmpeg'))
  const ffprobe = path.join(OUT_DIR, binName(platform, 'ffprobe'))

  // 清掉旧产物，避免把上一次平台的二进制留在包里
  for (const file of [ffmpeg, ffprobe, path.join(OUT_DIR, 'ffmpeg.exe'), path.join(OUT_DIR, 'ffprobe.exe')]) {
    rmQuiet(file)
  }

  await fsp.copyFile(sourceFfmpeg, ffmpeg)
  await fsp.copyFile(sourceFfprobe, ffprobe)
  await fsp.chmod(ffmpeg, 0o755)
  await fsp.chmod(ffprobe, 0o755)
  log(`  ✓ 复制到 resources/bin：${path.basename(ffmpeg)}、${path.basename(ffprobe)}`)
}

/** 最终校验：本机平台执行验证；跨平台仅静态校验（需要 --allow-cross）。 */
function finalCheck(platform) {
  const family = platformFamily(platform)
  if (family === hostFamily()) {
    const info = verifyBinaries(platform)
    log(`  ✓ 版本校验通过：ffmpeg ${info.version} / ffprobe ${info.probeVersion}`)
    log(`  ✓ libx265 10bit 校验通过：encoder=libx265 支持 yuv420p10le`)
    log(`  ✓ 体积：ffmpeg ${formatMB(info.sizes.ffmpeg)}，ffprobe ${formatMB(info.sizes.ffprobe)}`)
    return info
  }
  staticCheck(path.join(OUT_DIR, binName(platform, 'ffmpeg')), platform)
  staticCheck(path.join(OUT_DIR, binName(platform, 'ffprobe')), platform)
  warn(`当前是 ${process.platform}，无法执行 ${platform} 二进制：只做了文件头静态校验`)
  warn('真正的版本 / libx265 校验请在目标平台（CI 或对应机器）上运行')
  return { version: '(static only)', probeVersion: '(static only)', sizes: {} }
}

// ---------------------------------------------------------------- platforms

/** Windows 本地兜底：扫描 tools\opt\ffmpeg*\bin。 */
function scanLocalWindowsDirs() {
  const found = []
  try {
    for (const entry of fs.readdirSync(WIN_LOCAL_SCAN_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^ffmpeg/i.test(entry.name)) continue
      const binDir = path.join(WIN_LOCAL_SCAN_ROOT, entry.name, 'bin')
      if (fs.existsSync(path.join(binDir, 'ffmpeg.exe'))) found.push(binDir)
    }
  } catch {
    /* 目录不存在就跳过 */
  }
  return found
}

async function prepareWindows() {
  // 1) 优先本机已解压的 essentials 构建（含 libx265 10bit）
  if (process.platform === 'win32') {
    const candidates = [...WIN_LOCAL_DIRS, ...scanLocalWindowsDirs()]
    const seen = new Set()
    for (const dir of candidates) {
      const normalized = path.resolve(dir)
      if (seen.has(normalized)) continue
      seen.add(normalized)
      const ffmpeg = path.join(normalized, 'ffmpeg.exe')
      const ffprobe = path.join(normalized, 'ffprobe.exe')
      if (!fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe)) continue
      step(`发现本机 FFmpeg：${normalized}`)
      try {
        await installPair(ffmpeg, ffprobe, 'win32')
        // 校验复制后的产物；不通过则删掉继续找下一个来源
        const info = verifyBinaries('win32')
        log(`  ✓ 版本校验通过：ffmpeg ${info.version}`)
        log(`  ✓ libx265 10bit 校验通过：支持 yuv420p10le`)
        return { source: `本机 ${normalized}`, version: info.version }
      } catch (err) {
        warn(`本机来源不可用：${err.message}`)
        rmQuiet(path.join(OUT_DIR, 'ffmpeg.exe'))
        rmQuiet(path.join(OUT_DIR, 'ffprobe.exe'))
      }
    }
    log('  本机未找到可用的 FFmpeg，改为下载 BtbN GPL 静态包')
  }

  // 2) 下载 BtbN GPL 静态包
  step('下载 BtbN FFmpeg GPL 静态包（win64）')
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'clippress-ffmpeg-win-'))
  try {
    const zip = path.join(tmp, 'ffmpeg-win64-gpl.zip')
    await download(BTBN_WIN64_GPL_URL, zip, 'ffmpeg-master-latest-win64-gpl.zip')
    step('解压')
    const extractDir = path.join(tmp, 'extract')
    extractZip(zip, extractDir)
    const ffmpeg = findBinary(extractDir, 'ffmpeg.exe')
    const ffprobe = findBinary(extractDir, 'ffprobe.exe')
    log(`  找到：${path.relative(extractDir, ffmpeg)} / ${path.relative(extractDir, ffprobe)}`)
    await installPair(ffmpeg, ffprobe, 'win32')
    return { source: 'BtbN FFmpeg-Builds (win64-gpl)', version: null }
  } finally {
    rmQuiet(tmp)
  }
}

async function prepareMac(platform) {
  const arch = platform === 'darwin-arm64' ? 'arm64' : 'amd64'
  const label = platform === 'darwin-arm64' ? 'arm64' : 'x64'
  step(`下载 macOS ${label} 静态构建（martin-riedl）`)

  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), `clippress-ffmpeg-${label}-`))
  try {
    const ffmpegZip = path.join(tmp, 'ffmpeg.zip')
    const ffprobeZip = path.join(tmp, 'ffprobe.zip')
    await download(`${MARTIN_RIEDL_BASE}/${arch}/release/ffmpeg.zip`, ffmpegZip, `ffmpeg.zip (macOS ${arch})`)
    await download(
      `${MARTIN_RIEDL_BASE}/${arch}/release/ffprobe.zip`,
      ffprobeZip,
      `ffprobe.zip (macOS ${arch})`
    )

    step('解压')
    const extractDir = path.join(tmp, 'extract')
    const ffmpegDir = path.join(extractDir, 'ffmpeg')
    const ffprobeDir = path.join(extractDir, 'ffprobe')
    extractZip(ffmpegZip, ffmpegDir)
    extractZip(ffprobeZip, ffprobeDir)

    const ffmpeg = findBinary(ffmpegDir, 'ffmpeg')
    const ffprobe = findBinary(ffprobeDir, 'ffprobe')
    log(`  找到：${path.basename(ffmpeg)} / ${path.basename(ffprobe)}`)

    // 下载来的二进制可能带 quarantine，先清掉再 chmod
    if (process.platform === 'darwin') {
      spawnSync('xattr', ['-cr', ffmpeg], { stdio: 'ignore' })
      spawnSync('xattr', ['-cr', ffprobe], { stdio: 'ignore' })
    }
    fs.chmodSync(ffmpeg, 0o755)
    fs.chmodSync(ffprobe, 0o755)

    await installPair(ffmpeg, ffprobe, platform)
    return { source: `martin-riedl macOS ${arch} release`, version: null }
  } finally {
    rmQuiet(tmp)
  }
}

// ---------------------------------------------------------------- main

function parseArgs(argv) {
  const options = { platform: null, allowCross: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--allow-cross') {
      options.allowCross = true
    } else if (arg === '--platform') {
      options.platform = argv[i + 1] ?? null
      i += 1
    } else if (arg.startsWith('--platform=')) {
      options.platform = arg.slice('--platform='.length)
    } else {
      fail(`未知参数：${arg}（用 --help 查看用法）`)
    }
  }
  return options
}

function printHelp() {
  log(`ClipPress · prepare-ffmpeg

用法：
  node scripts/prepare-ffmpeg.mjs [--platform <win32|darwin-arm64|darwin-x64>] [--allow-cross]

说明：
  win32        优先复制本机 ffmpeg_9.0-essentials，缺失时下载 BtbN GPL 静态包
  darwin-arm64 下载 martin-riedl macOS arm64 静态构建
  darwin-x64   下载 martin-riedl macOS amd64 静态构建

产物：resources/bin/ffmpeg(.exe)、resources/bin/ffprobe(.exe)
校验：ffmpeg -version、ffprobe -version、ffmpeg -h encoder=libx265 含 yuv420p10le
`)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }

  const platform = options.platform ?? defaultPlatform()
  if (!platform) {
    fail(`不支持当前平台 ${process.platform}/${process.arch}；请显式指定 --platform`)
  }
  if (!SUPPORTED.includes(platform)) {
    fail(`--platform 只支持 ${SUPPORTED.join(' / ')}，收到：${platform}`)
  }

  const cross = platformFamily(platform) !== hostFamily()
  if (cross && !options.allowCross) {
    fail(
      `本机是 ${process.platform}，无法准备并校验 ${platform} 的二进制。\n` +
        '  macOS 包请在 macOS 上准备，Windows 包请在 Windows 上准备（CI 已按平台分开）。\n' +
        '  确实需要跨平台准备时加 --allow-cross（只做文件头静态校验，不做运行验证）。'
    )
  }

  log(`ClipPress · 准备内置 FFmpeg`)
  log(`  目标平台：${platform}${cross ? '（跨平台，仅静态校验）' : ''}`)
  log(`  输出目录：${path.relative(ROOT, OUT_DIR)}`)

  const startedAt = Date.now()
  let result
  if (platform === 'win32') {
    result = await prepareWindows()
  } else {
    result = await prepareMac(platform)
  }

  step('运行二进制校验')
  const info = finalCheck(platform)

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
  log(`\n✓ 完成（${elapsed}s）`)
  log(`  来源：${result.source}`)
  log(`  产物：${path.relative(ROOT, OUT_DIR)}\\${binName(platform, 'ffmpeg')}`)
  log(`        ${path.relative(ROOT, OUT_DIR)}\\${binName(platform, 'ffprobe')}`)
  if (info.sizes.ffmpeg) log(`  体积：${formatMB(info.sizes.ffmpeg)} + ${formatMB(info.sizes.ffprobe)}`)
}

main().catch((err) => {
  // 校验/下载失败：清掉可能残缺的产物，保证不会把坏二进制打进安装包
  rmQuiet(path.join(OUT_DIR, 'ffmpeg'))
  rmQuiet(path.join(OUT_DIR, 'ffprobe'))
  rmQuiet(path.join(OUT_DIR, 'ffmpeg.exe'))
  rmQuiet(path.join(OUT_DIR, 'ffprobe.exe'))
  fail(err && err.message ? err.message : String(err))
})
