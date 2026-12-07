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
 *   - "Dropping 100 files respects budget and shows a plan."
 *   - "EXIF removed from all images."
 *   - "Screenshots attach in < 1 s."
 *
 * PURE module (no DOM, no chrome.*, no i18n — test/unit/intake.test.ts
 * pins the whole contract): classification, budget planning, folder-entry
 * planning, byte-level metadata stripping and crop geometry. The DOM half
 * (`features/intake-drop.ts`) executes the plan: it mounts the drop zone,
 * walks File System Access entries, drives the M43 planner
 * (`planContext` over the folder candidates) and renders explanations —
 * mapping this module's STABLE REASON SLUGS to localized strings, so no
 * user-facing literal ever lives here.
 *
 * The token math is the M42 estimator (`estimateTokens`) — the same number
 * the context engine packs against, so the drop plan and the composer's
 * budget meter can never disagree about what a dropped folder costs.
 */
import { estimateTokens } from '@vexel/core'

// ---------------------------------------------------------------------------
// Type routing — "Drop zone over composer with type routing
// (text/code/image/archive)"
// ---------------------------------------------------------------------------

export type IntakeKind = 'image' | 'text' | 'code' | 'archive' | 'executable' | 'unknown'

export type IntakeAction = 'attach' | 'reject'

/**
 * Stable explanation slugs. The DOM layer owns the localized prose; these
 * strings are contract only (tests + the mapping table in intake-drop).
 */
export type IntakeReason =
  | 'text-extension'
  | 'code-extension'
  | 'image-extension'
  | 'image-mime'
  | 'text-mime'
  | 'archive-blocked'
  | 'executable-blocked'
  | 'unknown-type'
  | 'too-large'
  | 'budget'
  | 'count'

export interface IntakeItemSpec {
  name: string
  mime: string | null
  bytes: number
  /** Text content when it is known (in-memory drop items); null otherwise. */
  content?: string | null
}

export interface IntakeDecision {
  name: string
  kind: IntakeKind
  action: IntakeAction
  reason: IntakeReason
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'rst',
  'csv',
  'tsv',
  'log',
  'ini',
  'cfg',
  'conf',
  'toml',
  'yaml',
  'yml',
  'json',
  'xml',
  'html',
  'htm',
  'css',
  'scss',
])

const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'mts',
  'py',
  'pyi',
  'rs',
  'go',
  'rb',
  'php',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'hh',
  'cs',
  'm',
  'mm',
  'scala',
  'sh',
  'bash',
  'zsh',
  'fish',
  'sql',
  'lua',
  'r',
  'dart',
  'vue',
  'svelte',
  'astro',
  'zig',
  'nix',
  'ex',
  'exs',
  'erl',
  'hbs',
  'tf',
  'proto',
  'graphql',
  'prisma',
  'ps1',
  'bat',
])

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'svg', 'avif'])

const ARCHIVE_EXTENSIONS = new Set([
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'jar',
  'war',
  'iso',
  'dmg',
  'pkg',
])

const EXECUTABLE_EXTENSIONS = new Set([
  'exe',
  'dll',
  'so',
  'dylib',
  'msi',
  'apk',
  'app',
  'deb',
  'rpm',
  'bin',
  'com',
  'scr',
  'vxd',
  'sys',
  'elf',
  'wasm',
])

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

/** "Reject executables and archives by default" — default per-item cap. */
export const MAX_INTAKE_ITEM_BYTES = 5 * 1024 * 1024

/**
 * Classify one dropped/pasted item. Extensions decide the kind; mimes
 * refine unknown extensions and image types (a mime never overrides the
 * archive/executable block lists — `evil.exe` named `notes.png` stays
 * blocked by extension... in reverse: `notes.png` served as
 * `application/zip` is still routed by its extension and re-verified by
 * the byte-level image check at attach time).
 */
export function classifyIntake(item: IntakeItemSpec): IntakeDecision {
  const ext = extOf(item.name)
  if (item.bytes > MAX_INTAKE_ITEM_BYTES) {
    return { name: item.name, kind: kindOf(ext), action: 'reject', reason: 'too-large' }
  }
  if (ARCHIVE_EXTENSIONS.has(ext)) {
    return { name: item.name, kind: 'archive', action: 'reject', reason: 'archive-blocked' }
  }
  if (EXECUTABLE_EXTENSIONS.has(ext)) {
    return { name: item.name, kind: 'executable', action: 'reject', reason: 'executable-blocked' }
  }
  const mime = item.mime ?? ''
  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) {
    return {
      name: item.name,
      kind: 'image',
      action: 'attach',
      reason: IMAGE_EXTENSIONS.has(ext) ? 'image-extension' : 'image-mime',
    }
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return { name: item.name, kind: 'code', action: 'attach', reason: 'code-extension' }
  }
  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/')) {
    return {
      name: item.name,
      kind: 'text',
      action: 'attach',
      reason: TEXT_EXTENSIONS.has(ext) ? 'text-extension' : 'text-mime',
    }
  }
  return { name: item.name, kind: 'unknown', action: 'reject', reason: 'unknown-type' }
}

function kindOf(ext: string): IntakeKind {
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'archive'
  if (EXECUTABLE_EXTENSIONS.has(ext)) return 'executable'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (CODE_EXTENSIONS.has(ext)) return 'code'
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  return 'unknown'
}

// ---------------------------------------------------------------------------
// The batch plan — "Dropping 100 files respects budget and shows a plan"
// ---------------------------------------------------------------------------

export interface IntakeBatchOptions {
  /** The context token budget (settings `context.tokenBudget`). */
  tokenBudget: number
  /** Warning threshold share (default 0.8, the M41 meter constant). */
  warnRatio?: number
  /** Hard item cap for one drop (default 200). */
  maxItems?: number
  /** Per-item byte cap (default 5 MiB). */
  maxBytesPerItem?: number
}

export interface IntakeBatchTotals {
  accepted: number
  rejected: number
  bytes: number
  tokens: number
  tokenBudget: number
  /** tokens / tokenBudget (0 when the budget is 0). */
  budgetRatio: number
  /** Over the warning threshold (the meter's warn state). */
  warn: boolean
  /** The plan NEVER exceeds the budget — always false for a completed plan. */
  over: boolean
  /** The drop hit `maxItems` and the tail was not planned. */
  countCapHit: boolean
}

export interface IntakeBatchPlan {
  accepted: readonly IntakeDecision[]
  rejected: readonly IntakeDecision[]
  totals: IntakeBatchTotals
}

/** The plan's token estimate for one item — the shared M42 estimator. */
function itemTokens(item: IntakeItemSpec): number {
  if (item.content !== null && item.content !== undefined) {
    return Math.max(1, Math.round(estimateTokens(item.content, item.name)))
  }
  return Math.max(1, Math.round(item.bytes / 4))
}

/**
 * Plan a whole drop: route every item, then pack the accepted ones
 * against the token budget IN DROP ORDER (first-fit — the user's own
 * ordering wins). Accepted files always fit (`totals.over` is false by
 * construction); everything else lands in `rejected` with its reason, so
 * the feature can render one honest plan toast instead of silently
 * dropping half the selection.
 */
export function planIntakeBatch(
  items: readonly IntakeItemSpec[],
  opts: IntakeBatchOptions
): IntakeBatchPlan {
  const maxItems = Math.max(1, Math.floor(opts.maxItems ?? 200))
  const warnRatio = opts.warnRatio ?? 0.8
  const accepted: IntakeDecision[] = []
  const rejected: IntakeDecision[] = []
  let tokens = 0
  let bytes = 0
  let countCapHit = false

  const planned = items.length > maxItems ? items.slice(0, maxItems) : items
  countCapHit = items.length > planned.length

  for (const item of planned) {
    const perItemCap = opts.maxBytesPerItem ?? MAX_INTAKE_ITEM_BYTES
    const decision =
      item.bytes > perItemCap
        ? { ...classifyIntake(item), action: 'reject' as const, reason: 'too-large' as const }
        : classifyIntake(item)
    if (decision.action === 'reject') {
      rejected.push(decision)
      continue
    }
    const cost = itemTokens(item)
    if (tokens + cost > opts.tokenBudget) {
      rejected.push({ ...decision, action: 'reject', reason: 'budget' })
      continue
    }
    accepted.push(decision)
    tokens += cost
    bytes += item.bytes
  }

  const ratio = opts.tokenBudget > 0 ? tokens / opts.tokenBudget : 0
  return {
    accepted,
    rejected,
    totals: {
      accepted: accepted.length,
      rejected: rejected.length,
      bytes,
      tokens,
      tokenBudget: opts.tokenBudget,
      budgetRatio: ratio,
      warn: opts.tokenBudget > 0 && ratio > warnRatio,
      over: false,
      countCapHit,
    },
  }
}

// ---------------------------------------------------------------------------
// Folder planning — "Folder drop through File System Access with the
// context engine"
// ---------------------------------------------------------------------------

export type FolderSkipReason = 'not-a-file' | 'depth' | 'binary' | 'too-large'

export interface FolderEntrySpec {
  /** Slash-separated relative path inside the dropped folder. */
  path: string
  depth: number
  bytes: number
  isFile: boolean
  mime: string | null
}

export interface FolderPlan {
  /** Text/code candidates — feed straight into the M43 `planContext`. */
  candidates: readonly { path: string; bytes: number }[]
  skipped: readonly { path: string; reason: FolderSkipReason }[]
  /** `maxEntries` hit — the traversal stopped bounded. */
  countCapHit: boolean
}

export interface FolderIntakeOptions {
  /** Directory depth cap (default 6). */
  maxDepth?: number
  /** Total candidate cap (default 500). */
  maxEntries?: number
  /** Per-file byte cap for context candidates (default 1 MiB). */
  maxFileBytes?: number
}

export const FOLDER_MAX_DEPTH = 6
export const FOLDER_MAX_ENTRIES = 500
export const FOLDER_MAX_FILE_BYTES = 1024 * 1024

/**
 * Plan a dropped folder: only text/code files become context candidates
 * (the planner reads them through the drop's in-memory `File` objects);
 * binaries, over-deep entries, oversized files and directories are skipped
 * with reasons. The entry cap keeps the traversal bounded even for a
 * dropped `node_modules`.
 */
export function planFolderIntake(
  entries: readonly FolderEntrySpec[],
  opts?: FolderIntakeOptions
): FolderPlan {
  const maxDepth = Math.max(1, Math.floor(opts?.maxDepth ?? FOLDER_MAX_DEPTH))
  const maxEntries = Math.max(1, Math.floor(opts?.maxEntries ?? FOLDER_MAX_ENTRIES))
  const maxFileBytes = Math.max(1, Math.floor(opts?.maxFileBytes ?? FOLDER_MAX_FILE_BYTES))

  const candidates: { path: string; bytes: number }[] = []
  const skipped: { path: string; reason: FolderSkipReason }[] = []
  for (const entry of entries) {
    if (candidates.length >= maxEntries) {
      return { candidates, skipped, countCapHit: true }
    }
    if (!entry.isFile) {
      skipped.push({ path: entry.path, reason: 'not-a-file' })
      continue
    }
    if (entry.depth > maxDepth) {
      skipped.push({ path: entry.path, reason: 'depth' })
      continue
    }
    if (entry.bytes > maxFileBytes) {
      skipped.push({ path: entry.path, reason: 'too-large' })
      continue
    }
    const decision = classifyIntake({ name: entry.path, mime: entry.mime, bytes: entry.bytes })
    if (decision.kind === 'text' || decision.kind === 'code') {
      candidates.push({ path: entry.path, bytes: entry.bytes })
    } else {
      skipped.push({ path: entry.path, reason: 'binary' })
    }
  }
  return { candidates, skipped, countCapHit: false }
}

// ---------------------------------------------------------------------------
// EXIF stripping — "EXIF removed from all images"
// ---------------------------------------------------------------------------

export interface ExifStripResult {
  bytes: Uint8Array<ArrayBuffer>
  /** How many metadata segments/chunks were removed. */
  removedSegments: number
  imageKind: 'jpeg' | 'png' | 'webp'
}

function startsWithAt(bytes: Uint8Array, at: number, prefix: readonly number[] | string): boolean {
  const probe = typeof prefix === 'string' ? [...prefix].map((c) => c.charCodeAt(0)) : prefix
  if (at + probe.length > bytes.length) return false
  for (let i = 0; i < probe.length; i++) {
    if (bytes[at + i] !== probe[i]) return false
  }
  return true
}

const EXIF_HEADER = 'Exif\u0000\u0000'

/** Strip the Exif APP1 segment(s) from a JPEG (SOI … segment walk … EOI). */
function stripJpeg(bytes: Uint8Array): ExifStripResult | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  // Kept ranges, then ONE allocation + one copy pass: a 10 MB camera JPEG
  // strips in about a memcpy, never a push-per-byte walk (M48 bench).
  const ranges: ByteRange[] = [[0, 2]]
  let removed = 0
  let at = 2
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]
    // Standalone markers (no length field): RSTn, SOI/EOI, TEM.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      ranges.push([at, at + 2])
      at += 2
      if (marker === 0xd9) break
      continue
    }
    const len = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)
    if (len < 2) return null
    const segmentEnd = at + 2 + len
    if (segmentEnd > bytes.length) return null
    if (marker === 0xda) {
      // Start of scan: entropy-coded data follows — copy the rest verbatim.
      ranges.push([at, bytes.length])
      at = bytes.length
      break
    }
    const isExif = marker === 0xe1 && startsWithAt(bytes, at + 4, EXIF_HEADER)
    if (!isExif) {
      ranges.push([at, segmentEnd])
    } else {
      removed++
    }
    at = segmentEnd
  }
  return { bytes: copyRanges(bytes, ranges), removedSegments: removed, imageKind: 'jpeg' }
}

function pngChunkType(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
}

const PNG_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt'])

type ByteRange = [number, number]

/**
 * One allocation, one copy pass over the kept ranges — the strip cost is
 * a memcpy of the image body, never a per-byte walk (the M48 bench pins
 * the 6 MB JPEG under its budget).
 */
function copyRanges(bytes: Uint8Array, ranges: readonly ByteRange[]): Uint8Array<ArrayBuffer> {
  const total = ranges.reduce((n, [from, to]) => n + (to - from), 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const [from, to] of ranges) {
    out.set(bytes.subarray(from, to), at)
    at += to - from
  }
  return out
}

/** Strip eXIf/tEXt/iTXt/zTXt chunks from a PNG (metadata can carry EXIF). */
function stripPng(bytes: Uint8Array): ExifStripResult | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return null
  }
  const ranges: ByteRange[] = [[0, 8]]
  let removed = 0
  let at = 8
  while (at + 8 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at, 4)
    const len = view.getUint32(0, false)
    const type = pngChunkType(bytes, at + 4)
    const chunkEnd = at + 8 + len + 4
    if (chunkEnd > bytes.length) return null
    if (!PNG_METADATA_CHUNKS.has(type)) {
      ranges.push([at, chunkEnd])
    } else {
      removed++
    }
    at = chunkEnd
  }
  return { bytes: copyRanges(bytes, ranges), removedSegments: removed, imageKind: 'png' }
}

/** Strip the EXIF chunk(s) from a lossless/extended WebP (RIFF container). */
function stripWebp(bytes: Uint8Array): ExifStripResult | null {
  if (bytes.length < 12) return null
  if (!startsWithAt(bytes, 0, 'RIFF') || !startsWithAt(bytes, 8, 'WEBP')) return null
  const ranges: ByteRange[] = [[0, 12]]
  let removed = 0
  let at = 12
  let rebuilt = 4 // the "WEBP" fourcc
  while (at + 8 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at, 8)
    const len = view.getUint32(4, true)
    const type = pngChunkType(bytes, at)
    const chunkEnd = at + 8 + len + (len % 2)
    if (chunkEnd > bytes.length) return null
    if (type !== 'EXIF') {
      ranges.push([at, chunkEnd])
      rebuilt += 8 + len + (len % 2)
    } else {
      removed++
    }
    at = chunkEnd
  }
  const out = copyRanges(bytes, ranges)
  const view = new DataView(out.buffer)
  view.setUint32(4, rebuilt, true)
  return { bytes: out, removedSegments: removed, imageKind: 'webp' }
}

/**
 * Strip image metadata at the container level: JPEG Exif APP1 segments,
 * PNG eXIf/tEXt/iTXt/zTXt chunks and WebP EXIF chunks. Image pixel data is
 * copied verbatim; a non-image buffer answers null (the caller attaches
 * nothing it could not verify).
 */
export function stripImageExif(bytes: Uint8Array): ExifStripResult | null {
  return stripJpeg(bytes) ?? stripPng(bytes) ?? stripWebp(bytes)
}

// ---------------------------------------------------------------------------
// Clipboard image normalization — "Clipboard image paste normalization to
// PNG/WebP"
// ---------------------------------------------------------------------------

export type ClipboardImageTransform = 'strip-metadata' | 'reencode-png'

export interface ClipboardImagePlan {
  sourceMime: string
  targetMime: 'image/png' | 'image/webp'
  transform: ClipboardImageTransform
}

/**
 * The clipboard policy: PNG and WebP survive as-is (metadata stripped in
 * the byte pass); every other image source is re-encoded to PNG through a
 * canvas before attaching (the DOM pass owns the canvas; this is the
 * decision).
 */
export function planClipboardImage(mime: string | null): ClipboardImagePlan | null {
  if (!mime || !mime.startsWith('image/')) return null
  if (mime === 'image/png') {
    return { sourceMime: mime, targetMime: 'image/png', transform: 'strip-metadata' }
  }
  if (mime === 'image/webp') {
    return { sourceMime: mime, targetMime: 'image/webp', transform: 'strip-metadata' }
  }
  return { sourceMime: mime, targetMime: 'image/png', transform: 'reencode-png' }
}

// ---------------------------------------------------------------------------
// Screenshot geometry — "Region screenshot via captureVisibleTab with crop
// UI" + "Screenshots attach in < 1 s"
// ---------------------------------------------------------------------------

export interface IntakeRect {
  x: number
  y: number
  width: number
  height: number
}

/** A crop/annotation selection smaller than this (either axis) is noise. */
export const CROP_MIN_SIZE = 16

/**
 * "Screenshots attach in < 1 s." The capture flow measures its own
 * elapsed time against this budget and logs over-budget runs (perf-lab
 * reportable).
 */
export const SCREENSHOT_ATTACH_BUDGET_MS = 1000

/**
 * Normalize a drag rectangle (negative width/height come from dragging
 * up/left) and clamp it into the image bounds. A degenerate selection
 * (below CROP_MIN_SIZE after clamping) answers null — no accidental
 * sliver crops.
 */
export function computeCropRect(
  imageWidth: number,
  imageHeight: number,
  drag: IntakeRect
): IntakeRect | null {
  const x = drag.width < 0 ? drag.x + drag.width : drag.x
  const y = drag.height < 0 ? drag.y + drag.height : drag.y
  const width = Math.abs(drag.width)
  const height = Math.abs(drag.height)
  const x0 = Math.max(0, Math.min(x, imageWidth))
  const y0 = Math.max(0, Math.min(y, imageHeight))
  const x1 = Math.max(0, Math.min(x + width, imageWidth))
  const y1 = Math.max(0, Math.min(y + height, imageHeight))
  const rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  if (rect.width < CROP_MIN_SIZE || rect.height < CROP_MIN_SIZE) return null
  return rect
}

/** `screenshot-<YYYYMMDD>-<HHMMSS>.png` in UTC (stable, collision-safe). */
export function buildScreenshotFileName(ms: number): string {
  const d = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  const day = String(d.getUTCFullYear()) + two(d.getUTCMonth() + 1) + two(d.getUTCDate())
  const time = two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds())
  return 'screenshot-' + day + '-' + time + '.png'
}
