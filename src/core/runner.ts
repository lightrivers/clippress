import { spawn, type ChildProcess } from 'node:child_process'

export interface CaptureResult {
  code: number
  stdout: string
  stderr: string
}

export const CREATE_NO_WINDOW = 0x08000000

function spawnOptions(): Record<string, unknown> {
  return {
    windowsHide: true,
    ...(process.platform === 'win32' ? { creationFlags: CREATE_NO_WINDOW } : {})
  }
}

/** Execute a short command and capture text output. Never opens a console window. */
export function runCapture(cmd: string[], timeoutMs = 120_000): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    let proc: ChildProcess
    try {
      proc = spawn(cmd[0], cmd.slice(1), {
        ...spawnOptions(),
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      reject(new Error(`找不到程序：${cmd[0]}，请确认 ffmpeg/ffprobe 可用`))
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      reject(new Error(`程序执行超时：${cmd[0]}`))
    }, timeoutMs)

    proc.stdout?.setEncoding('utf8')
    proc.stderr?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    proc.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    proc.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`无法启动程序：${cmd[0]}（${err.message}）`))
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

export interface ProgressRunOptions {
  duration: number
  onProgress?: (percent: number) => void
  signal?: AbortSignal
  onProc?: (proc: ChildProcess | null) => void
}

export interface ProgressRunResult {
  code: number
  stderr: string
  stopped: boolean
}

/**
 * Run ffmpeg with `-progress pipe:1`, forwarding a 0..100 percentage.
 * On abort the child is terminated immediately; callers remove temp files.
 */
export function runFfmpegProgress(
  cmd: string[],
  opts: ProgressRunOptions
): Promise<ProgressRunResult> {
  return new Promise((resolve) => {
    let proc: ChildProcess
    try {
      proc = spawn(cmd[0], cmd.slice(1), {
        ...spawnOptions(),
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch {
      resolve({ code: -1, stderr: '找不到 ffmpeg，请确认已安装或随包内置', stopped: false })
      return
    }
    opts.onProc?.(proc)
    let stderr = ''
    let stdoutBuffer = ''
    let lastPct = -1
    let stopped = false
    let settled = false

    const handleLine = (line: string): void => {
      const eq = line.indexOf('=')
      if (eq <= 0) return
      const key = line.slice(0, eq).trim()
      const value = line.slice(eq + 1).trim()
      if (key === 'out_time_ms' || key === 'out_time_us') {
        const micros = Number(value)
        if (Number.isFinite(micros) && micros >= 0 && opts.duration > 0) {
          const ratio = Math.max(0, Math.min(0.995, micros / 1_000_000 / opts.duration))
          const pct = Math.round(ratio * 1000) / 10
          if (pct >= lastPct + 0.5 || pct <= 0.1) {
            lastPct = pct
            opts.onProgress?.(pct)
          }
        }
      } else if (key === 'progress' && value === 'end') {
        opts.onProgress?.(100)
      }
    }

    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    })
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000)
    })

    const onAbort = (): void => {
      stopped = true
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      // Windows SIGTERM is TerminateProcess; a second kill after a grace period is safe.
      setTimeout(() => {
        try {
          if (proc.exitCode == null) proc.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 1200)
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    proc.on('error', () => {
      if (settled) return
      settled = true
      opts.onProc?.(null)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve({ code: -1, stderr: stderr || '无法启动 ffmpeg', stopped })
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      opts.onProc?.(null)
      opts.signal?.removeEventListener('abort', onAbort)
      if (stdoutBuffer) handleLine(stdoutBuffer)
      resolve({ code: code ?? -1, stderr, stopped: stopped || Boolean(opts.signal?.aborted) })
    })
  })
}
