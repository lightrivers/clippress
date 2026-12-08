import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ExportFrameFormat, ExportFrameResult, SetCoverResult } from '../shared/types'
import { buildExportFrameArgs, clampFrameTimeSec, isCoverContainer } from './ffmpeg-cmd'
import { nextThumbnailBustMtimeMs } from './file-times'
import { probeMedia, type MediaProbe } from './probe'
import { runCapture } from './runner'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'
import { modeADateRestore } from './trim-date'
import type { TrimDateRestore } from './trim'
import {
  buildCoverOutputPath,
  buildFrameOutputPath,
  copyEssenceForCover,
  durationToleranceSec,
  embedCoverToVideo,
  probeShootDateMs,
  validateCoverOutput
} from './trim'

/**
 * 画帧与封面能力（1.2.8 导出当前帧 / 仅设封面并另存；1.2.9 原地更新当前视频封面）。
 *
 * 都走「临时文件 + 原子改名」：图片先写成同后缀的隐藏临时文件（`.clippress-frame-xxx.tmp.jpg`），
 * 视频先写 `.cover.tmp.mp4`，校验通过才落到最终名字；中途失败一律清理，原片只读。
 * `inPlace: true` 是唯一会改动原片的路径，采用「同目录临时成品 → 严格校验 → 备份 + 原子替换 + 回滚」。
 */

export interface ExportFrameOptions {
  inputPath: string
  /** 播放器当前时间点（秒），内部会按片长钳位 */
  timeSec: number
  format: ExportFrameFormat
  /** 输出目录；留空为原片同级的 `_裁剪` */
  outDir?: string
  /** 自定义文件名前缀（不含扩展名）；留空用原片名 */
  customBaseName?: string
  tools?: ToolPaths
}

export interface SetCoverOptions {
  inputPath: string
  /** 要写成封面的那一帧（相对原片时间轴，秒） */
  coverTimeSec: number
  outDir?: string
  customBaseName?: string
  /** 默认 true：另存后按「模式 A」恢复拍摄日期 */
  restoreDate?: boolean
  /** 日期恢复钩子（主进程注入带 fileTimes 的版本）；不传时用无系统时间同步的默认实现 */
  dateRestore?: TrimDateRestore | null
  /**
   * true：直接改写当前视频的封面并原地保存（不改名、不新建子目录）。
   * 默认 false，保持 1.2.8「仅设封面并另存」的行为。
   */
  inPlace?: boolean
  tools?: ToolPaths
}

function randomTag(): string {
  return Math.random().toString(36).slice(2, 10)
}

function removeQuiet(filePath: string | null | undefined): void {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
  } catch {
    /* ignore */
  }
}

function samePath(a: string, b: string): boolean {
  return path.normalize(path.resolve(a)).toLowerCase() === path.normalize(path.resolve(b)).toLowerCase()
}

/** 文件当前 mtime 是否已经落在目标毫秒上（容忍文件系统 1~2ms 的取整误差）。 */
function mtimeMatches(filePath: string, targetMs: number): boolean {
  try {
    return Math.abs(fs.statSync(filePath).mtimeMs - targetMs) <= 2
  } catch {
    return false
  }
}

/**
 * Windows 上文件被其它进程占用时，`fs.rename` 会抛 EPERM / EACCES / EBUSY。
 * 这类错误值得短重试（播放器 / 杀毒软件 / 索引器通常几百毫秒内就会松手），
 * 其它错误（路径不存在、跨盘等）直接抛给上层。
 */
const BUSY_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

function isBusyRenameError(err: unknown): boolean {
  return BUSY_RENAME_CODES.has(String((err as NodeJS.ErrnoException)?.code ?? ''))
}

/** 同目录 rename，带 3 次重试、每次间隔 150ms（原地覆盖时的“占用重试”）。 */
async function renameWithRetry(
  from: string,
  to: string,
  retries = 3,
  delayMs = 150
): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await fsp.rename(from, to)
      return
    } catch (err) {
      lastError = err
      if (!isBusyRenameError(err) || attempt === retries) break
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  throw lastError
}

/**
 * 原地覆盖前的严格校验：在通用封面结构校验之外，再要求主视频编码 / 分辨率、
 * 音轨数量、时长都与原片一致。原地替换没有“原片还在”的退路，任何一项不符都必须拒绝。
 */
function validateInPlaceCoverOutput(
  out: MediaProbe,
  source: MediaProbe
): { ok: boolean; reason: string } {
  const base = validateCoverOutput(out)
  if (!base.ok) return base
  if (out.videoCodec !== source.videoCodec) {
    return { ok: false, reason: `成品编码与源片不一致：${out.videoCodec} ≠ ${source.videoCodec}` }
  }
  if (out.pixFmt !== source.pixFmt) {
    return {
      ok: false,
      reason: `成品位深/像素格式与源片不一致：${out.pixFmt} ≠ ${source.pixFmt}`
    }
  }
  if (out.width !== source.width || out.height !== source.height) {
    return { ok: false, reason: `成品分辨率与源片不一致：${out.width}×${out.height}` }
  }
  if (out.audios.length !== source.audios.length) {
    return {
      ok: false,
      reason: `成品音轨数不符：${out.audios.length} ≠ ${source.audios.length}`
    }
  }
  if (!(out.duration > 0)) return { ok: false, reason: '成品时长无效' }
  const tolerance = durationToleranceSec(source.fpsValue)
  if (Math.abs(out.duration - source.duration) > tolerance) {
    return {
      ok: false,
      reason: `成品时长 ${out.duration.toFixed(3)}s 与原片 ${source.duration.toFixed(3)}s 相差超过 ${tolerance.toFixed(2)}s`
    }
  }
  return { ok: true, reason: '' }
}

interface CoverDateRestoreResult {
  /** 恢复日期后可能换成的临时文件路径（日期恢复触发重封装时） */
  tempPath: string
  dateRestored: boolean
  dateMs: number | null
  check: { ok: boolean; reason: string }
}

/**
 * 在临时成品上按「模式 A」恢复拍摄日期，并在重封装把 attached_pic 弄丢时补封一次。
 * 1.2.8 已验证的顺序：先写日期，再复查封面，最后才落盘/替换。
 */
async function restoreCoverDateOnTemp(options: {
  tempVideo: string
  outDir: string
  ext: string
  coverSource: string
  coverTimeSec: number
  durationSec: number
  isHevc: boolean
  shotDateMs: number | null
  dateRestore?: TrimDateRestore | null
  tools: ToolPaths
}): Promise<CoverDateRestoreResult> {
  let tempVideo = options.tempVideo
  let dateRestored = false
  let dateMs: number | null = null
  try {
    const restore = options.dateRestore ?? modeADateRestore({ tools: options.tools })
    const resolved = await restore.resolve(tempVideo)
    if (resolved != null) {
      dateMs = resolved
      const applied = await restore.apply(tempVideo, resolved)
      dateRestored = applied.ok
    }
  } catch {
    // 日期恢复是可选步骤：失败不影响已经写好的封面
    dateRestored = false
  }

  // 日期恢复在「容器日期缺失」时会 `-c copy` 重封装，重封装只映射主画面 + 音轨，
  // 会丢掉 attached_pic。这里复查一次，一旦封面没了就重新封装回来。
  let check = validateCoverOutput(await probeMedia(tempVideo, options.tools))
  if (!check.ok) {
    const repaired = path.join(
      options.outDir,
      `.${path.basename(tempVideo, options.ext)}.cover2.tmp${options.ext}`
    )
    removeQuiet(repaired)
    await embedCoverToVideo({
      videoPath: tempVideo,
      outPath: repaired,
      sourceForCover: options.coverSource,
      coverTimeSec: options.coverTimeSec,
      durationSec: options.durationSec,
      isHevc: options.isHevc,
      dateMs: options.shotDateMs,
      tools: options.tools
    })
    check = validateCoverOutput(await probeMedia(repaired, options.tools))
    if (!check.ok) {
      removeQuiet(repaired)
      return { tempPath: tempVideo, dateRestored, dateMs, check }
    }
    removeQuiet(tempVideo)
    tempVideo = repaired
  }
  return { tempPath: tempVideo, dateRestored, dateMs, check }
}

async function imageSize(
  filePath: string,
  tools: ToolPaths
): Promise<{ width: number; height: number }> {
  try {
    const probe = await probeMedia(filePath, tools)
    return { width: probe.width, height: probe.height }
  } catch {
    return { width: 0, height: 0 }
  }
}

/**
 * 导出当前帧为原画质图片（JPG 默认 / PNG 无损）。
 *
 * 防坑：
 * - 时间点钳到 `[0, 片长 - 0.05]`：正好落在片尾时 ffmpeg 会输出空图；
 * - 临时文件后缀必须保留 `.jpg` / `.png`，否则 ffmpeg 认不出输出格式；
 * - 落地前检查文件存在且大小 > 0，再原子改名到最终路径。
 */
export async function exportVideoFrame(options: ExportFrameOptions): Promise<ExportFrameResult> {
  const format: ExportFrameFormat = options.format === 'png' ? 'png' : 'jpg'
  const tools = options.tools ?? DEFAULT_TOOLS
  const inputPath = path.resolve(options.inputPath)
  const fail = (error: string): ExportFrameResult => ({ ok: false, format, error })

  if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
    return fail(`文件不存在：${inputPath}`)
  }
  if (!Number.isFinite(options.timeSec)) return fail('时间点必须是数字')

  let durationSec = 0
  try {
    durationSec = (await probeMedia(inputPath, tools)).duration
  } catch {
    // 探测失败不阻断导出：只做非负钳位，让 ffmpeg 自己去定位
    durationSec = 0
  }
  const timeSec = clampFrameTimeSec(options.timeSec, durationSec)

  let outputPath: string
  try {
    outputPath = buildFrameOutputPath({
      src: inputPath,
      outDir: options.outDir,
      customBaseName: options.customBaseName,
      timeSec,
      format
    })
  } catch (err) {
    return fail((err as Error).message)
  }
  if (samePath(outputPath, inputPath)) return fail('输出路径与原片相同，已拒绝覆盖源文件')

  const outDir = path.dirname(outputPath)
  const tempPath = path.join(outDir, `.clippress-frame-${randomTag()}.tmp.${format}`)
  try {
    await fsp.mkdir(outDir, { recursive: true })
    const cmd = buildExportFrameArgs({ inputPath, outPath: tempPath, timeSec, format, tools })
    const cp = await runCapture(cmd, 180_000)
    if (cp.code !== 0) {
      return fail(`导出当前帧失败：${(cp.stderr || '').trim().slice(-500) || `ffmpeg ${cp.code}`}`)
    }
    if (!fs.existsSync(tempPath) || fs.statSync(tempPath).size === 0) {
      return fail('导出当前帧没有生成有效图片')
    }
    await fsp.rename(tempPath, outputPath)
    const sizeBytes = fs.statSync(outputPath).size
    const dims = await imageSize(outputPath, tools)
    return {
      ok: true,
      outputPath,
      format,
      width: dims.width,
      height: dims.height,
      sizeBytes
    }
  } catch (err) {
    return fail((err as Error).message)
  } finally {
    removeQuiet(tempPath)
  }
}

/**
 * 「设封面」：默认「仅设封面并另存」；`inPlace: true` 时原地更新当前视频的封面。
 *
 * 另存路径原片绝对零覆盖：输出走 `_封面` 命名 + 防重名递增，且落地前断言原片大小/时间未变。
 * 原地路径见 `setVideoCoverInPlace`：临时文件 → 严格校验 → 同目录原子替换（失败自动回滚）。
 */
export async function setVideoCover(options: SetCoverOptions): Promise<SetCoverResult> {
  const tools = options.tools ?? DEFAULT_TOOLS
  const src = path.resolve(options.inputPath)
  const fail = (error: string): SetCoverResult => ({ ok: false, error })

  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return fail(`文件不存在：${src}`)
  if (!isCoverContainer(src)) return fail('当前容器格式暂不支持内嵌封面，仅支持 MP4 / MOV / M4V')
  if (!Number.isFinite(options.coverTimeSec)) return fail('封面帧时间点必须是数字')

  let probe: MediaProbe
  try {
    probe = await probeMedia(src, tools)
  } catch (err) {
    return fail((err as Error).message)
  }
  if (!probe.video) return fail('源文件没有视频流')
  const before = fs.statSync(src)
  const shotDateMs = probeShootDateMs(probe)

  if (options.inPlace === true) {
    return setVideoCoverInPlace({ src, probe, before, shotDateMs, options, tools, fail })
  }

  let outPath: string
  try {
    outPath = buildCoverOutputPath({
      src,
      outDir: options.outDir,
      customBaseName: options.customBaseName
    })
  } catch (err) {
    return fail((err as Error).message)
  }
  if (samePath(outPath, src)) return fail('输出路径与原片相同，已拒绝覆盖源文件')
  if (fs.existsSync(outPath)) return fail(`目标文件已存在，已拒绝覆盖：${outPath}`)

  const outDir = path.dirname(outPath)
  const ext = path.extname(outPath)
  let tempVideo = path.join(outDir, `.${path.basename(outPath, ext)}.cover.tmp${ext}`)
  let stripTmp = ''
  let renamed = false
  try {
    await fsp.mkdir(outDir, { recursive: true })
    removeQuiet(tempVideo)

    // 原片自带旧封面 / 数据流时，先无损剔一次，确保 `-map 0:v:0` 一定拿到主画面
    let carrier = src
    let carrierProbe = probe
    if (probe.attachedPicCount > 0) {
      stripTmp = path.join(outDir, `.${path.basename(outPath, ext)}.essence.tmp${ext}`)
      removeQuiet(stripTmp)
      await copyEssenceForCover(src, stripTmp, probe, tools)
      carrier = stripTmp
      carrierProbe = await probeMedia(stripTmp, tools)
    }

    await embedCoverToVideo({
      videoPath: carrier,
      outPath: tempVideo,
      sourceForCover: src,
      coverTimeSec: options.coverTimeSec,
      durationSec: probe.duration,
      isHevc: carrierProbe.isHevc,
      dateMs: shotDateMs,
      tools
    })

    const check = validateCoverOutput(await probeMedia(tempVideo, tools))
    if (!check.ok) return fail(`封面校验未通过：${check.reason}`)

    let dateRestored = false
    let resolvedDateMs: number | null = null
    if (options.restoreDate !== false) {
      const restored = await restoreCoverDateOnTemp({
        tempVideo,
        outDir,
        ext,
        coverSource: src,
        coverTimeSec: options.coverTimeSec,
        durationSec: probe.duration,
        isHevc: carrierProbe.isHevc,
        shotDateMs,
        dateRestore: options.dateRestore,
        tools
      })
      tempVideo = restored.tempPath
      dateRestored = restored.dateRestored
      resolvedDateMs = restored.dateMs
      if (!restored.check.ok) return fail(`封面校验未通过：${restored.check.reason}`)
    }

    // 原片零覆盖的最后一道保险：大小与修改时间都没动
    const after = fs.statSync(src)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      return fail('原片在封装过程中被修改，已中止并放弃这次输出')
    }

    await fsp.rename(tempVideo, outPath)
    renamed = true
    // 封装/重封装都会把系统时间刷成“现在”，落盘后再同步一次文件时间。
    // 只调 syncSystemTime（不碰容器、绝不重封装），刚写好的 attached_pic 不会丢。
    if (dateRestored && resolvedDateMs != null) {
      const restore = options.dateRestore ?? modeADateRestore({ tools })
      if (restore.syncSystemTime) {
        try {
          const synced = await restore.syncSystemTime(outPath, resolvedDateMs)
          dateRestored = synced.ok
        } catch {
          dateRestored = false
        }
      }
    }
    return { ok: true, outputPath: outPath, dateRestored }
  } catch (err) {
    return fail((err as Error).message)
  } finally {
    if (!renamed) removeQuiet(tempVideo)
    removeQuiet(stripTmp)
  }
}

/**
 * 原地更新当前视频的封面（1.2.9）：
 *
 * 1. 探测原片并记录主视频流 / 音轨数 / 时长 / 原始文件时间（调用方已完成）；
 * 2. 在原视频同目录写临时封面 JPG 与临时成品（`.clippress-cover-<rand>.tmp<ext>`）；
 * 3. 严格校验临时成品（主视频流 1 条、封面 1 条、编码/分辨率/音轨/时长与原片一致）；
 * 4. 在临时成品上恢复容器拍摄日期（若 `restoreDate !== false`）；
 * 5. 同目录原子替换：原文件 → `.clippress-orig-<rand>.bak<ext>`，临时成品 → 原路径；
 *    失败自动把备份还原回来，成功后才删备份；
 * 6. 还原文件系统时间：Windows 下把 mtime 的毫秒位微调 1~99ms（秒级日期不变），
 *    让资源管理器按「路径 + 修改时间」索引的缩略图缓存立即失效。
 *
 * 原文件在替换前始终完整；临时文件无论成功失败都会清理（备份只在替换成功后才删）。
 */
async function setVideoCoverInPlace(params: {
  src: string
  probe: MediaProbe
  before: fs.Stats
  shotDateMs: number | null
  options: SetCoverOptions
  tools: ToolPaths
  fail: (error: string) => SetCoverResult
}): Promise<SetCoverResult> {
  const { src, probe, before, shotDateMs, options, tools, fail } = params
  const dir = path.dirname(src)
  const ext = path.extname(src)
  let tempVideo = path.join(dir, `.clippress-cover-${randomTag()}.tmp${ext}`)
  const backupPath = path.join(dir, `.clippress-orig-${randomTag()}.bak${ext}`)
  let stripTmp = ''
  let replaced = false
  try {
    // 原片自带旧封面 / 数据流时先剔一次，确保 `-map 0:v:0` 拿到主画面
    let carrier = src
    let carrierProbe = probe
    if (probe.attachedPicCount > 0 || probe.dataStreamCount > 0) {
      stripTmp = path.join(dir, `.clippress-essence-${randomTag()}.tmp${ext}`)
      removeQuiet(stripTmp)
      await copyEssenceForCover(src, stripTmp, probe, tools)
      carrier = stripTmp
      carrierProbe = await probeMedia(stripTmp, tools)
    }

    await embedCoverToVideo({
      videoPath: carrier,
      outPath: tempVideo,
      sourceForCover: src,
      coverTimeSec: options.coverTimeSec,
      durationSec: probe.duration,
      isHevc: carrierProbe.isHevc,
      dateMs: shotDateMs,
      tools
    })
    if (!fs.existsSync(tempVideo) || fs.statSync(tempVideo).size === 0) {
      return fail('写入封面没有生成有效文件')
    }

    let check = validateInPlaceCoverOutput(await probeMedia(tempVideo, tools), probe)
    if (!check.ok) return fail(`封面校验未通过：${check.reason}`)

    let dateRestored = false
    if (options.restoreDate !== false) {
      const restored = await restoreCoverDateOnTemp({
        tempVideo,
        outDir: dir,
        ext,
        coverSource: src,
        coverTimeSec: options.coverTimeSec,
        durationSec: probe.duration,
        isHevc: carrierProbe.isHevc,
        shotDateMs,
        dateRestore: options.dateRestore,
        tools
      })
      tempVideo = restored.tempPath
      dateRestored = restored.dateRestored
      if (!restored.check.ok) return fail(`封面校验未通过：${restored.check.reason}`)
      check = validateInPlaceCoverOutput(await probeMedia(tempVideo, tools), probe)
      if (!check.ok) return fail(`封面校验未通过：${check.reason}`)
    }

    // ---- 原子替换（带自动回滚）----
    try {
      await renameWithRetry(src, backupPath)
    } catch (err) {
      if (isBusyRenameError(err)) {
        return fail('视频文件正在被占用，请稍后再试或关闭其他播放器')
      }
      return fail(`无法备份原视频：${(err as Error).message}`)
    }
    try {
      await renameWithRetry(tempVideo, src)
    } catch (err) {
      let rollbackOk = false
      try {
        await renameWithRetry(backupPath, src)
        rollbackOk = true
      } catch {
        rollbackOk = false
      }
      if (rollbackOk) {
        return fail(`替换原视频失败：${(err as Error).message}（原文件已恢复）`)
      }
      return fail(
        `替换原视频失败，且原文件备份留在 ${backupPath}：${(err as Error).message}`
      )
    }
    replaced = true
    removeQuiet(backupPath)

    // ---- 文件系统时间：秒级还原原 mtime，Windows 上毫秒微调破缩略图缓存 ----
    const writeMtimeMs =
      process.platform === 'win32'
        ? nextThumbnailBustMtimeMs(before.mtimeMs)
        : before.mtimeMs
    const writeCreationMs = before.birthtimeMs > 0 ? before.birthtimeMs : writeMtimeMs
    let timesSynced = false
    try {
      const restore = options.dateRestore ?? modeADateRestore({ tools })
      if (restore.syncSystemTime) {
        const synced = await restore.syncSystemTime(src, writeMtimeMs, writeCreationMs)
        timesSynced = synced.ok
      }
    } catch {
      timesSynced = false
    }
    // 兜底：核心默认适配器（NULL_FILE_TIMES）是空操作，不能假定平台钩子一定被注入。
    // 无论 syncSystemTime 是否成功，都再把 mtime 写一次：原地覆盖绝不能把修改时间
    // 留在 ffmpeg 写盘的“现在”，同时微调后的毫秒值一定生效。
    if (!timesSynced || !mtimeMatches(src, writeMtimeMs)) {
      try {
        const ts = writeMtimeMs / 1000
        await fsp.utimes(src, ts, ts)
      } catch {
        /* ignore */
      }
    }

    return { ok: true, outputPath: src, dateRestored, inPlace: true }
  } catch (err) {
    return fail((err as Error).message)
  } finally {
    removeQuiet(tempVideo)
    removeQuiet(stripTmp)
    // 只有替换成功才删备份；回滚失败时备份是用户唯一的原文件，必须留着
    if (replaced) removeQuiet(backupPath)
  }
}
