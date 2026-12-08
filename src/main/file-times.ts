import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { formatMacSetFile } from '../core/dates'
import type { FileTimeSyncResult, FileTimesAdapter } from '../core/compress'

interface KoffiApi {
  load: (lib: string) => any
  struct: (name: string, fields: Record<string, string>) => any
}

let windowsKoffi: {
  CreateFileW: any
  SetFileTime: any
  CloseHandle: any
  FILETIME: any
} | null = null

function loadWindowsKoffi(): typeof windowsKoffi {
  if (windowsKoffi) return windowsKoffi
  // Lazy require keeps koffi out of mac/linux and out of unit tests.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const koffi = require('koffi') as KoffiApi
  const kernel32 = koffi.load('kernel32.dll')
  const FILETIME = koffi.struct('FILETIME', {
    dwLowDateTime: 'uint32',
    dwHighDateTime: 'uint32'
  })
  const CreateFileW = kernel32.func(
    'intptr_t __stdcall CreateFileW(const char16_t *lpFileName, uint32_t dwDesiredAccess, uint32_t dwShareMode, void *lpSecurityAttributes, uint32_t dwCreationDisposition, uint32_t dwFlagsAndAttributes, void *hTemplateFile)'
  )
  const SetFileTime = kernel32.func(
    'bool __stdcall SetFileTime(intptr_t hFile, const FILETIME *lpCreationTime, const FILETIME *lpLastAccessTime, const FILETIME *lpLastWriteTime)'
  )
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr_t hObject)')
  windowsKoffi = { CreateFileW, SetFileTime, CloseHandle, FILETIME }
  return windowsKoffi
}

const FILE_WRITE_ATTRIBUTES = 0x0100
const FILE_SHARE_READ = 0x00000001
const FILE_SHARE_WRITE = 0x00000002
const FILE_SHARE_DELETE = 0x00000004
const OPEN_EXISTING = 3
const FILE_ATTRIBUTE_NORMAL = 0x00000080
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
const FILETIME_EPOCH_OFFSET = 116444736000000000n

function toFileTime(dateMs: number): { dwLowDateTime: number; dwHighDateTime: number } {
  const value = BigInt(Math.round(dateMs * 10_000)) + FILETIME_EPOCH_OFFSET
  return {
    dwLowDateTime: Number(value & 0xffffffffn),
    dwHighDateTime: Number((value >> 32n) & 0xffffffffn)
  }
}

async function setWindowsFileTimes(
  filePath: string,
  modifyMs: number,
  creationMs: number = modifyMs
): Promise<{ ok: boolean; error: string }> {
  if (process.platform !== 'win32') return { ok: true, error: '' }
  try {
    const api = loadWindowsKoffi()
    if (!api) return { ok: false, error: 'koffi 未加载' }
    // CreateFileW returns INVALID_HANDLE_VALUE (-1) on failure.
    const handle: number = api.CreateFileW(
      filePath,
      FILE_WRITE_ATTRIBUTES,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      null,
      OPEN_EXISTING,
      FILE_ATTRIBUTE_NORMAL | FILE_FLAG_BACKUP_SEMANTICS,
      null
    )
    if (handle === -1 || handle === 0xffffffffffffffff) {
      return { ok: false, error: 'CreateFileW 失败（无法取得文件写属性句柄）' }
    }
    const creationFt = toFileTime(creationMs)
    const modifyFt = toFileTime(modifyMs)
    const ok: boolean = api.SetFileTime(handle, creationFt, null, modifyFt)
    api.CloseHandle(handle)
    return ok ? { ok: true, error: '' } : { ok: false, error: 'SetFileTime 调用失败' }
  } catch (err) {
    return { ok: false, error: `Windows 文件时间写入异常：${(err as Error).message}` }
  }
}

function runSetFile(
  filePath: string,
  modifyMs: number,
  creationMs: number = modifyMs
): Promise<{ ok: boolean; error: string }> {
  const setfile = '/usr/bin/SetFile'
  if (!fs.existsSync(setfile)) return Promise.resolve({ ok: true, error: '' })
  const creationText = formatMacSetFile(creationMs)
  const modifyText = formatMacSetFile(modifyMs)
  return new Promise((resolve) => {
    execFile(
      setfile,
      ['-d', creationText, '-m', modifyText, filePath],
      { timeout: 30_000 },
      (err, _stdout, stderr) => {
        if (err) resolve({ ok: false, error: String(stderr || err.message).slice(-300) })
        else resolve({ ok: true, error: '' })
      }
    )
  })
}

export async function syncFileTimes(
  filePath: string,
  dateMs: number,
  creationMs: number = dateMs
): Promise<FileTimeSyncResult> {
  const p = path.resolve(filePath)
  const ts = dateMs / 1000
  let modifyOk = true
  let error = ''
  try {
    await fsp.utimes(p, ts, ts)
  } catch (err) {
    modifyOk = false
    error = `fs.utimes 失败：${(err as Error).message}`
  }

  let creationOk = false
  if (process.platform === 'win32') {
    const res = await setWindowsFileTimes(p, dateMs, creationMs)
    creationOk = res.ok
    if (res.error) error = error ? `${error}；${res.error}` : res.error
  } else {
    const res = await runSetFile(p, dateMs, creationMs)
    creationOk = res.ok
    if (res.error) error = error ? `${error}；${res.error}` : res.error
    // On mac without SetFile we can still consider the filesystem layer synced.
    if (res.ok) creationOk = true
  }

  let ctime: number | null = null
  let mtime: number | null = null
  try {
    const st = fs.statSync(p)
    ctime = st.birthtimeMs || st.ctimeMs
    mtime = st.mtimeMs
  } catch {
    /* ignore */
  }
  const mtimeGood = mtime != null && Math.abs(mtime - dateMs) <= 3000
  return {
    // Windows must write CreationTime; macOS treats SetFile as best-effort (spec: 失败不阻断).
    ok: Boolean(modifyOk && mtimeGood && (process.platform !== 'win32' || creationOk)),
    creationOk,
    modifyOk: Boolean(modifyOk && mtimeGood),
    error,
    ctime,
    mtime
  }
}

/* --------------------------------------------------------------------------
   Windows 资源管理器缩略图缓存失效
   -------------------------------------------------------------------------- */

let shell32Notify: any = null

/**
 * 加载 shell32 的 SHChangeNotify。失败直接抛给调用方（外层静默忽略），
 * 绝不因为“通知资源管理器”这种锦上添花的事影响已经写好的封面。
 */
function loadShellNotify(): any {
  if (shell32Notify) return shell32Notify
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const koffi = require('koffi') as KoffiApi
  const shell32 = koffi.load('shell32.dll')
  shell32Notify = shell32.func(
    'void __stdcall SHChangeNotify(int32_t wEventId, uint32_t uFlags, const char16_t *dwItem1, const char16_t *dwItem2)'
  )
  return shell32Notify
}

const SHCNE_UPDATEITEM = 0x00002000
/** SHCNF_PATHW（0x0005）：dwItem1 是宽字符路径。 */
const SHCNF_PATHW = 0x0005

/**
 * 通知 Windows 资源管理器「这个文件已经变了」，让它立刻丢掉旧的缩略图缓存条目。
 *
 * 原地替换视频后即使已经微调了 mtime，资源管理器的缩略图缓存有时仍会滞后；
 * 这里再主动发一次 SHCNE_UPDATEITEM（配合 SHCNF_PATHW）双保险。
 * 非 Windows 平台是空操作；任何调用失败都静默忽略。
 */
export function notifyShellFileUpdated(filePath: string): void {
  if (process.platform !== 'win32') return
  try {
    const notify = loadShellNotify()
    notify(SHCNE_UPDATEITEM, SHCNF_PATHW, path.resolve(filePath), null)
  } catch {
    /* 缩略图缓存通知失败不影响封面写入结果 */
  }
}

export const fileTimes: FileTimesAdapter = { syncFileTimes }
