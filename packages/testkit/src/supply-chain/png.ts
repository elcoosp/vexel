/**
 * M28 (milestones/M28.md) — "Replace `zip`/`sips` usage with Node
 * implementations; remove nested try/catch."
 *
 * The Edge Partner Center icon (300x300 PNG) was the last native-tool
 * dependency of the release pipeline: `scripts/build-store-zips.ts` shelled
 * out to `sips` (macOS-only) with an `ffmpeg` fallback buried in nested
 * try/catch, which blocked Windows CI for release jobs and silently reused
 * a stale icon when both tools were missing. This module is the pure-Node
 * replacement: decode (RGBA/RGB 8-bit, non-interlaced, filters 0-4 — fail
 * closed on anything else), deterministic area-average resample (integer
 * math) and re-encode (zlib level 9, fixed chunk order, no time metadata).
 * Byte-identity across runs is the same property the M22 archive builders
 * already guarantee for the zips.
 */
import { deflateSync, inflateSync } from 'node:zlib'
import { crc32 } from './deterministic-zip.ts'

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

/** Raised for any PNG shape this decoder refuses (fail closed, one reason). */
export class PngDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PngDecodeError'
  }
}

export interface DecodedPng {
  width: number
  height: number
  /** 6 = RGBA8, 2 = RGB8. Anything else is rejected before decode. */
  colorType: number
  /** Decoded, filter-reconstructed pixels, always RGBA (alpha 255 for RGB). */
  rgba: Uint8Array
}

interface Chunk {
  type: string
  body: Uint8Array
}

function readChunks(bytes: Uint8Array): Chunk[] {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new PngDecodeError('not a PNG (signature mismatch)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: Chunk[] = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    if (offset + 12 + length > bytes.length) {
      throw new PngDecodeError('truncated PNG (chunk overruns the buffer)')
    }
    const type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString('latin1')
    chunks.push({ type, body: bytes.subarray(offset + 8, offset + 8 + length) })
    offset += 12 + length
    if (type === 'IEND') break
  }
  if (chunks.length === 0 || chunks[chunks.length - 1].type !== 'IEND') {
    throw new PngDecodeError('truncated PNG (no IEND chunk)')
  }
  return chunks
}

/** Paeth predictor (PNG spec, section 6.1). */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function reconstruct(
  raw: Uint8Array,
  width: number,
  height: number,
  bytesPerPx: number
): Uint8Array {
  const stride = width * bytesPerPx
  const out = new Uint8Array(stride * height)
  let pos = 0
  for (let y = 0; y < height; y++) {
    if (pos >= raw.length) throw new PngDecodeError('truncated PNG (scanline data)')
    const filter = raw[pos++]
    const rowStart = y * stride
    for (let x = 0; x < stride; x++) {
      const cur = raw[pos++] ?? 0
      const left = x >= bytesPerPx ? out[rowStart + x - bytesPerPx] : 0
      const up = y > 0 ? out[rowStart - stride + x] : 0
      const upLeft = y > 0 && x >= bytesPerPx ? out[rowStart - stride + x - bytesPerPx] : 0
      let value: number
      switch (filter) {
        case 0:
          value = cur
          break
        case 1:
          value = cur + left
          break
        case 2:
          value = cur + up
          break
        case 3:
          value = cur + ((left + up) >> 1)
          break
        case 4:
          value = cur + paeth(left, up, upLeft)
          break
        default:
          throw new PngDecodeError('unsupported filter type ' + String(filter))
      }
      out[rowStart + x] = value & 0xff
    }
  }
  if (pos !== raw.length) throw new PngDecodeError('trailing scanline data')
  return out
}

/**
 * Decode a PNG into RGBA pixels. Supported: 8-bit truecolor with or without
 * alpha, non-interlaced (the only shapes the repo's own assets use).
 * Grayscale, palette, 16-bit and Adam7 input fail closed with a reason.
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  const chunks = readChunks(bytes)
  const ihdr = chunks.find((c) => c.type === 'IHDR')
  if (!ihdr || ihdr.body.length !== 13) throw new PngDecodeError('missing or malformed IHDR')
  const v = new DataView(ihdr.body.buffer, ihdr.body.byteOffset, ihdr.body.byteLength)
  const width = v.getUint32(0)
  const height = v.getUint32(4)
  const bitDepth = ihdr.body[8]
  const colorType = ihdr.body[9]
  const compression = ihdr.body[10]
  const filterMethod = ihdr.body[11]
  const interlace = ihdr.body[12]
  if (width === 0 || height === 0) throw new PngDecodeError('empty image dimensions')
  if (bitDepth !== 8) throw new PngDecodeError('unsupported bit depth ' + String(bitDepth))
  if (colorType !== 6 && colorType !== 2) {
    throw new PngDecodeError('unsupported color type ' + String(colorType) + ' (need RGBA/RGB)')
  }
  if (compression !== 0 || filterMethod !== 0) {
    throw new PngDecodeError('unsupported compression/filter method')
  }
  if (interlace !== 0) throw new PngDecodeError('interlaced PNG is not supported')
  const idat = Buffer.concat(
    chunks.filter((c) => c.type === 'IDAT').map((c) => Buffer.from(c.body))
  )
  if (idat.length === 0) throw new PngDecodeError('missing IDAT chunk')
  const bytesPerPx = colorType === 6 ? 4 : 3
  const raw = new Uint8Array(inflateSync(idat))
  const pixels = reconstruct(raw, width, height, bytesPerPx)
  if (colorType === 6) return { width, height, colorType, rgba: pixels }
  // RGB → RGBA (opaque).
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, s = 0, d = 0; i < width * height; i++, s += 3, d += 4) {
    rgba[d] = pixels[s]
    rgba[d + 1] = pixels[s + 1]
    rgba[d + 2] = pixels[s + 2]
    rgba[d + 3] = 255
  }
  return { width, height, colorType, rgba }
}

/**
 * Deterministic area-average (box) resample. Every destination pixel
 * averages the exact source rectangle it covers in integer math — no
 * floating point, so the output is byte-stable across platforms. For
 * upscaling the destination pixel falls back to the nearest source pixel.
 */
export function resizeRgbaAreaAverage(
  rgba: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8Array {
  if (rgba.length !== srcW * srcH * 4) {
    throw new Error(
      'rgba buffer length ' +
        String(rgba.length) +
        ' does not match ' +
        String(srcW) +
        'x' +
        String(srcH)
    )
  }
  if (dstW === 0 || dstH === 0) throw new Error('destination dimensions must be positive')
  const out = new Uint8Array(dstW * dstH * 4)
  for (let dy = 0; dy < dstH; dy++) {
    // Half-open source rows covered by this destination row.
    const y0 = Math.floor((dy * srcH) / dstH)
    const y1 = Math.max(y0 + 1, Math.floor(((dy + 1) * srcH) / dstH) || y0 + 1)
    for (let dx = 0; dx < dstW; dx++) {
      const x0 = Math.floor((dx * srcW) / dstW)
      const x1 = Math.max(x0 + 1, Math.floor(((dx + 1) * srcW) / dstW) || x0 + 1)
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * srcW + x) * 4
          r += rgba[i]
          g += rgba[i + 1]
          b += rgba[i + 2]
          a += rgba[i + 3]
          count++
        }
      }
      const o = (dy * dstW + dx) * 4
      out[o] = Math.round(r / count)
      out[o + 1] = Math.round(g / count)
      out[o + 2] = Math.round(b / count)
      out[o + 3] = Math.round(a / count)
    }
  }
  return out
}

function pngChunk(type: string, body: Uint8Array): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length, 0)
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(body)])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(new Uint8Array(typed)), 0)
  return Buffer.concat([len, typed, crc])
}

/**
 * Encode RGBA pixels as an 8-bit RGBA PNG: filter-0 scanlines, zlib level 9
 * IDAT, fixed chunk order (IHDR, IDAT, IEND), no ancillary chunks — the
 * byte output depends only on the input pixels, which is what makes the
 * store icon reproducible like the M22 archives.
 */
export function rgbaPngBytes(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (rgba.length !== width * height * 4) {
    throw new Error(
      'rgba buffer length ' +
        String(rgba.length) +
        ' does not match ' +
        String(width) +
        'x' +
        String(height)
    )
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(6, 9) // color type RGBA
  ihdr.writeUInt8(0, 10) // compression: deflate
  ihdr.writeUInt8(0, 11) // filter method 0
  ihdr.writeUInt8(0, 12) // no interlace
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: None
    Buffer.from(rgba.subarray(y * stride, (y + 1) * stride)).copy(raw, y * (stride + 1) + 1)
  }
  // PNG packs a zlib stream (RFC 1950), not raw deflate — deflateSync, so
  // the bytes decode with plain inflateSync like any PNG reader.
  const idat = deflateSync(raw, { level: 9 })
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(PNG_SIGNATURE),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', idat),
      pngChunk('IEND', new Uint8Array(0)),
    ])
  )
}

/** The Edge store icon spec: 300x300 RGBA PNG, generated deterministically. */
export const EDGE_ICON_SIZE = 300

/** Decode + resample any supported source PNG to the 300x300 Edge icon. */
export function resizePngToEdgeIcon(src: Uint8Array): Uint8Array {
  const img = decodePng(src)
  const resized = resizeRgbaAreaAverage(
    img.rgba,
    img.width,
    img.height,
    EDGE_ICON_SIZE,
    EDGE_ICON_SIZE
  )
  return rgbaPngBytes(EDGE_ICON_SIZE, EDGE_ICON_SIZE, resized)
}
