import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { protocol } from 'electron'
import { MEDIA_SCHEME, parseMediaURL } from '../shared/media-url'

const VIDEO_MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.ts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.3gp': 'video/3gpp',
  '.3g2': 'video/3g2'
}

export function mimeTypeForVideoPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return VIDEO_MIME_MAP[ext] ?? 'application/octet-stream'
}

export type ParsedRange =
  | { ok: true; start: number; end: number }
  | { ok: false }

/**
 * 解析 HTTP `Range: bytes=...` 请求头：
 * - 无 Range 返回 `null`（走 200 全量返回）；
 * - 合法单段返回 `{ ok: true, start, end }`；
 * - 越界或格式非法返回 `{ ok: false }`（走 416）。
 */
export function parseByteRange(rangeHeader: string | null, fileSize: number): ParsedRange | null {
  if (!rangeHeader) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match || fileSize <= 0) return { ok: false }

  const [, startStr, endStr] = match
  if (!startStr && !endStr) return { ok: false }

  let start: number
  let end: number
  if (!startStr) {
    const suffix = Number(endStr)
    if (!Number.isFinite(suffix) || suffix <= 0) return { ok: false }
    start = Math.max(0, fileSize - suffix)
    end = fileSize - 1
  } else {
    start = Number(startStr)
    end = endStr ? Math.min(Number(endStr), fileSize - 1) : fileSize - 1
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return { ok: false }
  }
  return { ok: true, start, end }
}

/**
 * 将本地文件区间包装为 Web `ReadableStream`。
 * 消费端 cancel（如频繁拖动 seek 或切换/释放视频）或请求 abort 时立即 destroy fd，避免 Windows 文件锁残留。
 */
function createFileWebStream(filePath: string, start: number, end: number, signal?: AbortSignal): ReadableStream<Uint8Array> {
  let fileStream: fs.ReadStream | null = null
  let closed = false

  const closeStream = (): void => {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', closeStream)
    if (fileStream && !fileStream.destroyed) fileStream.destroy()
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal?.aborted) {
        closed = true
        controller.close()
        return
      }
      fileStream = fs.createReadStream(filePath, { start, end })
      signal?.addEventListener('abort', closeStream, { once: true })

      fileStream.on('data', (chunk: string | Buffer) => {
        if (closed) return
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        try {
          controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
        } catch {
          closeStream()
        }
      })
      fileStream.on('end', () => {
        if (closed) return
        closeStream()
        try {
          controller.close()
        } catch {
          /* ignore */
        }
      })
      fileStream.on('error', (err) => {
        if (closed) return
        closeStream()
        try {
          controller.error(err)
        } catch {
          /* ignore */
        }
      })
    },
    cancel() {
      closeStream()
    }
  })
}

/**
 * 创建 `clippress-media://` 的请求处理器。抽离成纯工厂函数以便单测直接覆盖所有状态码。
 */
export function createMediaProtocolHandler(): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
    }

    const filePath = parseMediaURL(request.url)
    if (!filePath) {
      return new Response('Bad Media URL', { status: 400 })
    }

    let stat: fs.Stats
    try {
      stat = await fsp.stat(filePath)
    } catch {
      return new Response('Media Not Found', { status: 404 })
    }
    if (!stat.isFile()) {
      return new Response('Forbidden', { status: 403 })
    }

    const size = stat.size
    const contentType = mimeTypeForVideoPath(filePath)
    const baseHeaders: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
      'Cache-Control': 'no-store'
    }

    const range = parseByteRange(request.headers.get('range'), size)
    if (range && !range.ok) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${size}`
        }
      })
    }

    if (range && range.ok) {
      const length = range.end - range.start + 1
      const headers = {
        ...baseHeaders,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': String(length)
      }
      if (method === 'HEAD') return new Response(null, { status: 206, headers })
      return new Response(createFileWebStream(filePath, range.start, range.end, request.signal), {
        status: 206,
        headers
      })
    }

    const headers = {
      ...baseHeaders,
      'Content-Length': String(size)
    }
    if (method === 'HEAD') return new Response(null, { status: 200, headers })
    if (size === 0) return new Response(new Uint8Array(0), { status: 200, headers })
    return new Response(createFileWebStream(filePath, 0, size - 1, request.signal), {
      status: 200,
      headers
    })
  }
}

/** 必须在 `app.whenReady()` 之前调用，赋予自定义媒体协议标准 URL 与流媒体能力。 */
export function registerMediaScheme(): void {
  protocol?.registerSchemesAsPrivileged?.([
    {
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: false
      }
    }
  ])
}

/** 在 `app.whenReady()` 之后注册 `clippress-media://` 协议处理器。 */
export function registerMediaProtocol(): void {
  protocol?.handle?.(MEDIA_SCHEME, createMediaProtocolHandler())
}
