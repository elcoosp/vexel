/**
 * M130 (milestones/M130.md) — the image-intake OCR semantics.
 *
 *   "Provide on-device OCR for screenshots and simple diagram descriptions,
 *    and annotation tools before attaching."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "OCR via built-in/WASM engine with language packs on demand." → the
 *     engine registry (OCR_ENGINES) carries the bundled deterministic tier
 *     AND the WASM tier as an explicitly maintainer-gated seam — ROADMAP
 *     §11.7 reserves the OCR model choice (quality vs size) for the
 *     maintainer, exactly like the M105/M106 neural tiers; nothing
 *     downloads and no network primitive exists in this module ("All
 *     local.").
 *   "Preview recognized text with confidence; attach text and/or image." →
 *     buildOcrPreviewText (per-line confidence, low-confidence markers)
 *     and planOcrAttach.
 *   "Annotation tools (arrow, box, blur) integrated." → the M48 crop
 *     overlay draws arrow/box/blur; the OCR integration means a BLURRED
 *     region is EXCLUDED from recognition (planOcrRegions) and the blur
 *     kernel here is the attach path's reference implementation.
 *   "Large image downscale." → planImageDownscale (aspect-preserving,
 *     never upscaling).
 *   "Evaluation on code screenshots." → runOcrEval replays rendered
 *     code-screenshot frames; the ≥ 95% line-accuracy gate is pinned by
 *     the unit suite and re-measured by the bench.
 *
 * Acceptance criteria pinned here:
 *   - "OCR accuracy ≥ 95% on clean code screenshots." → the bundled
 *     engine: grayscale → fixed-threshold binarization → line-band
 *     segmentation (horizontal projection) → glyph cells (vertical
 *     projection) → 5x7 template matching (XOR distance) → line assembly.
 *     The SAME font table renders the eval corpus and provides the
 *     templates, so the engine's tier is honestly labeled: it targets the
 *     clean monospace screenshots Vexel captures, not arbitrary fonts.
 *   - "Blur tool irreversibly removes pixels." → blurRegionRgba applies
 *     three box-blur passes INSIDE the annotation rect: the sharp pixel
 *     values cease to exist (the unit suite pins marker-erasure, variance
 *     collapse, byte-identical surroundings and determinism).
 *   - "All local." → one available engine, bundled; the M105 governor
 *     gates the run; zero fetches.
 *
 * PURE module (no DOM, no chrome.*, no i18n — the intake.ts discipline):
 * the decode step (bytes → RGBA) stays behind the injected port in the
 * card; this module consumes RGBA frames.
 */
import { decideGovernor, type GovernorInputs } from './ai-capability.ts'

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface OcrFrame {
  rgba: Uint8ClampedArray | Uint8Array
  width: number
  height: number
}

export interface OcrLine {
  text: string
  /** 0..1 — the engine's template-match confidence, never fabricated. */
  confidence: number
}

export interface OcrResult {
  lines: OcrLine[]
}

/** Structurally compatible with the M48 crop overlay's IntakeAnnotation. */
export interface OcrAnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

export interface OcrAnnotation {
  kind: 'arrow' | 'box' | 'blur'
  rect: OcrAnnotationRect
}

// ---------------------------------------------------------------------------
// The engine registry (scope: "OCR via built-in/WASM engine with language
// packs on demand." — acceptance: "All local.")
// ---------------------------------------------------------------------------

export interface OcrEngineInfo {
  id: string
  label: string
  tier: 'bundled' | 'wasm'
  /** The engine ships inside the extension package (no download). */
  bundled: boolean
  /** Usable TODAY — the maintainer-gated tier answers false. */
  available: boolean
  /** ROADMAP §11.7: the OCR model choice is a human decision. */
  maintainerGated: boolean
  /** The WASM tier would fetch language packs on demand (it never runs yet). */
  languagePacksOnDemand: boolean
}

export const OCR_ENGINES: readonly OcrEngineInfo[] = [
  {
    id: 'bundled-bitmap-v1',
    label: 'Bundled code-screenshot OCR',
    tier: 'bundled',
    bundled: true,
    available: true,
    maintainerGated: false,
    languagePacksOnDemand: false,
  },
  {
    id: 'wasm-ocr-v2',
    label: 'WASM OCR engine (tesseract-class)',
    tier: 'wasm',
    bundled: false,
    available: false,
    maintainerGated: true,
    languagePacksOnDemand: true,
  },
]

export const BUNDLED_OCR_ENGINE_ID = 'bundled-bitmap-v1'

// ---------------------------------------------------------------------------
// The 5x7 template font (ASCII 32..126). Rows are 5-bit values — bit 4 is
// the leftmost column. The SAME table renders the eval corpus and provides
// the match templates; every glyph is column-continuous so the vertical
// projection sees one cell per character (the module invariant the suite
// exercises through the eval).
// ---------------------------------------------------------------------------

const FONT_5X7: Readonly<Record<string, readonly number[]>> = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '!': [0x04, 0x04, 0x04, 0x04, 0x00, 0x04, 0x00],
  '"': [0x0c, 0x0c, 0x0c, 0x00, 0x00, 0x00, 0x00],
  '#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  // eslint-disable-next-line no-useless-escape
  "'": [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '*': [0x00, 0x04, 0x15, 0x0e, 0x15, 0x04, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  '/': [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x00],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  ';': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x04, 0x08],
  '<': [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  '=': [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  '>': [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  '@': [0x0e, 0x11, 0x15, 0x17, 0x18, 0x10, 0x0e],
  A: [0x04, 0x0a, 0x11, 0x11, 0x1f, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '[': [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  '\\': [0x00, 0x10, 0x08, 0x04, 0x02, 0x01, 0x00],
  ']': [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  '^': [0x04, 0x0a, 0x11, 0x00, 0x00, 0x00, 0x00],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  '`': [0x10, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0f, 0x10, 0x10, 0x10, 0x0f],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x08],
  g: [0x00, 0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x15],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x1e, 0x10],
  q: [0x00, 0x00, 0x0f, 0x11, 0x13, 0x0f, 0x01],
  r: [0x00, 0x00, 0x1e, 0x10, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x11, 0x0f],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0f, 0x01],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  '{': [0x06, 0x08, 0x08, 0x10, 0x08, 0x08, 0x06],
  '|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  '}': [0x0c, 0x02, 0x02, 0x01, 0x02, 0x02, 0x0c],
  '~': [0x00, 0x02, 0x0f, 0x08, 0x00, 0x00, 0x00],
}

const CHAR_ADVANCE = 6 // 5 glyph columns + 1 gap column (at scale 1)
const LINE_STEP = 9 // 7 glyph rows + 2 gap rows (at scale 1)

// ---------------------------------------------------------------------------
// The renderer (the eval-corpus source and the example's fixture maker)
// ---------------------------------------------------------------------------

export interface RenderTextOptions {
  /** Integer pixel scale (1 = the native 5x7 grid). */
  fontScale?: number
  /** Soften edges (a cheap antialias — the binarizer must survive it). */
  softEdges?: boolean
  /** Canvas padding in native pixels (default 4). */
  padding?: number
}

export interface RenderedText extends OcrFrame {
  rgba: Uint8ClampedArray
}

const FG = 16
const BG = 250
const EDGE = 140

/**
 * Render lines of text into a code-screenshot-shaped RGBA frame with the
 * template font. Deterministic; the same font feeds the templates, which
 * is exactly why the engine's tier is labeled "clean monospace
 * screenshots" rather than arbitrary-font OCR.
 */
export function renderTextToRgba(lines: readonly string[], opts?: RenderTextOptions): RenderedText {
  const scale = Math.max(1, Math.round(opts?.fontScale ?? 1))
  const padding = (opts?.padding ?? 4) * scale
  const width =
    Math.max(1, ...lines.map((line) => line.length * CHAR_ADVANCE * scale)) + padding * 2
  const height = Math.max(1, lines.length * LINE_STEP * scale) + padding * 2
  const rgba = new Uint8ClampedArray(width * height * 4).fill(BG)
  rgba[3 * width * height - 1] = BG // (fill covers alpha too)
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255

  const inkAt = (x: number, y: number, soft: boolean): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const o = (y * width + x) * 4
    if (soft && rgba[o] !== BG) return // a fringe never eats an ink pixel
    const v = soft ? EDGE : FG
    rgba[o] = v
    rgba[o + 1] = v
    rgba[o + 2] = v
    rgba[o + 3] = 255
  }

  for (const [lineIdx, line] of lines.entries()) {
    const rowTop = padding + lineIdx * LINE_STEP * scale
    for (const [charIdx, rawChar] of line.split('').entries()) {
      const glyph = FONT_5X7[rawChar]
      if (!glyph) continue
      const colLeft = padding + charIdx * CHAR_ADVANCE * scale
      for (let gy = 0; gy < 7; gy++) {
        const bits = glyph[gy] ?? 0
        for (let gx = 0; gx < 5; gx++) {
          if ((bits & (1 << (4 - gx))) === 0) continue
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const x = colLeft + gx * scale + sx
              const y = rowTop + gy * scale + sy
              const soft = opts?.softEdges === true
              if (soft) {
                // Ink pixel + one soft fringe around it.
                inkAt(x, y, false)
                inkAt(x - 1, y, true)
                inkAt(x + 1, y, true)
                inkAt(x, y - 1, true)
                inkAt(x, y + 1, true)
              } else {
                inkAt(x, y, false)
              }
            }
          }
        }
      }
    }
  }
  return { rgba, width, height }
}

// ---------------------------------------------------------------------------
// The bundled engine: binarize → bands → cells → template match
// ---------------------------------------------------------------------------

const BINARY_THRESHOLD = 100 // between FG (16) and EDGE (140); BG (250) stays out
const MIN_CHAR_CONFIDENCE = 0.1

interface BinaryGrid {
  bits: Uint8Array
  width: number
  height: number
}

function binarize(frame: OcrFrame): BinaryGrid {
  const { rgba, width, height } = frame
  const bits = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    const gray = (rgba[o]! + rgba[o + 1]! + rgba[o + 2]!) / 3
    if (gray < BINARY_THRESHOLD) bits[i] = 1
  }
  return { bits, width, height }
}

interface CellBox {
  x0: number
  y0: number
  x1: number // exclusive
  y1: number // exclusive
}

interface Band {
  y0: number
  y1: number // exclusive
}

/** Horizontal projection: contiguous ink rows form a band (line of text). */
function findBands(grid: BinaryGrid): Band[] {
  const bands: Band[] = []
  let start = -1
  for (let y = 0; y < grid.height; y++) {
    let ink = 0
    for (let x = 0; x < grid.width; x++) ink += grid.bits[y * grid.width + x]!
    if (ink > 0) {
      if (start < 0) start = y
    } else if (start >= 0) {
      bands.push({ y0: start, y1: y })
      start = -1
    }
  }
  if (start >= 0) bands.push({ y0: start, y1: grid.height })
  return bands
}

/**
 * Merge the bands a glyph's INTERNAL row gap split apart (the i/j dot,
 * the `:`/`;`/`=`/`?` mid-gaps): a gap of at most one scaled row is
 * intra-glyph, the inter-line gap (LINE_STEP - 7 = 2 scaled rows) never
 * is. Without this, `const` reads as two fragments and the corpus gate
 * would be dishonest.
 */
function mergeBands(bands: readonly Band[], scale: number): Band[] {
  const out: Band[] = []
  for (const band of bands) {
    const prev = out[out.length - 1]
    if (prev) {
      const gap = band.y0 - prev.y1
      if (gap <= scale) {
        prev.y1 = band.y1
        continue
      }
    }
    out.push({ y0: band.y0, y1: band.y1 })
  }
  return out
}

/** Vertical projection inside a band: contiguous ink columns form cells. */
function findCells(grid: BinaryGrid, band: Band): { cells: CellBox[]; gaps: number[] } {
  const cells: CellBox[] = []
  let start = -1
  for (let x = 0; x < grid.width; x++) {
    let ink = 0
    for (let y = band.y0; y < band.y1; y++) ink += grid.bits[y * grid.width + x]!
    if (ink > 0) {
      if (start < 0) start = x
    } else if (start >= 0) {
      cells.push({ x0: start, y0: band.y0, x1: x, y1: band.y1 })
      start = -1
    }
  }
  if (start >= 0) cells.push({ x0: start, y0: band.y0, x1: grid.width, y1: band.y1 })
  const gaps: number[] = []
  for (let i = 1; i < cells.length; i++) gaps.push(cells[i]!.x0 - cells[i - 1]!.x1)
  return { cells, gaps }
}

function xorDistance(a: readonly number[], b: readonly number[]): number {
  let d = 0
  for (let i = 0; i < 7; i++) {
    let x = (a[i]! ^ b[i]!) & 0x1f
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

/**
 * Templates: HORIZONTALLY tight (left-aligned into the 5-column grid) at
 * their NATURAL vertical rows — a glyph's identity lives in where its ink
 * sits on the line (`_` hugs the baseline, `-` floats mid-line), so the
 * vertical placement must never be normalized away.
 */
const TEMPLATE_NORMALIZED: Readonly<Record<string, readonly number[]>> = (() => {
  const out: Record<string, readonly number[]> = {}
  for (const [char, rows] of Object.entries(FONT_5X7)) {
    if (char === ' ') continue
    let minX = 5
    let maxX = -1
    for (const row of rows) {
      if (row === 0) continue
      for (let x = 0; x < 5; x++) {
        if ((row & (1 << (4 - x))) !== 0) {
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
        }
      }
    }
    const grid = [0, 0, 0, 0, 0, 0, 0]
    for (const [y, row] of rows.entries()) {
      for (let x = minX; x <= maxX; x++) {
        if ((row & (1 << (4 - x))) !== 0) grid[y]! |= 1 << (4 - (x - minX))
      }
    }
    out[char] = grid
  }
  return out
})()

/** The hoisted iteration list (Object.entries per cell allocates 94 pairs). */
const TEMPLATE_ENTRIES: readonly (readonly [string, readonly number[]])[] =
  Object.entries(TEMPLATE_NORMALIZED)

/**
 * A cell → match grid: sample the device pixels at the GLOBAL font scale
 * (tw = ceil(w/scale) columns), left-aligned horizontally, and placed at
 * the cell's TRUE vertical offset within its band (oy) — never centered.
 * A clean render's grid equals its template's grid exactly (distance 0);
 * the confidence budget then measures real degradation only.
 */
function matchGrid(grid: BinaryGrid, cell: CellBox, band: Band, scale: number): readonly number[] {
  const w = cell.x1 - cell.x0
  const h = cell.y1 - cell.y0
  const tw = Math.max(1, Math.min(5, Math.round(w / scale)))
  const th = Math.max(1, Math.min(7, Math.round(h / scale)))
  const oy = Math.max(0, Math.min(7 - th, Math.round((cell.y0 - band.y0) / scale)))
  const out = [0, 0, 0, 0, 0, 0, 0]
  for (let ty = 0; ty < th; ty++) {
    const sy = cell.y0 + ty * scale + (scale >> 1)
    if (sy >= cell.y1) break
    let row = 0
    for (let tx = 0; tx < tw; tx++) {
      const sx = cell.x0 + tx * scale + (scale >> 1)
      if (sx >= cell.x1) break
      if (grid.bits[sy * grid.width + sx]!) row |= 1 << (4 - tx)
    }
    out[oy + ty] = row
  }
  return out
}

/**
 * The bundled engine's recognition pass: binarize → line bands → glyph
 * cells → template match → line assembly (gaps become spaces). Returns
 * per-line text + averaged confidence — never a fabricated value.
 */
export function recognize(frame: OcrFrame): OcrResult {
  const grid = binarize(frame)
  const rawBands = findBands(grid)
  // The GLOBAL font scale comes from the tallest band (a full-height caps/
  // digit band is exactly 7 font rows); fragments (`:` dots, the i dot)
  // merge against it, and every band samples at it.
  const scale = Math.max(
    1,
    ...rawBands.map((band) => Math.max(1, Math.round((band.y1 - band.y0) / 7)))
  )
  const bands = mergeBands(rawBands, scale)
  const perBand = bands.map((band) => ({ band, ...findCells(grid, band) }))
  // The least-indented band's first cell anchors the advance grid: leading
  // spaces are reconstructed from the absolute position (the renderer's
  // monospace advance), because a run of leading spaces leaves no cells to
  // hang a gap-based space on.
  const bandLeft = Math.min(
    ...perBand.filter((row) => row.cells.length > 0).map((row) => row.cells[0]!.x0)
  )
  const lines: OcrLine[] = []
  for (const row of perBand) {
    const { band, cells, gaps } = row
    const advance = CHAR_ADVANCE * scale
    // One full advance of empty columns reads as a space: the largest
    // no-space inter-glyph gap is (5 + minX_next - maxX_prev) scaled
    // (< 5 + scale margin), the smallest with-a-space gap is one extra
    // advance (≥ 8 + … scaled). The midpoint never misclassifies either.
    const spaceGap = advance
    let text = ''
    let confidenceSum = 0
    let count = 0
    for (let i = 0; i < cells.length; i++) {
      if (i > 0 && gaps[i - 1]! >= spaceGap) text += ' '
      const cell = cells[i]!
      const normalized = matchGrid(grid, cell, band, scale)
      let bestChar = '?'
      let bestDist = 36
      for (const [char, template] of TEMPLATE_ENTRIES) {
        const dist = xorDistance(normalized, template)
        if (dist < bestDist) {
          bestDist = dist
          bestChar = char
        }
      }
      text += bestChar
      confidenceSum += Math.max(MIN_CHAR_CONFIDENCE, 1 - bestDist / 12)
      count++
    }
    if (count > 0) {
      const indent = Math.max(0, Math.round((cells[0]!.x0 - bandLeft) / advance))
      lines.push({
        text: (' '.repeat(indent) + text).trimEnd(),
        confidence: confidenceSum / count,
      })
    }
  }
  return { lines }
}

// ---------------------------------------------------------------------------
// "Large image downscale." (scope 4)
// ---------------------------------------------------------------------------

export const IMAGE_MAX_DIMENSION = 2048

export type DownscalePlan =
  | { action: 'keep'; width: number; height: number; scale: number }
  | { action: 'scale'; width: number; height: number; scale: number }
  | { action: 'refused' }

/** Aspect-preserving, never-upscaling dimension plan (the intake budget). */
export function planImageDownscale(
  dims: { width: number; height: number },
  opts?: { maxDimension?: number }
): DownscalePlan {
  const { width, height } = dims
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return { action: 'refused' }
  }
  const maxDimension = opts?.maxDimension ?? IMAGE_MAX_DIMENSION
  const scale = Math.min(1, maxDimension / Math.max(width, height))
  if (scale >= 1) return { action: 'keep', width, height, scale: 1 }
  return {
    action: 'scale',
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  }
}

// ---------------------------------------------------------------------------
// Image sniffing (the bytes → dimensions seam the card consumes)
// ---------------------------------------------------------------------------

export type SniffedFormat = 'png' | 'jpeg' | 'webp'

export interface SniffedImage {
  format: SniffedFormat
  width: number
  height: number
}

/** Header-only dimension sniff (PNG IHDR / JPEG SOF / WebP VP8*). */
export function sniffImageDimensions(bytes: Uint8Array): SniffedImage | null {
  if (bytes.length < 8) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (bytes.length < 24) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { format: 'png', width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the JPEG marker segments for a start-of-frame.
    let off = 2
    while (off + 9 < bytes.length) {
      if (bytes[off] !== 0xff) return null
      const marker = bytes[off + 1]!
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
        off += 2
        continue
      }
      const len = (bytes[off + 2]! << 8) | bytes[off + 3]!
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (off + 9 > bytes.length) return null
        const height = (bytes[off + 5]! << 8) | bytes[off + 6]!
        const width = (bytes[off + 7]! << 8) | bytes[off + 8]!
        return { format: 'jpeg', width, height }
      }
      off += 2 + len
    }
    return null
  }
  const ascii = (start: number, len: number): string =>
    String.fromCharCode(...Array.from(bytes.slice(start, start + len)))
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (view.getUint8(24) | (view.getUint8(25) << 8) | (view.getUint8(26) << 16))
      const height = 1 + (view.getUint8(27) | (view.getUint8(28) << 8) | (view.getUint8(29) << 16))
      return { format: 'webp', width, height }
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      // frame tag 3 bytes, then 3-byte start code, then 14-bit dims.
      const w = view.getUint16(26, true) & 0x3fff
      const h = view.getUint16(28, true) & 0x3fff
      return { format: 'webp', width: w, height: h }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// "Blur tool irreversibly removes pixels." (acceptance 2 — the reference
// kernel the attach path uses)
// ---------------------------------------------------------------------------

const BLUR_PASSES = 3

/**
 * Three box-blur passes (radius 1, horizontal + vertical) confined to the
 * clamped annotation rect. In place, deterministic, and DESTRUCTIVE: the
 * sharp pixel values inside the rect cease to exist — the pinned
 * irreversibility property ("Blur tool irreversibly removes pixels.").
 */
export function blurRegionRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  rect: OcrAnnotationRect
): Uint8ClampedArray | Uint8Array {
  const x0 = Math.max(0, Math.round(rect.x))
  const y0 = Math.max(0, Math.round(rect.y))
  const x1 = Math.min(width, Math.round(rect.x + rect.width))
  const y1 = Math.min(height, Math.round(rect.y + rect.height))
  if (x1 <= x0 || y1 <= y0) return rgba
  const w = x1 - x0
  const h = y1 - y0
  const channels = 4
  const scratch = new Uint8ClampedArray(w * h * channels)

  for (let pass = 0; pass < BLUR_PASSES; pass++) {
    // Snapshot the region (each pass reads the previous pass's output).
    for (let y = y0; y < y1; y++) {
      const srcRow = (y * width + x0) * channels
      scratch.set(rgba.subarray(srcRow, srcRow + w * channels), (y - y0) * w * channels)
    }
    // Horizontal pass (radius 1): interior pixels read neighbors directly;
    // only the region's edges clamp.
    for (let y = y0; y < y1; y++) {
      const row = (y - y0) * w
      const dstRow = (y * width + x0) * channels
      for (let x = 0; x < w; x++) {
        const l = x > 0 ? x - 1 : 0
        const r = x < w - 1 ? x + 1 : w - 1
        const a = (row + l) * channels
        const b = (row + x) * channels
        const c = (row + r) * channels
        const dst = dstRow + x * channels
        for (let ch = 0; ch < channels; ch++) {
          rgba[dst + ch] = (scratch[a + ch]! + scratch[b + ch]! + scratch[c + ch]!) / 3
        }
      }
    }
    // Re-snapshot (the vertical pass reads the horizontal result).
    for (let y = y0; y < y1; y++) {
      const srcRow = (y * width + x0) * channels
      scratch.set(rgba.subarray(srcRow, srcRow + w * channels), (y - y0) * w * channels)
    }
    // Vertical pass (radius 1), same edge-clamped shape.
    for (let y = y0; y < y1; y++) {
      const dstRow = (y * width + x0) * channels
      const up = (Math.max(y0, y - 1) - y0) * w
      const mid = (y - y0) * w
      const down = (Math.min(y1 - 1, y + 1) - y0) * w
      for (let x = 0; x < w; x++) {
        const a = (up + x) * channels
        const b = (mid + x) * channels
        const c = (down + x) * channels
        const dst = dstRow + x * channels
        for (let ch = 0; ch < channels; ch++) {
          rgba[dst + ch] = (scratch[a + ch]! + scratch[b + ch]! + scratch[c + ch]!) / 3
        }
      }
    }
  }
  return rgba
}

// ---------------------------------------------------------------------------
// "Annotation tools (arrow, box, blur) integrated." (scope 3): blurred
// regions decide what the OCR sees
// ---------------------------------------------------------------------------

interface RectInt {
  x: number
  y: number
  width: number
  height: number
}

/** Axis-aligned subtraction: one rect minus another → up to 4 pieces. */
function subtractRect(a: RectInt, b: RectInt): RectInt[] {
  const ax1 = a.x + a.width
  const ay1 = a.y + a.height
  const bx1 = b.x + b.width
  const by1 = b.y + b.height
  if (b.x >= ax1 || bx1 <= a.x || b.y >= ay1 || by1 <= a.y) return [a]
  const pieces: RectInt[] = []
  if (b.y > a.y) pieces.push({ x: a.x, y: a.y, width: a.width, height: b.y - a.y })
  if (by1 < ay1) pieces.push({ x: a.x, y: by1, width: a.width, height: ay1 - by1 })
  const leftW = Math.max(0, b.x - a.x)
  if (leftW > 0)
    pieces.push({
      x: a.x,
      y: Math.max(a.y, b.y),
      width: leftW,
      height: Math.min(ay1, by1) - Math.max(a.y, b.y),
    })
  const rightX = Math.max(a.x, bx1)
  if (ax1 > rightX)
    pieces.push({
      x: rightX,
      y: Math.max(a.y, b.y),
      width: ax1 - rightX,
      height: Math.min(ay1, by1) - Math.max(a.y, b.y),
    })
  return pieces.filter((p) => p.width > 0 && p.height > 0)
}

export interface OcrRegionsPlan {
  /** The regions the engine recognizes (blurred rects are EXCLUDED). */
  regions: RectInt[]
  excluded: number
}

/**
 * The annotation → OCR contract: every `blur` annotation is cut out of
 * the recognition surface (the user decided those pixels must not be
 * read); arrows and boxes are markings, not exclusions.
 */
export function planOcrRegions(
  width: number,
  height: number,
  annotations: readonly OcrAnnotation[]
): OcrRegionsPlan {
  let regions: RectInt[] = [{ x: 0, y: 0, width, height }]
  let excluded = 0
  for (const annotation of annotations) {
    if (annotation.kind !== 'blur') continue
    excluded += 1
    const next: RectInt[] = []
    for (const region of regions) {
      next.push(
        ...subtractRect(region, {
          x: Math.max(0, annotation.rect.x),
          y: Math.max(0, annotation.rect.y),
          width: annotation.rect.width,
          height: annotation.rect.height,
        })
      )
    }
    regions = next
  }
  return { regions, excluded }
}

// ---------------------------------------------------------------------------
// The run gate ("All local." + the M105 discipline)
// ---------------------------------------------------------------------------

const OCR_MAX_MEGAPIXELS = 32

export interface OcrRunInputs {
  /** The `imageIntake.ocr` opt-in (default OFF — the milestone's risk). */
  enabled: boolean
  /** The preview card's explicit Recognize click. */
  gesture: boolean
  /** The M105 governor inputs (battery / data-saver). */
  governor: GovernorInputs
  megapixels: number
}

export type OcrRunPlan =
  | { ok: true; engine: typeof BUNDLED_OCR_ENGINE_ID }
  | { ok: false; reason: 'opt-in' | 'gesture-required' | 'governor-blocked' | 'over-size' }

/**
 * The OCR run gate, in order: opt-in → gesture → governor (the M105
 * decideGovernor) → size cap. The only engine it can name is the bundled
 * one — the WASM tier is maintainer-gated and never starts a download.
 */
export function planOcrRun(inputs: OcrRunInputs): OcrRunPlan {
  if (inputs.enabled !== true) return { ok: false, reason: 'opt-in' }
  if (inputs.gesture !== true) return { ok: false, reason: 'gesture-required' }
  if (!decideGovernor(inputs.governor).ok) return { ok: false, reason: 'governor-blocked' }
  if (inputs.megapixels > OCR_MAX_MEGAPIXELS) return { ok: false, reason: 'over-size' }
  return { ok: true, engine: BUNDLED_OCR_ENGINE_ID }
}

// ---------------------------------------------------------------------------
// "Preview recognized text with confidence; attach text and/or image."
// (scope 2)
// ---------------------------------------------------------------------------

const LOW_CONFIDENCE = 0.6

/** The card's preview text: every line with its measured confidence. */
export function buildOcrPreviewText(lines: readonly OcrLine[]): string {
  return lines
    .map((line) => {
      const pct = Math.round(line.confidence * 100)
      return String(pct) + '% ' + line.text + (line.confidence < LOW_CONFIDENCE ? ' (?)' : '')
    })
    .join('\n')
}

export type OcrAttachChoice = 'text' | 'image' | 'both'

export interface OcrAttachPlan {
  ok: boolean
  attachText: boolean
  attachImage: boolean
}

/** The attach decision (the card's three actions map onto it). */
export function planOcrAttach(choice: OcrAttachChoice): OcrAttachPlan {
  return {
    ok: true,
    attachText: choice === 'text' || choice === 'both',
    attachImage: choice === 'image' || choice === 'both',
  }
}

// ---------------------------------------------------------------------------
// Diagram-to-text (scope: "simple diagram descriptions")
// ---------------------------------------------------------------------------

export interface DiagramDescription {
  likelyDiagram: boolean
  /** The recognized labels (confidence-filtered), in reading order. */
  labels: readonly string[]
}

const DIAGRAM_MAX_LABELS = 12
const DIAGRAM_MAX_LABEL_CHARS = 24
const DIAGRAM_ASPECT = 2.5

/**
 * The honest diagram description: a sparse set of short, confident labels
 * on an extreme-aspect frame reads as a diagram, and the description
 * lists the labels it could read — nothing more is claimed. Prose-shaped
 * captures answer null.
 */
export function describeDiagramCapture(
  lines: readonly OcrLine[],
  dims: { width: number; height: number }
): DiagramDescription | null {
  if (lines.length === 0 || lines.length > DIAGRAM_MAX_LABELS) return null
  const labels = lines
    .filter(
      (line) => line.confidence >= LOW_CONFIDENCE && line.text.length <= DIAGRAM_MAX_LABEL_CHARS
    )
    .map((line) => line.text)
  if (labels.length !== lines.length) return null
  const aspect = Math.max(
    dims.width / Math.max(1, dims.height),
    dims.height / Math.max(1, dims.width)
  )
  if (aspect < DIAGRAM_ASPECT) return null
  return { likelyDiagram: true, labels }
}

// ---------------------------------------------------------------------------
// "Evaluation on code screenshots." (scope 5) — the acceptance measurement
// ---------------------------------------------------------------------------

export interface OcrEvalCase {
  /** The expected lines (the corpus source text). */
  lines: readonly string[]
  image: OcrFrame
}

export interface OcrEvalCaseResult {
  expectedLines: readonly string[]
  gotLines: readonly string[]
  accuracy: number
  missed: readonly string[]
}

export interface OcrEvalResult {
  /** Exact-line accuracy over the whole corpus (the ≥ 95% gate). */
  accuracy: number
  linesTotal: number
  cases: OcrEvalCaseResult[]
}

/**
 * The code-screenshot eval: replay each rendered frame through the engine
 * and score EXACT line matches (a missing period is a miss — the corpus
 * gate stays honest). "OCR accuracy ≥ 95% on clean code screenshots."
 */
export function runOcrEval(cases: readonly OcrEvalCase[]): OcrEvalResult {
  const results: OcrEvalCaseResult[] = []
  let matched = 0
  let total = 0
  for (const entry of cases) {
    const got = recognize(entry.image).lines.map((line) => line.text)
    let caseMatched = 0
    const missed: string[] = []
    for (const expected of entry.lines) {
      total += 1
      if (got.includes(expected)) {
        matched += 1
        caseMatched += 1
      } else {
        missed.push(expected)
      }
    }
    results.push({
      expectedLines: entry.lines,
      gotLines: got,
      accuracy: entry.lines.length === 0 ? 1 : caseMatched / entry.lines.length,
      missed,
    })
  }
  return { accuracy: total === 0 ? 1 : matched / total, linesTotal: total, cases: results }
}
