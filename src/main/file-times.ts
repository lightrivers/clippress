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

async function setWindowsFileTimes(filePath: string, dateMs: number): Promise<{ ok: boolean; error: string }> {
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
    const ft = toFileTime(dateMs)
    const ok: boolean = api.SetFileTime(handle, ft, null, ft)
    api.CloseHandle(handle)
    return ok ? { ok: true, error: '' } : { ok: false, error: 'SetFileTime 调用失败' }
  } catch (err) {
    return { ok: false, error: `Windows 文件时间写入异常：${(err as Error).message}` }
  }
}

function runSetFile(filePath: string, dateMs: number): Promise<{ ok: boolean; error: string }> {
  const setfile = '/usr/bin/SetFile'
  if (!fs.existsSync(setfile)) return Promise.resolve({ ok: true, error: '' })
  const dateText = formatMacSetFile(dateMs)
  return new Promise((resolve) => {
    execFile(
      setfile,
      ['-d', dateText, '-m', dateText, filePath],
      { timeout: 30_000 },
      (err, _stdout, stderr) => {
        if (err) resolve({ ok: false, error: String(stderr || err.message).slice(-300) })
        else resolve({ ok: true, error: '' })
      }
    )
  })
}

export async function syncFileTimes(filePath: string, dateMs: number): Promise<FileTimeSyncResult> {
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
    const res = await setWindowsFileTimes(p, dateMs)
    creationOk = res.ok
    if (res.error) error = error ? `${error}；${res.error}` : res.error
  } else {
    const res = await runSetFile(p, dateMs)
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

export const fileTimes: FileTimesAdapter = { syncFileTimes }
