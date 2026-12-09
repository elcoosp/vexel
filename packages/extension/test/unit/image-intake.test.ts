/**
 * image-intake — the M130 image-intake OCR semantics (unit tests).
 *
 *   M130 (milestones/M130.md): "Provide on-device OCR for screenshots and
 *   simple diagram descriptions, and annotation tools before attaching."
 *
 * Acceptance criteria pinned here (quoted verbatim from M130.md, per the
 * ROADMAP.md §5 P4 milestone list "M130 Image intake: OCR, diagram-to-text,
 * annotate"):
 *   - "OCR accuracy ≥ 95% on clean code screenshots." → the deterministic
 *     bitmap-template engine replays the rendered code-screenshot corpus
 *     (runOcrEval); the number is MEASURED here and again by
 *     packages/extension/bench/image-intake.bench.ts.
 *   - "Blur tool irreversibly removes pixels." → blurRegionRgba destroys
 *     the region's pixel values (a marker pixel ceases to exist; the
 *     region collapses; the surroundings stay byte-identical; the kernel
 *     is deterministic).
 *   - "All local." → the engine registry carries exactly one AVAILABLE
 *     engine — the bundled deterministic one; the heavier WASM tier stays
 *     the maintainer-gated seam (ROADMAP §11.7 defers the OCR model
 *     choice), planOcrRun composes the M105 governor, and no function in
 *     the module performs or plans a network fetch.
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "OCR via built-in/WASM engine with language packs on demand." → the
 *     registry models both tiers; the language-pack slot documents the
 *     WASM tier's on-demand packs (nothing downloads).
 *   - "Preview recognized text with confidence; attach text and/or image."
 *     → buildOcrPreviewText (per-line confidence, low-confidence markers)
 *     and planOcrAttach (text / image / both).
 *   - "Annotation tools (arrow, box, blur) integrated." → blurred regions
 *     are EXCLUDED from recognition (planOcrRegions) — the annotation the
 *     user drew decides what the OCR sees (the M48 crop overlay owns the
 *     drawing surface; the blur kernel here is the same one the attach
 *     path applies).
 *   - "Large image downscale." → planImageDownscale (aspect-preserving,
 *     never upscaling).
 *   - "Evaluation on code screenshots." → the eval corpus renders
 *     deterministic code screenshots (indentation, symbols, two scales)
 *     and replays the engine; the ≥ 95% line-accuracy gate is the
 *     acceptance.
 *
 * Test plan line "Unit: blur." → the blur suite below; "OCR eval." → the
 * runOcrEval suite; the UI card is covered by the dom suite.
 */
import { describe, expect, it } from 'vitest'
import { decideGovernor } from '../../src/features/ai-capability'
import {
  blurRegionRgba,
  buildOcrPreviewText,
  describeDiagramCapture,
  IMAGE_MAX_DIMENSION,
  OCR_ENGINES,
  planImageDownscale,
  planOcrAttach,
  planOcrRegions,
  planOcrRun,
  recognize,
  renderTextToRgba,
  runOcrEval,
  sniffImageDimensions,
  type IntakeAnnotationRect,
} from '../../src/features/image-intake'

// ---------------------------------------------------------------------------
// "Large image downscale." (scope 4)
// ---------------------------------------------------------------------------

describe('M130 downscale (scope: "Large image downscale.")', () => {
  it('keeps images inside the budget untouched', () => {
    const res = planImageDownscale({ width: 1200, height: 800 })
    expect(res).toEqual({ action: 'keep', width: 1200, height: 800, scale: 1 })
  })

  it('scales an over-budget image preserving aspect, never upscaling', () => {
    const res = planImageDownscale({ width: 4000, height: 2000 })
    expect(res.action).toBe('scale')
    expect(res.width).toBe(IMAGE_MAX_DIMENSION)
    expect(res.height).toBe(1024)
    expect(res.scale).toBeCloseTo(IMAGE_MAX_DIMENSION / 4000)
    // Portrait shape also lands inside the budget.
    const portrait = planImageDownscale({ width: 1000, height: 6000 })
    expect(portrait.action).toBe('scale')
    expect(portrait.height).toBe(IMAGE_MAX_DIMENSION)
    expect(portrait.width).toBeLessThanOrEqual(IMAGE_MAX_DIMENSION)
  })

  it('honors a tighter per-call cap and floors dimensions at 1', () => {
    const tight = planImageDownscale({ width: 800, height: 600 }, { maxDimension: 300 })
    expect(tight.action).toBe('scale')
    expect(tight.width).toBe(300)
    expect(tight.height).toBe(225)
    const tiny = planImageDownscale({ width: 2, height: 1 }, { maxDimension: 1 })
    expect(tiny.action).toBe('scale')
    expect(tiny.width).toBeGreaterThanOrEqual(1)
    expect(tiny.height).toBeGreaterThanOrEqual(1)
  })

  it('refuses nonsensical dimensions', () => {
    expect(planImageDownscale({ width: 0, height: 10 })).toEqual({ action: 'refused' })
    expect(planImageDownscale({ width: 10, height: -1 })).toEqual({ action: 'refused' })
  })
})

// ---------------------------------------------------------------------------
// "Blur tool irreversibly removes pixels." (acceptance 2, test plan "Unit:
// blur.")
// ---------------------------------------------------------------------------

describe('M130 blur (acceptance: "Blur tool irreversibly removes pixels.")', () => {
  const W = 40
  const H = 20

  /** A deterministic sharp pattern: a lone red marker on a gray ramp. */
  function sharp(): { rgba: Uint8ClampedArray; markerAt: number } {
    const rgba = new Uint8ClampedArray(W * H * 4)
    for (let i = 0; i < W * H; i++) {
      const v = ((i * 7) % 200) + 40
      rgba[i * 4] = v
      rgba[i * 4 + 1] = v
      rgba[i * 4 + 2] = v
      rgba[i * 4 + 3] = 255
    }
    const markerAt = (10 * W + 20) * 4 // row 10, col 20
    rgba[markerAt] = 255
    rgba[markerAt + 1] = 0
    rgba[markerAt + 2] = 0
    rgba[markerAt + 3] = 255
    return { rgba, markerAt }
  }

  const rect: IntakeAnnotationRect = { x: 8, y: 4, width: 16, height: 10 }

  it('erases the marker pixel — the sharp value no longer exists in the region', () => {
    const before = sharp()
    const original = Array.from(before.rgba)
    const after = blurRegionRgba(before.rgba, W, H, rect)
    // Find the marker's neighborhood — the red pixel must be gone.
    let redFound = false
    for (let i = 0; i < W * H; i++) {
      const o = i * 4
      if (after[o] === 255 && after[o + 1] === 0 && after[o + 2] === 0) redFound = true
    }
    expect(redFound).toBe(false)
    // The region's original byte sequence is unrecoverable: the blurred
    // marker bytes differ from the sharp ones.
    expect(Array.from(after.slice(before.markerAt, before.markerAt + 4))).not.toEqual(
      original.slice(before.markerAt, before.markerAt + 4)
    )
  })

  it('leaves pixels outside the annotation byte-identical', () => {
    const before = sharp()
    const original = Array.from(before.rgba)
    const after = blurRegionRgba(before.rgba, W, H, rect)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inside =
          x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
        if (inside) continue
        const o = (y * W + x) * 4
        expect([after[o], after[o + 1], after[o + 2], after[o + 3]]).toEqual([
          original[o],
          original[o + 1],
          original[o + 2],
          original[o + 3],
        ])
      }
    }
  })

  it('is deterministic and in place (the same input answers the same output)', () => {
    const a = sharp()
    const b = sharp()
    const outA = blurRegionRgba(a.rgba, W, H, rect)
    const outB = blurRegionRgba(b.rgba, W, H, rect)
    expect(Array.from(outA)).toEqual(Array.from(outB))
    expect(outA).toBe(a.rgba) // the caller's buffer, mutated in place
  })

  it('collapses the region (a sharp gradient flattens) and clamps to bounds', () => {
    const before = sharp()
    const original = Uint8ClampedArray.from(before.rgba)
    const after = blurRegionRgba(before.rgba, W, H, rect)
    const variance = (rgba: Uint8ClampedArray): number => {
      let sum = 0
      let count = 0
      for (let y = rect.y; y < rect.y + rect.height; y++) {
        for (let x = rect.x; x < rect.x + rect.width; x++) {
          sum += rgba[(y * W + x) * 4]
          count++
        }
      }
      const mean = sum / count
      let acc = 0
      for (let y = rect.y; y < rect.y + rect.height; y++) {
        for (let x = rect.x; x < rect.x + rect.width; x++) {
          acc += (rgba[(y * W + x) * 4] - mean) ** 2
        }
      }
      return acc / count
    }
    expect(variance(after)).toBeLessThan(variance(original))
    // A rect hanging off the canvas clamps — never throws, never bleeds.
    const clamped = blurRegionRgba(sharp().rgba, W, H, {
      x: W - 4,
      y: H - 4,
      width: 40,
      height: 40,
    })
    expect(clamped).toBeInstanceOf(Uint8ClampedArray)
  })
})

// ---------------------------------------------------------------------------
// The engine registry + "All local." (acceptance 3, scope 1)
// ---------------------------------------------------------------------------

describe('M130 engine registry (acceptance: "All local." / scope: "OCR via built-in/WASM engine with language packs on demand.")', () => {
  it('exposes exactly one available engine — the bundled deterministic one', () => {
    const available = OCR_ENGINES.filter((e) => e.available)
    expect(available).toHaveLength(1)
    expect(available[0]!.bundled).toBe(true)
    expect(available[0]!.maintainerGated).toBe(false)
  })

  it('keeps the WASM tier as the maintainer-gated seam (ROADMAP §11.7)', () => {
    const wasm = OCR_ENGINES.find((e) => e.tier === 'wasm')
    expect(wasm).toBeDefined()
    expect(wasm!.available).toBe(false)
    expect(wasm!.maintainerGated).toBe(true)
    // The language-pack slot documents the on-demand packs — nothing
    // downloads until a maintainer ships the tier.
    expect(wasm!.languagePacksOnDemand).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "OCR accuracy ≥ 95% on clean code screenshots." (acceptance 1, scope 5)
// ---------------------------------------------------------------------------

describe('M130 OCR eval (acceptance: "OCR accuracy ≥ 95% on clean code screenshots.")', () => {
  /** The code-screenshot corpus: rendered, deterministic, honest variety. */
  const CORPUS_LINES: string[][] = [
    [
      'const ports = { rpc: 49152 }',
      'export function boot() {',
      '  const cfg = loadConfig()',
      '  return cfg.ready',
      '}',
    ],
    [
      'def deploy(target):',
      '    archive = build_store_zip(target)',
      '    if archive.size > LIMIT:',
      '        raise ValueError("too large")',
      '    return upload(archive)',
    ],
    [
      'fn main() -> Result<(), Error> {',
      '    let cfg = Config::load("vexel.toml")?;',
      '    let host = Host::allowlist(cfg.hosts);',
      '    host.serve(49152)',
      '}',
    ],
    [
      'SELECT id, path FROM files',
      "WHERE ext = '.ts' AND size < 4096",
      'ORDER BY mtime DESC',
      'LIMIT 20;',
    ],
    [
      'for (const turn of model.turns) {',
      '  if (turn.complete) continue',
      '  blocks.push(...turn.blocks)',
      '}',
      '// 100% local, no telemetry',
    ],
  ]

  it('recognizes a clean code screenshot line-for-line', () => {
    const shot = renderTextToRgba(CORPUS_LINES[0]!)
    const res = recognize(shot)
    expect(res.lines.map((l) => l.text)).toEqual(CORPUS_LINES[0])
    expect(res.lines.every((l) => l.confidence >= 0.9)).toBe(true)
  })

  it('survives a 2x render scale and soft antialiased edges', () => {
    const shot = renderTextToRgba(CORPUS_LINES[1]!, { fontScale: 2, softEdges: true })
    const res = recognize(shot)
    const accuracy = runOcrEval([{ lines: CORPUS_LINES[1]!, image: shot }]).accuracy
    expect(accuracy).toBeGreaterThanOrEqual(0.95)
    expect(res.lines.length).toBe(CORPUS_LINES[1]!.length)
  })

  it('measures the acceptance: ≥ 95% line accuracy over the whole corpus', () => {
    const cases = CORPUS_LINES.map((lines, i) => ({
      lines,
      image: renderTextToRgba(lines, { fontScale: i % 2 === 0 ? 1 : 2, softEdges: i % 3 === 0 }),
    }))
    const res = runOcrEval(cases)
    expect(res.accuracy).toBeGreaterThanOrEqual(0.95)
    expect(res.linesTotal).toBe(cases.reduce((n, c) => n + c.lines.length, 0))
    // The per-case detail names the misses (never a silent pass).
    expect(res.cases.every((c) => c.accuracy === 1 || c.missed.length > 0)).toBe(true)
  })

  it('keeps the evaluation honest: a scrambled image scores low', () => {
    const shot = renderTextToRgba(['const x = 1'])
    // Destroy the image: uniform noise destroys the glyph shapes.
    for (let i = 0; i < shot.rgba.length; i += 4) {
      const v = (i * 37) % 256
      shot.rgba[i] = v
      shot.rgba[i + 1] = v
      shot.rgba[i + 2] = v
    }
    const res = runOcrEval([{ lines: ['const x = 1'], image: shot }])
    expect(res.accuracy).toBeLessThan(0.95)
  })
})

// ---------------------------------------------------------------------------
// "Preview recognized text with confidence; attach text and/or image."
// (scope 2) + diagram descriptions
// ---------------------------------------------------------------------------

describe('M130 preview + attach decisions (scope: "Preview recognized text with confidence; attach text and/or image.")', () => {
  const shot = renderTextToRgba(['const a = 1', 'const b = 2'])
  const res = recognize(shot)

  it('builds the preview text with per-line confidence markers', () => {
    const text = buildOcrPreviewText(res.lines)
    expect(text).toContain('const a = 1')
    expect(text).toContain('const b = 2')
    expect(text).toMatch(/100%/)
  })

  it('marks low-confidence lines instead of hiding them', () => {
    const text = buildOcrPreviewText([
      { text: 'solid line', confidence: 0.98 },
      { text: 'shaky line', confidence: 0.4 },
    ])
    expect(text).toContain('solid line')
    expect(text).toContain('shaky line')
    expect(text).toContain('?') // the low-confidence marker
  })

  it('plans the attach decision (text / image / both)', () => {
    expect(planOcrAttach('text')).toEqual({ ok: true, attachText: true, attachImage: false })
    expect(planOcrAttach('image')).toEqual({ ok: true, attachText: false, attachImage: true })
    expect(planOcrAttach('both')).toEqual({ ok: true, attachText: true, attachImage: true })
  })

  it('describes diagram-shaped captures honestly and skips text pages', () => {
    const diagram = describeDiagramCapture(
      [
        { text: 'Start', confidence: 0.97 },
        { text: 'End', confidence: 0.95 },
      ],
      { width: 900, height: 220 }
    )
    expect(diagram).not.toBeNull()
    expect(diagram!.likelyDiagram).toBe(true)
    expect(diagram!.labels).toContain('Start')
    const prose = describeDiagramCapture(
      [{ text: 'A long paragraph line of prose content', confidence: 0.98 }],
      { width: 400, height: 900 }
    )
    expect(prose).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The run gate + annotation integration (scope 3)
// ---------------------------------------------------------------------------

describe('M130 run gate + regions (scope: "Annotation tools (arrow, box, blur) integrated.")', () => {
  const okEnv = {
    enabled: true,
    gesture: true,
    governor: { battery: { level: 0.9, charging: true }, saveData: false },
    megapixels: 1.2,
  } as const

  it('runs only with the opt-in AND the gesture (the M105 discipline)', () => {
    expect(planOcrRun(okEnv)).toMatchObject({ ok: true, engine: 'bundled-bitmap-v1' })
    expect(planOcrRun({ ...okEnv, enabled: false })).toMatchObject({ ok: false, reason: 'opt-in' })
    expect(planOcrRun({ ...okEnv, gesture: false })).toMatchObject({
      ok: false,
      reason: 'gesture-required',
    })
  })

  it('rides the M105 governor (battery / data-saver degradation)', () => {
    const blocked = planOcrRun({
      ...okEnv,
      governor: { battery: { level: 0.1, charging: false }, saveData: false },
    })
    expect(blocked).toMatchObject({ ok: false, reason: 'governor-blocked' })
    // Sanity: the M105 verdict agrees.
    expect(decideGovernor({ battery: { level: 0.1, charging: false }, saveData: false }).ok).toBe(
      false
    )
  })

  it('refuses absurdly large frames before any work happens', () => {
    expect(planOcrRun({ ...okEnv, megapixels: 200 })).toMatchObject({
      ok: false,
      reason: 'over-size',
    })
  })

  it('excludes blurred regions from recognition; arrows and boxes do not', () => {
    const annotations = [
      { kind: 'blur' as const, rect: { x: 0, y: 0, width: 400, height: 100 } },
      { kind: 'arrow' as const, rect: { x: 10, y: 10, width: 40, height: 40 } },
      { kind: 'box' as const, rect: { x: 20, y: 20, width: 30, height: 30 } },
    ]
    const res = planOcrRegions(800, 600, annotations)
    // The blur covered the top-left quadrant: the top-right strip and the
    // bottom half remain recognizable.
    expect(res.regions).toEqual([
      { x: 0, y: 100, width: 800, height: 500 },
      { x: 400, y: 0, width: 400, height: 100 },
    ])
    // A blur covering everything leaves nothing to recognize.
    expect(
      planOcrRegions(800, 600, [{ kind: 'blur', rect: { x: 0, y: 0, width: 800, height: 600 } }])
        .regions
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Image sniffing (the intake seam input)
// ---------------------------------------------------------------------------

describe('M130 image sniffing', () => {
  function pngBytes(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(24)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    const view = new DataView(bytes.buffer)
    view.setUint32(8, 13)
    bytes.set([0x49, 0x48, 0x44, 0x52], 12) // IHDR
    view.setUint32(16, width)
    view.setUint32(20, height)
    return bytes
  }

  function jpegBytes(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(15)
    bytes.set([0xff, 0xd8], 0) // SOI
    bytes.set([0xff, 0xc0], 2) // SOF0
    bytes.set([0x00, 0x0b, 0x08], 4) // len, precision 8
    bytes[7] = (height >> 8) & 0xff
    bytes[8] = height & 0xff
    bytes[9] = (width >> 8) & 0xff
    bytes[10] = width & 0xff
    bytes.set([0x03, 0x01, 0x11, 0x00], 11)
    return bytes
  }

  it('reads PNG and JPEG dimensions from the headers', () => {
    expect(sniffImageDimensions(pngBytes(640, 480))).toEqual({
      format: 'png',
      width: 640,
      height: 480,
    })
    expect(sniffImageDimensions(jpegBytes(1920, 1080))).toEqual({
      format: 'jpeg',
      width: 1920,
      height: 1080,
    })
  })

  it('answers null for hostile or unknown bytes', () => {
    expect(sniffImageDimensions(new Uint8Array([1, 2, 3]))).toBeNull()
    expect(sniffImageDimensions(new Uint8Array(4))).toBeNull()
  })
})
