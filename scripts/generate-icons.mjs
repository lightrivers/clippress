#!/usr/bin/env node
/**
 * ClipPress · 图标生成脚本（纯 Node，零第三方依赖）
 *
 * 产出：
 *   build/icon.svg   矢量源文件（暖纸 + 森林绿 + 白色胶片几何）
 *   build/icon.png   1024x1024 RGBA
 *   build/icon.ico   Windows 图标，内嵌 16/32/48/64/128/256 PNG
 *   build/icon.icns  macOS 图标，内嵌 16/32/64/128/256/512/1024 PNG
 *
 * 实现说明：
 *   - 不依赖 sharp / canvas 等原生模块；用 zlib 手写 PNG 编码器（RGBA、无滤波）。
 *   - 图形在 3 倍超采样画布上以圆角矩形/圆形/三角形光栅化，再面积平均降采样，
 *     得到平滑边缘；48 这类非整数倍尺寸用面积重采样。
 *   - ICO 用 PNG 压缩条目（Vista+ 格式）；ICNS 用 icp4/icp5/ic07..ic14 的 PNG 条目。
 *
 * 用法：node scripts/generate-icons.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_DIR = path.join(ROOT, 'build')

const MASTER = 1024 // 主图尺寸
const SS = 3 // 超采样倍数
const CANVAS = MASTER * SS

// ---------------------------------------------------------------- 颜色

const PAPER_TOP = [247, 240, 226] // #F7F0E2 暖纸
const PAPER_BOTTOM = [231, 216, 188] // #E7D8BC
const GREEN_TOP = [51, 82, 60] // #33523C 森林绿
const GREEN_BOTTOM = [28, 47, 35] // #1C2F23
const WHITE = [252, 249, 242, 255] // #FCF9F2 暖白
const HOLE = [34, 57, 42, 255] // #22392A 齿孔（森林绿）

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
const lerp = (a, b, t) => a + (b - a) * t
const mix = (c0, c1, t) => [
  Math.round(lerp(c0[0], c1[0], t)),
  Math.round(lerp(c0[1], c1[1], t)),
  Math.round(lerp(c0[2], c1[2], t))
]

// ---------------------------------------------------------------- 画布与光栅

function createCanvas(size) {
  return { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) }
}

/** source-over 混合单个像素（a: 0..255）。 */
function blendPixel(canvas, x, y, color) {
  const alpha = color[3] ?? 255
  if (alpha <= 0) return
  const d = canvas.data
  const i = (y * canvas.width + x) * 4
  const sa = alpha / 255
  const da = d[i + 3] / 255
  const outA = sa + da * (1 - sa)
  if (outA <= 0) {
    d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0
    return
  }
  d[i] = (color[0] * sa + d[i] * da * (1 - sa)) / outA
  d[i + 1] = (color[1] * sa + d[i + 1] * da * (1 - sa)) / outA
  d[i + 2] = (color[2] * sa + d[i + 2] * da * (1 - sa)) / outA
  d[i + 3] = outA * 255
}

function roundRectContains(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false
  if (r <= 0) return true
  const cx = Math.min(Math.max(px, x0 + r), x1 - r)
  const cy = Math.min(Math.max(py, y0 + r), y1 - r)
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy <= r * r
}

/**
 * 填充圆角矩形。
 * paint 可以是 [r,g,b,a]，也可以是 (px,py) => [r,g,b,a]。
 */
function fillRoundRect(canvas, x0, y0, x1, y1, r, paint) {
  const xs = Math.max(0, Math.floor(x0))
  const xe = Math.min(canvas.width - 1, Math.ceil(x1))
  const ys = Math.max(0, Math.floor(y0))
  const ye = Math.min(canvas.height - 1, Math.ceil(y1))
  const isPaint = typeof paint === 'function'
  for (let y = ys; y <= ye; y += 1) {
    const py = y + 0.5
    for (let x = xs; x <= xe; x += 1) {
      const px = x + 0.5
      if (!roundRectContains(px, py, x0, y0, x1, y1, r)) continue
      blendPixel(canvas, x, y, isPaint ? paint(px, py) : paint)
    }
  }
}

/** 圆角矩形描边（环）：外框内、内框外。 */
function strokeRoundRect(canvas, x0, y0, x1, y1, r, width, color) {
  const xs = Math.max(0, Math.floor(x0))
  const xe = Math.min(canvas.width - 1, Math.ceil(x1))
  const ys = Math.max(0, Math.floor(y0))
  const ye = Math.min(canvas.height - 1, Math.ceil(y1))
  const ix0 = x0 + width
  const iy0 = y0 + width
  const ix1 = x1 - width
  const iy1 = y1 - width
  const ir = Math.max(0, r - width)
  for (let y = ys; y <= ye; y += 1) {
    const py = y + 0.5
    for (let x = xs; x <= xe; x += 1) {
      const px = x + 0.5
      if (!roundRectContains(px, py, x0, y0, x1, y1, r)) continue
      if (roundRectContains(px, py, ix0, iy0, ix1, iy1, ir)) continue
      blendPixel(canvas, x, y, color)
    }
  }
}

/** 三角形（重心坐标判断，边缘由超采样平滑）。 */
function fillTriangle(canvas, a, b, c, color) {
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])))
  const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
  const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])))
  const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  if (Math.abs(area) < 1e-6) return
  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area
      const w2 = 1 - w0 - w1
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      blendPixel(canvas, x, y, color)
    }
  }
}

/** 纵向渐变 paint（按行缓存颜色，避免逐像素分配）。 */
function verticalGradient(c0, c1, y0, y1) {
  let cachedY = -1
  let cachedColor = null
  return (_px, py) => {
    if (py !== cachedY) {
      cachedY = py
      cachedColor = [...mix(c0, c1, clamp01((py - y0) / (y1 - y0))), 255]
    }
    return cachedColor
  }
}

// ---------------------------------------------------------------- 降采样

/** 整数倍面积平均降采样（带 premultiplied alpha，避免透明边发黑）。 */
function downsample(canvas, factor) {
  const size = canvas.width / factor
  const dst = new Uint8ClampedArray(size * size * 4)
  const src = canvas.data
  const samples = factor * factor
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < factor; sy += 1) {
        const rowBase = ((y * factor + sy) * canvas.width + x * factor) * 4
        for (let sx = 0; sx < factor; sx += 1) {
          const i = rowBase + sx * 4
          const al = src[i + 3] / 255
          r += src[i] * al
          g += src[i + 1] * al
          b += src[i + 2] * al
          a += al
        }
      }
      const o = (y * size + x) * 4
      if (a > 0) {
        dst[o] = r / a
        dst[o + 1] = g / a
        dst[o + 2] = b / a
        dst[o + 3] = (a / samples) * 255
      }
    }
  }
  return { width: size, height: size, data: dst }
}

/** 任意尺寸面积重采样（用于 48px 等非整数倍）。 */
function resample(src, dw, dh) {
  const dst = new Uint8ClampedArray(dw * dh * 4)
  const sxScale = src.width / dw
  const syScale = src.height / dh
  for (let dy = 0; dy < dh; dy += 1) {
    const sy0 = dy * syScale
    const sy1 = sy0 + syScale
    const iy0 = Math.floor(sy0)
    const iy1 = Math.min(src.height - 1, Math.ceil(sy1) - 1)
    for (let dx = 0; dx < dw; dx += 1) {
      const sx0 = dx * sxScale
      const sx1 = sx0 + sxScale
      const ix0 = Math.floor(sx0)
      const ix1 = Math.min(src.width - 1, Math.ceil(sx1) - 1)
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let total = 0
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const w = wx * wy
          const i = (sy * src.width + sx) * 4
          const al = src.data[i + 3] / 255
          r += src.data[i] * al * w
          g += src.data[i + 1] * al * w
          b += src.data[i + 2] * al * w
          a += al * w
          total += w
        }
      }
      const o = (dy * dw + dx) * 4
      if (a > 0) {
        dst[o] = r / a
        dst[o + 1] = g / a
        dst[o + 2] = b / a
        dst[o + 3] = (a / total) * 255
      }
    }
  }
  return { width: dw, height: dh, data: dst }
}

// ---------------------------------------------------------------- PNG 编码

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([length, typeBuf, data, crcBuf])
}

/** RGBA8 → PNG（无滤波，zlib level 9）。 */
function encodePng(image) {
  const { width, height, data } = image
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0 // filter: none
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

// ---------------------------------------------------------------- ICO / ICNS 容器

/** ICO：每个尺寸一条 PNG 压缩条目（Vista+）。 */
function encodeIco(images) {
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(count, 4)

  const entries = Buffer.alloc(16 * count)
  let offset = 6 + 16 * count
  images.forEach((image, index) => {
    const base = index * 16
    entries[base] = image.size >= 256 ? 0 : image.size // 256 记作 0
    entries[base + 1] = image.size >= 256 ? 0 : image.size
    entries[base + 2] = 0 // palette
    entries[base + 3] = 0 // reserved
    entries.writeUInt16LE(1, base + 4) // color planes
    entries.writeUInt16LE(32, base + 6) // bits per pixel
    entries.writeUInt32LE(image.png.length, base + 8)
    entries.writeUInt32LE(offset, base + 12)
    offset += image.png.length
  })

  return Buffer.concat([header, entries, ...images.map((image) => image.png)])
}

/**
 * ICNS 类型 ↔ 尺寸对应（含 @2x 别名）：
 *   icp4 16, icp5 32, icp6 64(备用), ic07 128, ic08 256, ic09 512, ic10 1024,
 *   ic11 16@2x=32, ic12 32@2x=64, ic13 128@2x=256, ic14 256@2x=512
 */
const ICNS_LAYOUT = [
  { type: 'icp4', size: 16 },
  { type: 'icp5', size: 32 },
  { type: 'ic11', size: 32 },
  { type: 'ic12', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic08', size: 256 },
  { type: 'ic13', size: 256 },
  { type: 'ic09', size: 512 },
  { type: 'ic14', size: 512 },
  { type: 'ic10', size: 1024 }
]

function encodeIcns(imagesBySize) {
  const chunks = ICNS_LAYOUT.map(({ type, size }) => {
    const png = imagesBySize.get(size)
    if (!png) throw new Error(`ICNS 缺少 ${size}px 图像`)
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(8)
  header.write('icns', 0, 'ascii')
  header.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([header, body])
}

// ---------------------------------------------------------------- 图形

/**
 * 在 3 倍超采样画布上画图标：
 *   暖纸圆角底 → 森林绿内板 → 压印细线 → 白色胶片带 → 齿孔 → 中央绿窗 + 白色播放三角
 */
function drawMaster() {
  const canvas = createCanvas(CANVAS)
  const s = SS
  const rect = (x0, y0, x1, y1, r, paint) =>
    fillRoundRect(canvas, x0 * s, y0 * s, x1 * s, y1 * s, r * s, paint)

  // 1) 暖纸圆角底
  rect(20, 20, 1004, 1004, 232, verticalGradient(PAPER_TOP, PAPER_BOTTOM, 20 * s, 1004 * s))

  // 2) 森林绿内板
  rect(96, 96, 928, 928, 180, verticalGradient(GREEN_TOP, GREEN_BOTTOM, 96 * s, 928 * s))

  // 3) 压印细线（暖纸色，低透明度）
  strokeRoundRect(canvas, 132 * s, 132 * s, 892 * s, 892 * s, 148 * s, 5 * s, [247, 240, 226, 46])

  // 4) 白色胶片带
  rect(156, 364, 868, 660, 36, WHITE)

  // 5) 上下两排齿孔（森林绿，像打在胶片上的孔）
  const holeWidth = 48
  const holeHeight = 36
  const holeRadius = 9
  const holeCenters = []
  const firstCenter = 200
  const lastCenter = 824
  const holeCount = 6
  for (let i = 0; i < holeCount; i += 1) {
    holeCenters.push(firstCenter + ((lastCenter - firstCenter) * i) / (holeCount - 1))
  }
  for (const cx of holeCenters) {
    rect(cx - holeWidth / 2, 380, cx + holeWidth / 2, 380 + holeHeight, holeRadius, HOLE)
    rect(cx - holeWidth / 2, 608, cx + holeWidth / 2, 608 + holeHeight, holeRadius, HOLE)
  }

  // 6) 中央绿窗（胶片画格）
  rect(248, 432, 776, 592, 24, verticalGradient(GREEN_TOP, GREEN_BOTTOM, 96 * s, 928 * s))

  // 7) 白色播放三角（视觉重心略右移）
  fillTriangle(
    canvas,
    [468 * s, 460 * s],
    [468 * s, 564 * s],
    [572 * s, 512 * s],
    WHITE
  )

  return canvas
}

/** 生成与光栅版一致的 SVG 源文件。 */
function buildSvg() {
  const holes = []
  const holeWidth = 48
  const holeHeight = 36
  const firstCenter = 200
  const lastCenter = 824
  for (let i = 0; i < 6; i += 1) {
    const cx = firstCenter + ((lastCenter - firstCenter) * i) / 5
    const x = cx - holeWidth / 2
    holes.push(`    <rect x="${x.toFixed(1)}" y="380" width="${holeWidth}" height="${holeHeight}" rx="9" fill="#22392A"/>`)
    holes.push(`    <rect x="${x.toFixed(1)}" y="608" width="${holeWidth}" height="${holeHeight}" rx="9" fill="#22392A"/>`)
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="paper" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F7F0E2"/>
      <stop offset="1" stop-color="#E7D8BC"/>
    </linearGradient>
    <linearGradient id="forest" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#33523C"/>
      <stop offset="1" stop-color="#1C2F23"/>
    </linearGradient>
  </defs>
  <!-- 暖纸底 -->
  <rect x="20" y="20" width="984" height="984" rx="232" fill="url(#paper)"/>
  <!-- 森林绿内板 -->
  <rect x="96" y="96" width="832" height="832" rx="180" fill="url(#forest)"/>
  <!-- 压印细线 -->
  <rect x="132" y="132" width="760" height="760" rx="148" fill="none" stroke="#F7F0E2" stroke-opacity="0.18" stroke-width="5"/>
  <!-- 白色胶片带 -->
  <rect x="156" y="364" width="712" height="296" rx="36" fill="#FCF9F2"/>
  <!-- 齿孔 -->
${holes.join('\n')}
  <!-- 中央画格 -->
  <rect x="248" y="432" width="528" height="160" rx="24" fill="url(#forest)"/>
  <!-- 播放三角 -->
  <path d="M468 460 L468 564 L572 512 Z" fill="#FCF9F2"/>
</svg>
`
}

// ---------------------------------------------------------------- 主流程

function writeFileEnsured(filePath, buffer) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, buffer)
  const size = fs.statSync(filePath).size
  if (size <= 0) throw new Error(`生成的文件为空：${filePath}`)
  return size
}

function main() {
  const startedAt = Date.now()
  fs.mkdirSync(BUILD_DIR, { recursive: true })

  process.stdout.write('ClipPress · 生成图标\n')
  process.stdout.write(`  画布 ${CANVAS}x${CANVAS}（${SS}x 超采样）→ 主图 ${MASTER}x${MASTER}\n`)

  // 1) 矢量源文件
  const svgSize = writeFileEnsured(path.join(BUILD_DIR, 'icon.svg'), Buffer.from(buildSvg(), 'utf8'))
  process.stdout.write(`  ✓ build/icon.svg     ${(svgSize / 1024).toFixed(1)} KB\n`)

  // 2) 光栅主图
  const masterCanvas = drawMaster()
  const master = downsample(masterCanvas, SS)

  // 3) 各尺寸 PNG（缓存复用，ICO/ICNS 共用）
  const pngBySize = new Map()
  const neededSizes = [1024, 512, 256, 128, 64, 48, 32, 16]
  for (const size of neededSizes) {
    const image = size === MASTER ? master : resample(master, size, size)
    pngBySize.set(size, encodePng(image))
  }

  // 4) build/icon.png
  const pngSize = writeFileEnsured(path.join(BUILD_DIR, 'icon.png'), pngBySize.get(1024))
  process.stdout.write(`  ✓ build/icon.png     ${(pngSize / 1024).toFixed(1)} KB  (1024x1024)\n`)

  // 5) build/icon.ico（16/32/48/64/128/256）
  const icoSizes = [16, 32, 48, 64, 128, 256]
  const ico = encodeIco(icoSizes.map((size) => ({ size, png: pngBySize.get(size) })))
  const icoSize = writeFileEnsured(path.join(BUILD_DIR, 'icon.ico'), ico)
  process.stdout.write(
    `  ✓ build/icon.ico     ${(icoSize / 1024).toFixed(1)} KB  (${icoSizes.join('/')} PNG 条目)\n`
  )

  // 6) build/icon.icns（16/32/64/128/256/512/1024）
  const icns = encodeIcns(pngBySize)
  const icnsSize = writeFileEnsured(path.join(BUILD_DIR, 'icon.icns'), icns)
  process.stdout.write(
    `  ✓ build/icon.icns    ${(icnsSize / 1024).toFixed(1)} KB  (${ICNS_LAYOUT.map((item) => `${item.type}:${item.size}`).join(' ')})\n`
  )

  // 7) 自检：容器头 + 条目数
  const icoBuf = fs.readFileSync(path.join(BUILD_DIR, 'icon.ico'))
  if (icoBuf.readUInt16LE(2) !== 1 || icoBuf.readUInt16LE(4) !== icoSizes.length) {
    throw new Error('ICO 头校验失败')
  }
  const icnsBuf = fs.readFileSync(path.join(BUILD_DIR, 'icon.icns'))
  if (icnsBuf.toString('ascii', 0, 4) !== 'icns' || icnsBuf.readUInt32BE(4) !== icnsBuf.length) {
    throw new Error('ICNS 头校验失败')
  }
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
  process.stdout.write(`\n✓ 完成（${elapsed}s）：build/icon.svg、build/icon.png、build/icon.ico、build/icon.icns\n`)
}

try {
  main()
} catch (err) {
  process.stderr.write(`\n✗ 图标生成失败：${err && err.message ? err.message : String(err)}\n`)
  process.exit(1)
}
