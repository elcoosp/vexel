/**
 * M48 (milestones/M48.md) — Rich intake: drag-drop, folders, images,
 * screenshots. The pure plan seam.
 *
 * M48.md scope lines pinned here (quoted verbatim):
 *   "Drop zone over composer with type routing (text/code/image/archive)."
 *   "Folder drop through File System Access with the context engine."
 *   "Image compression and EXIF stripping."
 *   "Clipboard image paste normalization to PNG/WebP."
 *   "Reject executables and archives by default with explanation."
 *
 * M48.md acceptance criteria pinned here (quoted verbatim):
 *   - "Dropping 100 files respects budget and shows a plan." ←
 *     planIntakeBatch: every accepted item fits the token budget (the
 *     plan NEVER returns totals.over), the rest land in `rejected` with
 *     the `budget` explanation, and the structured totals are the payload
 *     the drop-zone toast renders (the "shows a plan" half — the DOM
 *     rendering is pinned in test/dom/intake-drop.test.ts).
 *   - "EXIF removed from all images." ← stripImageExif over real
 *     hand-built JPEG (APP1 Exif), PNG (eXIf + tEXt chunks) and WebP
 *     (RIFF EXIF chunk) buffers: metadata gone, image bytes intact.
 *   - "Screenshots attach in < 1 s." ← SCREENSHOT_ATTACH_BUDGET_MS the
 *     capture flow measures itself against (the flow test is DOM-side;
 *     the budget constant is the contract).
 *
 * PURE module (no DOM, no chrome.*, no i18n): routing, budget math,
 * folder-entry planning, byte-level metadata stripping and crop geometry
 * stay headless so the drop zone can never become the 1.5 k-line closure
 * the audit flagged (PAT-01). User-facing explanations are stable slugs
 * (`archive-blocked`, `executable-blocked`, …) — the feature maps them to
 * localized messages.
 */
import { describe, expect, it } from 'vitest'
import { estimateTokens } from '@vexel/core'
import {
  CROP_MIN_SIZE,
  SCREENSHOT_ATTACH_BUDGET_MS,
  buildScreenshotFileName,
  classifyIntake,
  computeCropRect,
  planClipboardImage,
  planFolderIntake,
  planIntakeBatch,
  stripImageExif,
  type FolderEntrySpec,
  type IntakeItemSpec,
} from '../../src/features/intake'
import { planContext } from '@vexel/core'

// ---- byte builders (real container formats, minimal but valid) ----------

function u8(...parts: (number[] | Uint8Array)[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part instanceof Uint8Array ? part : new Uint8Array(part), at)
    at += part.length
  }
  return out
}

function ascii(text: string): Uint8Array {
  return new Uint8Array([...text].map((c) => c.charCodeAt(0)))
}

function be16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff]
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function le32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

/** Minimal JPEG: SOI, APP1-Exif (with a TIFF header inside), DHT, scan, EOI. */
function jpegWithExif(payload: string): Uint8Array {
  const exifPayload = ascii('Exif\u0000\u0000' + payload)
  const app1 = [0xff, 0xe1, ...be16(exifPayload.length + 2), ...exifPayload]
  const dht = [0xff, 0xc4, 0x00, 0x05, 0x00, 0x01, 0x00]
  const scan = [0xff, 0xda, 0x00, 0x08, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7a]
  return u8([0xff, 0xd8], app1, dht, scan, [0xff, 0xd9])
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  // CRC is not validated by the stripper (the decoder owns that); zeros
  // keep the fixture minimal and deterministic.
  return u8(be32(data.length), ascii(type), data, [0, 0, 0, 0])
}

const PNG_SIGNATURE = u8([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngWithMetadata(): Uint8Array {
  const ihdr = u8(be32(4), be32(4), [8, 6, 0, 0, 0])
  return u8(
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('eXIf', ascii('MM\u0000*\u0000\u0000\u0000\u0008\u0000\u0001')),
    pngChunk('tEXt', ascii('Comment\u0000made by camera')),
    pngChunk('IDAT', ascii('\u0000channeldata')),
    pngChunk('IEND', new Uint8Array(0))
  )
}

function webpWithExif(): Uint8Array {
  const vp8l = u8(ascii('VP8L'), le32(4), ascii('data'))
  const exif = u8(ascii('EXIF'), le32(8), ascii('MM\u0000*\u0000\u0000\u0000\u0000'))
  const body = u8(ascii('WEBP'), vp8l, exif)
  // RIFF box size = everything after the size field, LITTLE-endian.
  return u8(ascii('RIFF'), le32(body.length), body)
}

// ---- type routing ---------------------------------------------------------

describe('M48 — drop type routing (text/code/image/archive)', () => {
  it('routes text, code and images to attach', () => {
    expect(classifyIntake({ name: 'notes.txt', mime: 'text/plain', bytes: 10 })).toMatchObject({
      kind: 'text',
      action: 'attach',
    })
    expect(classifyIntake({ name: 'run.py', mime: null, bytes: 10 })).toMatchObject({
      kind: 'code',
      action: 'attach',
    })
    expect(classifyIntake({ name: 'ts.ts', mime: null, bytes: 10 })).toMatchObject({
      kind: 'code',
      action: 'attach',
    })
    expect(classifyIntake({ name: 'shot.png', mime: 'image/png', bytes: 10 })).toMatchObject({
      kind: 'image',
      action: 'attach',
    })
  })

  it('rejects archives and executables with a stable explanation slug', () => {
    expect(classifyIntake({ name: 'bundle.zip', mime: null, bytes: 10 })).toMatchObject({
      kind: 'archive',
      action: 'reject',
      reason: 'archive-blocked',
    })
    expect(classifyIntake({ name: 'tool.exe', mime: null, bytes: 10 })).toMatchObject({
      kind: 'executable',
      action: 'reject',
      reason: 'executable-blocked',
    })
    expect(classifyIntake({ name: 'setup.msi', mime: null, bytes: 10 })).toMatchObject({
      kind: 'executable',
      action: 'reject',
      reason: 'executable-blocked',
    })
  })

  it('rejects unknown types and oversized items with explanations', () => {
    expect(classifyIntake({ name: 'mystery.xyz', mime: null, bytes: 10 })).toMatchObject({
      kind: 'unknown',
      action: 'reject',
      reason: 'unknown-type',
    })
    // A bare .bin is firmware/driver territory — executable-blocked, fail-closed.
    expect(classifyIntake({ name: 'flash.bin', mime: null, bytes: 10 })).toMatchObject({
      kind: 'executable',
      action: 'reject',
      reason: 'executable-blocked',
    })
    expect(classifyIntake({ name: 'big.png', mime: 'image/png', bytes: 6 * 1024 * 1024 })).toEqual(
      expect.objectContaining({
        kind: 'image',
        action: 'reject',
        reason: 'too-large',
      })
    )
  })

  it('mime refines ambiguous extensions, never overrides the block lists', () => {
    // application/octet-stream with a text extension still reads as text.
    expect(
      classifyIntake({ name: 'README.md', mime: 'application/octet-stream', bytes: 10 })
    ).toMatchObject({ kind: 'text', action: 'attach' })
    // An image mime on an unlisted extension stays image (mime wins).
    expect(classifyIntake({ name: 'blob', mime: 'image/webp', bytes: 10 })).toMatchObject({
      kind: 'image',
      action: 'attach',
    })
  })
})

// ---- the 100-file budget plan ---------------------------------------------

function itemsFrom(count: number, bytesEach: number): IntakeItemSpec[] {
  return Array.from({ length: count }, (_, i) => ({
    name: 'file-' + String(i) + '.ts',
    mime: null,
    bytes: bytesEach,
    content: 'x'.repeat(bytesEach),
  }))
}

describe('M48 — "Dropping 100 files respects budget and shows a plan"', () => {
  it('accepts only what fits the token budget, rejects the rest with budget', () => {
    const budget = 4000
    const plan = planIntakeBatch(itemsFrom(100, 4096), { tokenBudget: budget })
    // Each 4096-char code body estimates to > 1000 tokens, so the budget
    // must cap the accepted list strictly below 100.
    expect(plan.accepted.length).toBeGreaterThan(0)
    expect(plan.accepted.length).toBeLessThan(100)
    expect(plan.rejected.length).toBe(100 - plan.accepted.length)
    for (const entry of plan.rejected) expect(entry.reason).toBe('budget')
    const acceptedTokens = plan.accepted.reduce(
      (sum, d) => sum + Math.max(1, Math.round(estimateTokens('x'.repeat(4096), d.name))),
      0
    )
    expect(acceptedTokens).toBeLessThanOrEqual(budget)
    expect(plan.totals.over).toBe(false)
    expect(plan.totals.accepted).toBe(plan.accepted.length)
    expect(plan.totals.rejected).toBe(plan.rejected.length)
  })

  it('keeps the full 100 files when the budget allows and warns past warnRatio', () => {
    const items = itemsFrom(100, 256)
    const budget = estimateTokens('x'.repeat(256), 'file-0.ts') * 100
    const plan = planIntakeBatch(items, { tokenBudget: budget })
    expect(plan.accepted.length).toBe(100)
    expect(plan.rejected.length).toBe(0)
    expect(plan.totals.over).toBe(false)
    const warnPlan = planIntakeBatch(items, {
      tokenBudget: budget * 1.5,
      warnRatio: 0.5,
    })
    expect(warnPlan.totals.warn).toBe(true)
  })

  it('blocks a single oversized item before the budget math', () => {
    const plan = planIntakeBatch(
      [{ name: 'huge.ts', mime: null, bytes: 10 * 1024 * 1024, content: 'x'.repeat(1024) }],
      { tokenBudget: 100_000, maxBytesPerItem: 5 * 1024 * 1024 }
    )
    expect(plan.accepted.length).toBe(0)
    expect(plan.rejected[0]).toMatchObject({ name: 'huge.ts', reason: 'too-large' })
  })

  it('reports the count cap when the drop exceeds maxItems', () => {
    const plan = planIntakeBatch(itemsFrom(250, 64), {
      tokenBudget: 10_000_000,
      maxItems: 200,
    })
    expect(plan.totals.countCapHit).toBe(true)
    expect(plan.accepted.length + plan.rejected.length).toBe(200)
  })
})

// ---- folder drop planning (→ context engine) -------------------------------

describe('M48 — folder drop planning through the context engine', () => {
  const entries: FolderEntrySpec[] = [
    { path: 'src/a.ts', depth: 1, bytes: 1200, isFile: true, mime: null },
    { path: 'src/deep/b.py', depth: 2, bytes: 900, isFile: true, mime: null },
    { path: 'src/assets/logo.png', depth: 2, bytes: 40_000, isFile: true, mime: 'image/png' },
    { path: 'src/dist.out', depth: 2, bytes: 10, isFile: true, mime: 'application/octet-stream' },
    { path: 'node_modules', depth: 1, bytes: 0, isFile: false, mime: null },
    {
      path: 'too/deep/one/two/three/four/file.txt',
      depth: 7,
      bytes: 100,
      isFile: true,
      mime: null,
    },
    { path: 'big.csv', depth: 1, bytes: 3 * 1024 * 1024, isFile: true, mime: 'text/csv' },
  ]

  it('keeps text/code entries as candidates and skips the rest with reasons', () => {
    const plan = planFolderIntake(entries)
    expect(plan.candidates.map((c) => c.path)).toEqual(['src/a.ts', 'src/deep/b.py'])
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.path, s.reason]))
    expect(reasons['node_modules']).toBe('not-a-file')
    expect(reasons['src/assets/logo.png']).toBe('binary')
    expect(reasons['src/dist.out']).toBe('binary')
    expect(reasons['too/deep/one/two/three/four/file.txt']).toBe('depth')
    expect(reasons['big.csv']).toBe('too-large')
    expect(plan.countCapHit).toBe(false)
  })

  it('feeds the accepted candidates straight into the M43 planner', async () => {
    const plan = planFolderIntake(entries.slice(0, 2))
    const paths = plan.candidates.map((c) => c.path)
    const files = new Map<string, string>([
      ['src/a.ts', 'export const a = 1\n'],
      ['src/deep/b.py', 'def b():\n    return 2\n'],
    ])
    const bundle = await planContext(
      paths,
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 4000,
        maxFileBytes: 64 * 1024,
      },
      {
        read: (relPath, cap) => {
          const body = files.get(relPath) ?? null
          return Promise.resolve(body === null ? null : body.slice(0, cap))
        },
      }
    )
    expect(bundle.included.map((f) => f.relPath).sort()).toEqual(['src/a.ts', 'src/deep/b.py'])
    expect(bundle.withinBudget).toBe(true)
  })

  it('stops planning once the entry cap is hit (bounded traversal)', () => {
    const many: FolderEntrySpec[] = Array.from({ length: 60 }, (_, i) => ({
      path: 'f' + String(i) + '.ts',
      depth: 1,
      bytes: 10,
      isFile: true,
      mime: null,
    }))
    const plan = planFolderIntake(many, { maxEntries: 50 })
    expect(plan.candidates.length).toBe(50)
    expect(plan.countCapHit).toBe(true)
  })
})

// ---- EXIF stripping ---------------------------------------------------------

describe('M48 — "EXIF removed from all images"', () => {
  it('strips the JPEG APP1 Exif segment and keeps the image bytes', () => {
    const tiffPayload = 'MM\u0000*\u0000\u0000\u0000\u0008\u0000\u0001\u011a\u0000\u0005'
    const dirty = jpegWithExif(tiffPayload)
    const result = stripImageExif(dirty)
    expect(result).not.toBeNull()
    expect(result?.imageKind).toBe('jpeg')
    expect(result?.removedSegments).toBe(1)
    // The APP1 marker (FF E1) and the Exif header are gone; SOI/EOI remain.
    const text = Buffer.from(result?.bytes ?? []).toString('latin1')
    expect(text.includes('Exif')).toBe(false)
    expect(result?.bytes[0]).toBe(0xff)
    expect(result?.bytes[1]).toBe(0xd8)
    expect(result?.bytes.at(-2)).toBe(0xff)
    expect(result?.bytes.at(-1)).toBe(0xd9)
  })

  it('keeps a JPEG without metadata byte-identical', () => {
    const plain = u8([0xff, 0xd8], [0xff, 0xc4, 0x00, 0x05, 0x00], [0xff, 0xd9])
    const result = stripImageExif(plain)
    expect(result?.removedSegments).toBe(0)
    expect(Buffer.from(result?.bytes ?? []).equals(Buffer.from(plain))).toBe(true)
  })

  it('strips PNG eXIf and tEXt chunks, keeps IHDR/IDAT/IEND', () => {
    const result = stripImageExif(pngWithMetadata())
    expect(result?.imageKind).toBe('png')
    expect(result?.removedSegments).toBe(2)
    const text = Buffer.from(result?.bytes ?? []).toString('latin1')
    expect(text.includes('eXIf')).toBe(false)
    expect(text.includes('tEXt')).toBe(false)
    expect(text.includes('IHDR')).toBe(true)
    expect(text.includes('IDAT')).toBe(true)
    expect(text.includes('IEND')).toBe(true)
  })

  it('strips the WebP EXIF RIFF chunk', () => {
    const result = stripImageExif(webpWithExif())
    expect(result?.imageKind).toBe('webp')
    expect(result?.removedSegments).toBe(1)
    const text = Buffer.from(result?.bytes ?? []).toString('latin1')
    expect(text.includes('EXIF')).toBe(false)
    expect(text.startsWith('RIFF')).toBe(true)
  })

  it('returns null for non-image bytes', () => {
    expect(stripImageExif(ascii('plain text, not an image'))).toBeNull()
  })
})

// ---- clipboard image normalization -----------------------------------------

describe('M48 — clipboard image paste normalization', () => {
  it('keeps PNG (metadata stripped in the byte pass) and WebP sources', () => {
    expect(planClipboardImage('image/png')).toMatchObject({
      targetMime: 'image/png',
      transform: 'strip-metadata',
    })
    expect(planClipboardImage('image/webp')).toMatchObject({
      targetMime: 'image/webp',
      transform: 'strip-metadata',
    })
  })

  it('re-encodes every other image source to PNG', () => {
    for (const mime of ['image/jpeg', 'image/gif', 'image/bmp', 'image/x-icon']) {
      expect(planClipboardImage(mime)).toMatchObject({
        targetMime: 'image/png',
        transform: 'reencode-png',
      })
    }
  })

  it('returns null for non-image mimes', () => {
    expect(planClipboardImage('text/plain')).toBeNull()
    expect(planClipboardImage(null)).toBeNull()
  })
})

// ---- crop geometry + screenshot budget -------------------------------------

describe('M48 — screenshot crop geometry and the < 1 s attach budget', () => {
  it('normalizes and clamps the drag rectangle into the image bounds', () => {
    const rect = computeCropRect(800, 600, { x: 700, y: 500, width: -200, height: -300 })
    expect(rect).toEqual({ x: 500, y: 200, width: 200, height: 300 })
    expect(computeCropRect(800, 600, { x: 700, y: 500, width: 500, height: 400 })).toEqual({
      x: 700,
      y: 500,
      width: 100,
      height: 100,
    })
  })

  it('refuses degenerate crops below the minimum size', () => {
    expect(computeCropRect(800, 600, { x: 10, y: 10, width: 4, height: 4 })).toBeNull()
    expect(CROP_MIN_SIZE).toBeGreaterThan(0)
  })

  it('pins the screenshot attach budget at 1 s and builds stable names', () => {
    expect(SCREENSHOT_ATTACH_BUDGET_MS).toBe(1000)
    expect(buildScreenshotFileName(Date.UTC(2026, 11, 7, 9, 5, 30))).toBe(
      'screenshot-20261207-090530.png'
    )
  })
})
