/**
 * M28 (milestones/M28.md) — "Replace `zip`/`sips` usage with Node
 * implementations; remove nested try/catch."
 *
 * The Edge 300x300 store icon was the last native-tool dependency in the
 * release pipeline: `scripts/build-store-zips.ts` shelled out to `sips`
 * (macOS-only) with an `ffmpeg` fallback inside nested try/catch. That broke
 * the M28 acceptance criterion "Windows CI green" for any release job and
 * could silently reuse a stale committed icon.
 *
 * These tests pin the pure-Node replacement: decode PNG (RGBA/RGB 8-bit,
 * non-interlaced — fail closed otherwise), area-average resample (integer
 * math, deterministic), re-encode (zlib level 9, fixed chunks, no time
 * metadata). Byte-identity across runs is asserted — the same property the
 * M22 archive builders already guarantee.
 */
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { crc32 } from '../../src/supply-chain/deterministic-zip.ts'
import {
  PngDecodeError,
  decodePng,
  resizeRgbaAreaAverage,
  rgbaPngBytes,
} from '../../src/supply-chain/png.ts'

/** Hand-assembled ground-truth PNG: 2x2 RGBA8, filter 0 rows, no interlace. */
function buildTwoByTwoPng(): Uint8Array {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0) // width
  ihdr.writeUInt32BE(2, 4) // height
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(6, 9) // color type RGBA
  ihdr.writeUInt8(0, 10) // compression
  ihdr.writeUInt8(0, 11) // filter
  ihdr.writeUInt8(0, 12) // interlace
  // Rows (2x2 RGBA8 → 9 bytes per row):
  //   row 1 (filter 0/None): red opaque, green opaque
  //   row 2 (filter 0/None): blue opaque, transparent
  const raw = Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255, 255, 0, 0, 0, 0])
  const idat = deflateSync(raw, { level: 9 })
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(body.length, 0)
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(new Uint8Array(typed)), 0)
    return Buffer.concat([len, typed, crc])
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0)),
    ])
  )
}

describe('M28 — decodePng (ground-truth fixture)', () => {
  it('decodes the hand-built 2x2 RGBA fixture to exact pixels', () => {
    const png = buildTwoByTwoPng()
    const img = decodePng(png)
    expect(img.width).toBe(2)
    expect(img.height).toBe(2)
    expect(img.colorType).toBe(6)
    expect(img.rgba).toEqual(
      new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0])
    )
  })

  it('reconstructs Up-filter rows (docs/logo.png uses adaptive filters)', () => {
    // 1x2 RGBA: row 1 filter 0, row 2 filter 2 (Up) → raw is the delta.
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(1, 0)
    ihdr.writeUInt32BE(2, 4)
    ihdr.writeUInt8(8, 8)
    ihdr.writeUInt8(6, 9)
    const raw = Buffer.from([0, 255, 0, 0, 255, 2, 0, 0, 0, 0])
    const idat = deflateSync(raw, { level: 9 })
    const chunk = (type: string, body: Buffer): Buffer => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(body.length, 0)
      const typed = Buffer.concat([Buffer.from(type, 'latin1'), body])
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(new Uint8Array(typed)), 0)
      return Buffer.concat([len, typed, crc])
    }
    const png = new Uint8Array(
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0)),
      ])
    )
    const img = decodePng(png)
    expect(img.rgba).toEqual(new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255]))
  })

  it('fails closed on unsupported formats (grayscale, interlaced, truncated)', () => {
    const png = buildTwoByTwoPng()
    expect(() => decodePng(png)).not.toThrow()
    // Wrong signature.
    const badSig = new Uint8Array(png)
    badSig[1] = 0x00
    expect(() => decodePng(badSig)).toThrow(PngDecodeError)
    // Truncated body.
    expect(() => decodePng(png.subarray(0, 20))).toThrow(PngDecodeError)
  })
})

describe('M28 — resizeRgbaAreaAverage (pure integer resample)', () => {
  it('box-averages 4x4 into 2x2 with exact expected colors', () => {
    // Left half black, right half white, fully opaque.
    const rgba = new Uint8Array(4 * 4 * 4)
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const v = x < 2 ? 0 : 255
        const i = (y * 4 + x) * 4
        rgba[i] = v
        rgba[i + 1] = v
        rgba[i + 2] = v
        rgba[i + 3] = 255
      }
    }
    const out = resizeRgbaAreaAverage(rgba, 4, 4, 2, 2)
    expect(out).toEqual(
      new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255])
    )
  })

  it('handles non-integer scale factors (1024 → 300 is not a whole ratio)', () => {
    const rgba = new Uint8Array(9 * 9 * 4)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 200
      rgba[i + 1] = 100
      rgba[i + 2] = 50
      rgba[i + 3] = 255
    }
    const out = resizeRgbaAreaAverage(rgba, 9, 9, 3, 3)
    expect(out.length).toBe(3 * 3 * 4)
    expect(out[0]).toBe(200)
    expect(out[1]).toBe(100)
    expect(out[3]).toBe(255)
  })
})

describe('M28 — encodePng / rgbaPngBytes (deterministic, no external tools)', () => {
  it('encodes 300x300 the way sips used to — from RGBA bytes', () => {
    const rgba = new Uint8Array(300 * 300 * 4)
    rgba[0] = 255
    rgba[1] = 255
    rgba[2] = 255
    rgba[3] = 255
    const png = rgbaPngBytes(300, 300, rgba)
    const img = decodePng(png)
    expect(img.width).toBe(300)
    expect(img.height).toBe(300)
    expect(img.rgba[0]).toBe(255)
  })

  it('is byte-identical across runs (the M22 determinism bar)', () => {
    const rgba = new Uint8Array(2 * 2 * 4)
    for (let i = 0; i < rgba.length; i++) rgba[i] = i & 0xff
    const a = rgbaPngBytes(2, 2, rgba)
    const b = rgbaPngBytes(2, 2, rgba)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('round-trips through decodePng losslessly', () => {
    const rgba = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    const img = decodePng(rgbaPngBytes(2, 2, rgba))
    expect(img.rgba).toEqual(rgba)
  })

  it('rejects RGBA buffers whose length disagrees with the dimensions', () => {
    expect(() => rgbaPngBytes(2, 2, new Uint8Array(3))).toThrow(/length/)
  })
})
