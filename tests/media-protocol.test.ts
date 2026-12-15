import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn()
  }
}))

import { buildMediaURL, isAbsoluteMediaPath, MEDIA_SCHEME, parseMediaURL } from '../src/shared/media-url'
import {
  createMediaProtocolHandler,
  mimeTypeForVideoPath,
  parseByteRange
} from '../src/main/media-protocol'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippress-media-proto-'))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('自定义媒体 URL 编码与解析', () => {
  it('安全无损编码 Windows 盘符、UNC 路径以及中文/#/?/%/空格/&/+', () => {
    const samples = [
      'D:\\Videos\\2026旅行\\DJI #01 (100%) & 测试?.mp4',
      '\\\\NAS-01\\share\\相机原片\\A+B #2.mov',
      '/Users/test/Movies/demo #1?v=2&x=100%.mp4'
    ]
    for (const sample of samples) {
      const url = buildMediaURL(sample, 1700000000)
      expect(url.startsWith(`${MEDIA_SCHEME}://local/video?`)).toBe(true)
      expect(parseMediaURL(url)).toBe(sample)
    }
  })

  it('拒绝非法协议、错误路径或空路径', () => {
    expect(buildMediaURL('')).toBe('')
    expect(parseMediaURL('file:///D:/a.mp4')).toBeNull()
    expect(parseMediaURL(`${MEDIA_SCHEME}://other/video?path=D%3A%5Ca.mp4`)).toBeNull()
    expect(parseMediaURL(`${MEDIA_SCHEME}://local/video?path=relative/video.mp4`)).toBeNull()
    expect(isAbsoluteMediaPath('D:\\a.mp4')).toBe(true)
    expect(isAbsoluteMediaPath('\\\\server\\share\\a.mp4')).toBe(true)
    expect(isAbsoluteMediaPath('relative\\a.mp4')).toBe(false)
    expect(isAbsoluteMediaPath('D:\\a\0b.mp4')).toBe(false)
  })
})

describe('HTTP Range 与 MIME 解析', () => {
  it('覆盖全量、闭区间、开区间、后缀区间与越界 416', () => {
    expect(parseByteRange(null, 100)).toBeNull()
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ ok: true, start: 0, end: 9 })
    expect(parseByteRange('bytes=10-', 100)).toEqual({ ok: true, start: 10, end: 99 })
    expect(parseByteRange('bytes=50-999', 100)).toEqual({ ok: true, start: 50, end: 99 })
    expect(parseByteRange('bytes=-20', 100)).toEqual({ ok: true, start: 80, end: 99 })
    expect(parseByteRange('bytes=-500', 100)).toEqual({ ok: true, start: 0, end: 99 })
    expect(parseByteRange('bytes=100-', 100)).toEqual({ ok: false })
    expect(parseByteRange('bytes=50-10', 100)).toEqual({ ok: false })
    expect(parseByteRange('bytes=-', 100)).toEqual({ ok: false })
    expect(parseByteRange('bytes=0-0', 0)).toEqual({ ok: false })
  })

  it('按扩展名返回正确的视频 MIME', () => {
    expect(mimeTypeForVideoPath('a.MP4')).toBe('video/mp4')
    expect(mimeTypeForVideoPath('a.mov')).toBe('video/quicktime')
    expect(mimeTypeForVideoPath('a.mkv')).toBe('video/x-matroska')
    expect(mimeTypeForVideoPath('a.mts')).toBe('video/mp2t')
  })
})

describe('createMediaProtocolHandler', () => {
  const handle = createMediaProtocolHandler()

  it('支持中文/#/% 路径的全量 GET、206 Range GET 与 HEAD，且流读取不锁文件', async () => {
    const dir = path.join(tempDir(), '中文 #100% 目录')
    fs.mkdirSync(dir, { recursive: true })
    const filePath = path.join(dir, '测试 #视频 100% & (1).mp4')
    fs.writeFileSync(filePath, Buffer.from('0123456789ABCDEF'))

    const url = buildMediaURL(filePath, 123)

    // 1. 全量 GET
    const fullRes = await handle(new Request(url, { method: 'GET' }))
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(fullRes.headers.get('Content-Type')).toBe('video/mp4')
    expect(fullRes.headers.get('Content-Length')).toBe('16')
    expect(await fullRes.text()).toBe('0123456789ABCDEF')

    // 2. Range 206 GET
    const rangeRes = await handle(new Request(url, { method: 'GET', headers: { Range: 'bytes=4-9' } }))
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('Content-Range')).toBe('bytes 4-9/16')
    expect(rangeRes.headers.get('Content-Length')).toBe('6')
    expect(await rangeRes.text()).toBe('456789')

    // 3. HEAD 206（无 body）
    const headRes = await handle(new Request(url, { method: 'HEAD', headers: { Range: 'bytes=0-3' } }))
    expect(headRes.status).toBe(206)
    expect(headRes.headers.get('Content-Range')).toBe('bytes 0-3/16')
    expect(headRes.headers.get('Content-Length')).toBe('4')
    expect(await headRes.text()).toBe('')

    // 4. Range 越界 416
    const badRangeRes = await handle(new Request(url, { method: 'GET', headers: { Range: 'bytes=99-120' } }))
    expect(badRangeRes.status).toBe(416)
    expect(badRangeRes.headers.get('Content-Range')).toBe('bytes */16')
  })

  it('缺失文件返回 404、目录返回 403、非 GET/HEAD 返回 405、非法 URL 返回 400', async () => {
    const dir = tempDir()
    const missingUrl = buildMediaURL(path.join(dir, 'nope.mp4'))
    expect((await handle(new Request(missingUrl))).status).toBe(404)

    const dirUrl = buildMediaURL(dir)
    expect((await handle(new Request(dirUrl))).status).toBe(403)

    expect((await handle(new Request(missingUrl, { method: 'POST' }))).status).toBe(405)
    expect((await handle(new Request(`${MEDIA_SCHEME}://local/video?path=relative.mp4`))).status).toBe(400)
  })
})
