export const MEDIA_SCHEME = 'clippress-media'
const MEDIA_HOST = 'local'
const MEDIA_PATH = '/video'

/**
 * 将本地绝对路径编码为自定义协议 URL（`clippress-media://local/video?path=...`）。
 * 使用 query 参数承载原始路径，避免 Windows 盘符、UNC 路径及 `#` / `?` / `%` / 空格 / 中文
 * 在 URL pathname 解析时产生歧义。
 */
export function buildMediaURL(filePath: string, cacheBust?: number): string {
  const raw = String(filePath ?? '').trim()
  if (!raw) return ''
  const url = new URL(`${MEDIA_SCHEME}://${MEDIA_HOST}${MEDIA_PATH}`)
  url.searchParams.set('path', raw)
  if (cacheBust != null && Number.isFinite(cacheBust)) {
    url.searchParams.set('v', String(Math.trunc(cacheBust)))
  }
  return url.toString()
}

/**
 * 判断路径是否为绝对本地路径（支持 Windows 盘符、UNC 路径以及 POSIX 路径）。
 * 在 shared 层保持零 Node 依赖，供协议层和单测共同复用。
 */
export function isAbsoluteMediaPath(filePath: string): boolean {
  if (!filePath || filePath.includes('\0')) return false
  if (/^[a-zA-Z]:[\\/]/.test(filePath)) return true
  if (filePath.startsWith('\\\\') || filePath.startsWith('//')) return true
  return filePath.startsWith('/')
}

/**
 * 从自定义媒体协议 URL 中还原并校验本地文件绝对路径；非法 URL 返回 null。
 */
export function parseMediaURL(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== `${MEDIA_SCHEME}:`) return null
  if (url.hostname !== MEDIA_HOST || url.pathname !== MEDIA_PATH) return null
  const filePath = url.searchParams.get('path')
  if (!filePath || !isAbsoluteMediaPath(filePath)) return null
  return filePath
}
