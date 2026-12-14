/**
 * core/notebook — the M133 notebook-mode semantics (pure half).
 *
 * M133 (milestones/M133.md): "Turn code blocks into runnable cells (JS
 * in sandboxed iframe/worker, Python via Pyodide, shell via the
 * sandboxed runner) with outputs inline."
 *
 *   M133 acceptance criteria served here:
 *   - "Cells cannot access page DOM, storage or workspace without
 *     grant." → the shell runtime requires the M74 `exec` capability
 *     grant and is planned under the M77 `no-network` sandbox profile;
 *     the JS-worker and Pyodide runtimes are structurally isolated (a
 *     dedicated Worker scope has no page DOM handles and the plan carries
 *     `domAccess: false` / `network: false` for every runtime). No plan
 *     ever requests a write-path grant: cells read nothing from the
 *     workspace and write nothing to it.
 *   - "Timeouts enforced." → every plan carries a positive timeout
 *     clamped to the exported cap; an over-cap request is refused as
 *     data instead of being silently clamped.
 *   - "Outputs render safely (sanitized)." → the output model is
 *     byte/line-capped with the M47 omission marker, table cells are
 *     control-stripped, and the SVG display payload goes through the
 *     element/attribute allowlist sanitizer (script, foreignObject,
 *     event handlers, href-style attributes and unknown elements are
 *     dropped with their subtree).
 *
 * The execution seams are consumed — not defined — here: the extension
 * injects the Worker/Pyodide runners, and shell cells ride the
 * companion's sandboxed command runner (M76/M77) through the existing
 * `commands.run` wire method. This module answers the plan a runner must
 * obey and the verdict vocabulary the session records, exactly like the
 * M77 decision table answers the argv a spawner must apply.
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import { lineOmissionMarker } from './context-format.ts'
import type { SandboxProfile } from './sandbox-policy.ts'

// ---------------------------------------------------------------------------
// Budgets (exported so callers clamp with Math.min, never with literals)
// ---------------------------------------------------------------------------

/** The schema string versioned session manifests carry. */
export const NOTEBOOK_SCHEMA = 'vexel.notebook/v1'

/** The default per-cell wall clock (the plan's "Timeouts enforced."). */
export const NOTEBOOK_TIMEOUT_MS_DEFAULT = 10_000

/** The hard ceiling a cell request may ask for (30 s). */
export const NOTEBOOK_TIMEOUT_MS_MAX = 30_000

/** A cell's source text is refused past this cap before any scan. */
export const NOTEBOOK_CODE_CHARS_MAX = 100_000

/** Total bytes one cell's rendered output may occupy (1 MiB). */
export const NOTEBOOK_OUTPUT_BYTES_MAX = 1_048_576

/** Lines one text block may render before the omission marker. */
export const NOTEBOOK_OUTPUT_LINES_MAX = 2_000

/** A display SVG payload is refused past this cap (512 KiB). */
export const NOTEBOOK_SVG_BYTES_MAX = 524_288

/** Cell records a session manifest may carry (the storage clamp). */
export const NOTEBOOK_CELLS_MAX = 128

/** The serialized session manifest's byte clamp (256 KiB). */
export const NOTEBOOK_STATE_BYTES_MAX = 262_144

/** The JS-cell package allowlist seed — the workspace config extends it. */
export const NOTEBOOK_JS_PREAPPROVED_PACKAGES: readonly string[] = ['dayjs', 'lodash', 'zod']

/** The Python-cell allowlist: the stdlib-safe modules plus the Pyodide
 * bundled data stack. Network installs (`micropip`) are never on it. */
export const NOTEBOOK_PY_PREAPPROVED_PACKAGES: readonly string[] = [
  'math',
  'statistics',
  'json',
  're',
  'datetime',
  'itertools',
  'collections',
  'functools',
  'random',
  'decimal',
  'fractions',
  'csv',
  'io',
  'string',
  'textwrap',
  'unicodedata',
  'calendar',
  'array',
  'bisect',
  'heapq',
  'dataclasses',
  'typing',
  'numbers',
  'cmath',
  'time',
  'numpy',
  'pandas',
]

// ---------------------------------------------------------------------------
// Runtime table (scope: "Runtime sandboxes per language with resource
// caps and no network by default.")
// ---------------------------------------------------------------------------

/** The three planned runtimes. */
export type NotebookRuntime = 'js-worker' | 'pyodide' | 'shell-companion'

const RUNTIME_BY_LANG: Readonly<Record<string, NotebookRuntime>> = {
  js: 'js-worker',
  javascript: 'js-worker',
  typescript: 'js-worker',
  ts: 'js-worker',
  python: 'pyodide',
  py: 'pyodide',
  py3: 'pyodide',
  sh: 'shell-companion',
  bash: 'shell-companion',
  shell: 'shell-companion',
  zsh: 'shell-companion',
}

/**
 * Map a fence info string onto the runtime table. Case-insensitive with
 * surrounding whitespace tolerated (the fence info string is user
 * content); `null` for languages with no planned runtime.
 */
export function detectNotebookRuntime(lang: string | null): NotebookRuntime | null {
  if (lang === null) return null
  const key = lang.trim().toLowerCase()
  if (key === '') return null
  return RUNTIME_BY_LANG[key] ?? null
}

// ---------------------------------------------------------------------------
// Import scan (scope: "Dependency policy (preapproved packages).")
// ---------------------------------------------------------------------------

/** One scanned import: the module specifier and whether it is a runtime
 * builtin (Python stdlib / bundled distribution). */
export interface NotebookImportScan {
  source: string
  builtin: boolean
}

const STATIC_JS_IMPORT = /\bimport\s+(?:[\w$*{}\s,]+?\s+from\s+)?["']([^"']+)["']/g
const DYNAMIC_JS_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g
const REQUIRE_JS = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
const PY_PLAIN_IMPORT = /^import\s+([.\w]+)/gm
const PY_FROM_IMPORT = /^from\s+([.\w]+)/gm

/** The Python module root a scanned specifier reduces to (`a.b.c` → `a`). */
function pyRoot(specifier: string): string {
  if (specifier.startsWith('.')) return specifier
  return specifier.split('.')[0] ?? specifier
}

/**
 * Scan a cell's source for imports. JS cells answer static, dynamic and
 * require forms in source order; Python cells answer plain and from-forms
 * with their module root, flagged builtin when the root is stdlib or the
 * bundled distribution. Shell cells scan to an empty list — the command
 * allowlist is the M76 runner's job, not a source scan.
 */
export function scanNotebookImports(
  runtime: NotebookRuntime,
  code: string
): readonly NotebookImportScan[] {
  const found: NotebookImportScan[] = []
  if (runtime === 'js-worker') {
    for (const re of [STATIC_JS_IMPORT, DYNAMIC_JS_IMPORT, REQUIRE_JS]) {
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(code)) !== null) {
        if (m[1] !== undefined) found.push({ source: m[1], builtin: false })
      }
    }
    return found
  }
  if (runtime === 'pyodide') {
    const hits: { source: string; builtin: boolean; at: number }[] = []
    for (const re of [PY_PLAIN_IMPORT, PY_FROM_IMPORT]) {
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(code)) !== null) {
        const root = pyRoot(m[1])
        hits.push({ source: root, builtin: isPyBuiltin(root), at: m.index })
      }
    }
    hits.sort((a, b) => a.at - b.at)
    for (const hit of hits) found.push({ source: hit.source, builtin: hit.builtin })
  }
  return found
}

function isPyBuiltin(root: string): boolean {
  return NOTEBOOK_PY_PREAPPROVED_PACKAGES.includes(root)
}

// ---------------------------------------------------------------------------
// Run plan (acceptance: "Cells cannot access page DOM, storage or
// workspace without grant." + "Timeouts enforced.")
// ---------------------------------------------------------------------------

/** One notebook cell: the fence language plus the code to run. */
export interface NotebookCell {
  /** Stable id within the session (the manifest keys on it). */
  id: string
  /** The fence info string (null for an unlabeled block). */
  language: string | null
  /** The cell source (control characters are the caller's concern — the
   * runner executes it verbatim in the sandbox). */
  code: string
  /** Requested wall clock in ms; clamped to the cap, refused over it. */
  timeoutMs?: number
}

/** The grants a runtime demands before a run may start. */
export type NotebookRunRefusal =
  | { ok: false; refused: 'unknown-language' }
  | { ok: false; refused: 'empty-cell' }
  | { ok: false; refused: 'over-code-cap'; capChars: number }
  | { ok: false; refused: 'over-timeout-cap'; capMs: number }
  | { ok: false; refused: 'missing-grant'; requiredGrant: 'exec'; runtime: NotebookRuntime }
  | { ok: false; refused: 'import-not-approved'; source: string }

/** The plan one sandboxed runner must obey for one cell. */
export interface NotebookRunPlan {
  cellId: string
  runtime: NotebookRuntime
  /** Positive wall clock the runner must enforce. */
  timeoutMs: number
  /** The output byte cap the runner must enforce. */
  outputBytesMax: number
  /** Lines per text block the runner must enforce. */
  outputLinesMax: number
  /** Structural: no runtime may open a channel (no network by default). */
  network: false
  /** Structural: no runtime may hold page DOM handles. */
  domAccess: false
  /** The M77 profile for the companion shell runner; null for workers. */
  sandboxProfile: SandboxProfile | null
  /** The capability grants the runner must verify (M74 vocabulary). */
  requiredGrants: readonly 'exec'[]
  /** The dependency-policy verdict per scanned import. */
  imports: readonly { source: string; status: 'approved' | 'not-approved' }[]
  code: string
}

export type NotebookRunVerdict = { ok: true; plan: NotebookRunPlan } | NotebookRunRefusal

export interface NotebookRunRequest {
  cell: NotebookCell
  /** The session's live capability grants (M74). */
  grants?: readonly string[]
  /** Extra preapproved JS packages (the workspace allowlist). */
  jsAllowlist?: readonly string[]
  /** Extra preapproved Python modules (the workspace allowlist). */
  pyAllowlist?: readonly string[]
}

/**
 * The sandbox gate in front of every run: detect the runtime, refuse
 * empty/over-cap cells, clamp or refuse the timeout, verify the runtime's
 * grants, and answer the import verdicts BEFORE any code executes.
 * Refusals are data, not exceptions — the cell UI renders them verbatim.
 */
export function planNotebookRun(input: NotebookRunRequest): NotebookRunVerdict {
  const { cell } = input
  const runtime = detectNotebookRuntime(cell.language)
  if (runtime === null) return { ok: false, refused: 'unknown-language' }
  if (cell.code.trim() === '') return { ok: false, refused: 'empty-cell' }
  if (cell.code.length > NOTEBOOK_CODE_CHARS_MAX) {
    return { ok: false, refused: 'over-code-cap', capChars: NOTEBOOK_CODE_CHARS_MAX }
  }
  const requested = cell.timeoutMs ?? NOTEBOOK_TIMEOUT_MS_DEFAULT
  if (requested > NOTEBOOK_TIMEOUT_MS_MAX) {
    return { ok: false, refused: 'over-timeout-cap', capMs: NOTEBOOK_TIMEOUT_MS_MAX }
  }
  const timeoutMs = Math.max(1, Math.floor(requested))
  const requiredGrants: readonly 'exec'[] = runtime === 'shell-companion' ? ['exec'] : []
  if (runtime === 'shell-companion' && !(input.grants ?? []).includes('exec')) {
    return { ok: false, refused: 'missing-grant', requiredGrant: 'exec', runtime }
  }
  const allowlist =
    runtime === 'js-worker'
      ? [...NOTEBOOK_JS_PREAPPROVED_PACKAGES, ...(input.jsAllowlist ?? [])]
      : runtime === 'pyodide'
        ? [...NOTEBOOK_PY_PREAPPROVED_PACKAGES, ...(input.pyAllowlist ?? [])]
        : []
  const scanned = scanNotebookImports(runtime, cell.code)
  const imports: { source: string; status: 'approved' | 'not-approved' }[] = []
  for (const imp of scanned) {
    const status = allowlist.includes(imp.source) ? 'approved' : 'not-approved'
    if (status === 'not-approved') {
      return { ok: false, refused: 'import-not-approved', source: imp.source }
    }
    imports.push({ source: imp.source, status })
  }
  return {
    ok: true,
    plan: {
      cellId: cell.id,
      runtime,
      timeoutMs,
      outputBytesMax: NOTEBOOK_OUTPUT_BYTES_MAX,
      outputLinesMax: NOTEBOOK_OUTPUT_LINES_MAX,
      network: false,
      domAccess: false,
      sandboxProfile: runtime === 'shell-companion' ? 'no-network' : null,
      requiredGrants,
      imports,
      code: cell.code,
    },
  }
}

// ---------------------------------------------------------------------------
// Output model (acceptance: "Outputs render safely (sanitized).")
// ---------------------------------------------------------------------------

/** Rich display payloads a cell may produce. */
export type NotebookDisplay =
  | { kind: 'table'; columns: readonly string[]; rows: readonly (readonly string[])[] }
  | { kind: 'svg'; svg: string }

/** One output block (stream text, an error stream, a result or a rich
 * display payload). */
export interface NotebookOutputBlock {
  kind: 'stdout' | 'stderr' | 'result' | 'display'
  text?: string
  display?: NotebookDisplay
}

export interface NotebookOutputOptions {
  maxBytes?: number
  maxLines?: number
}

export interface NotebookOutputModel {
  blocks: readonly NotebookOutputBlock[]
  /** The accounted byte size after capping. */
  bytes: number
  truncated: boolean
  /** Text lines dropped inside a single block (the honest marker). */
  omittedLines: number
  /** Whole blocks dropped past the byte cap. */
  omittedBlocks: number
}

const CONTROL_RE_SRC = '[\\u0000-\\u0008\\u000b-\\u001f\\u007f]'
const CONTROL_RE = new RegExp(CONTROL_RE_SRC, 'g')

function stripControl(text: string): string {
  return text.replace(CONTROL_RE, '')
}

function blockBytes(block: NotebookOutputBlock): number {
  if (block.text !== undefined) return block.text.length
  if (block.display?.kind === 'table') {
    let n = block.display.columns.length
    for (const row of block.display.rows) n += row.length
    return n
  }
  if (block.display?.kind === 'svg') return block.display.svg.length
  return 0
}

function capBlockLines(
  block: NotebookOutputBlock,
  maxLines: number
): { block: NotebookOutputBlock; omitted: number } {
  if (block.text === undefined) return { block, omitted: 0 }
  const lines = block.text.split('\n')
  if (lines.length <= maxLines) return { block, omitted: 0 }
  const head = Math.max(1, Math.floor(maxLines / 2))
  const tail = Math.max(1, maxLines - head)
  const omitted = lines.length - head - tail
  const text =
    lines.slice(0, head).join('\n') +
    '\n' +
    lineOmissionMarker(omitted) +
    '\n' +
    lines.slice(lines.length - tail).join('\n')
  return { block: { ...block, text }, omitted }
}

/**
 * Cap the output model: control-strip every text block and table cell, cap
 * lines per block with the M47 omission marker, and drop whole trailing
 * blocks past the byte cap (never a half block — the UI renders complete
 * blocks or none). The model always reports what was dropped.
 */
export function capNotebookOutput(
  blocks: readonly NotebookOutputBlock[],
  opts?: NotebookOutputOptions
): NotebookOutputModel {
  const maxBytes = Math.max(1, opts?.maxBytes ?? NOTEBOOK_OUTPUT_BYTES_MAX)
  const maxLines = Math.max(1, opts?.maxLines ?? NOTEBOOK_OUTPUT_LINES_MAX)
  const out: NotebookOutputBlock[] = []
  let bytes = 0
  let omittedLines = 0
  let omittedBlocks = 0
  let truncated = false
  for (const raw of blocks) {
    const capped = capBlockLines(stripControlBlock(raw), maxLines)
    omittedLines += capped.omitted
    if (capped.omitted > 0) truncated = true
    const size = blockBytes(capped.block)
    if (bytes + size > maxBytes) {
      omittedBlocks += 1
      truncated = true
      continue
    }
    bytes += size
    out.push(capped.block)
  }
  return { blocks: out, bytes, truncated, omittedLines, omittedBlocks }
}

function stripControlBlock(block: NotebookOutputBlock): NotebookOutputBlock {
  if (block.text !== undefined) {
    const clean = stripControl(block.text)
    if (clean !== block.text) return { ...block, text: clean }
    return block
  }
  if (block.display?.kind === 'table') {
    let dirty = false
    const columns = block.display.columns.map((c) => {
      const clean = stripControl(c)
      if (clean !== c) dirty = true
      return clean
    })
    const rows = block.display.rows.map((row) =>
      row.map((cell) => {
        const clean = stripControl(cell)
        if (clean !== cell) dirty = true
        return clean
      })
    )
    if (dirty) {
      return { ...block, display: { kind: 'table', columns, rows } }
    }
  }
  return block
}

// ---------------------------------------------------------------------------
// SVG sanitizer (the display half of "Outputs render safely (sanitized).")
// ---------------------------------------------------------------------------

export type NotebookSvgSanitize =
  | { ok: true; svg: string; bytes: number }
  | { ok: false; reason: 'over-svg-cap' | 'not-an-svg-root' | 'unsafe-svg' }

/** The element vocabulary a chart payload may use. */
const SVG_ALLOWED_TAGS = new Set([
  'svg',
  'title',
  'desc',
  'g',
  'defs',
  'symbol',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'marker',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'pattern',
])

/** Elements dropped WITH their content (code/foreign subtrees). */
const SVG_DROP_SUBTREE = new Set([
  'script',
  'foreignobject',
  'style',
  'iframe',
  'image',
  'set',
  'animate',
  'animatetransform',
  'use',
  'a',
])

const SVG_ALLOWED_ATTRS = new Set([
  'viewbox',
  'xmlns',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-opacity',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'dx',
  'dy',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'patternunits',
  'markerwidth',
  'markerheight',
  'markerunits',
  'orient',
  'refx',
  'refy',
  'clip-path',
  'id',
  'class',
  'preserveaspectratio',
  'role',
  'aria-label',
  'aria-hidden',
])

const TAG_RE =
  /<\s*(\/?)\s*([a-zA-Z][\w:-]*)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))*)\s*(\/?)\s*>/g

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function sanitizeAttrs(raw: string): string | null {
  const attrRe = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/g
  let m: RegExpExecArray | null
  let out = ''
  while ((m = attrRe.exec(raw)) !== null) {
    const lower = m[1].toLowerCase()
    if (lower.startsWith('on')) return null
    if (!SVG_ALLOWED_ATTRS.has(lower)) continue
    const value = (m[3] ?? m[4] ?? m[2] ?? '').replace(/"/g, '&quot;')
    out += ' ' + m[1] + '="' + value + '"'
  }
  return out
}

/**
 * The allowlist sanitizer for the `svg` display payload: only the chart
 * element vocabulary survives, attributes outside the allowlist (and every
 * event handler) are dropped, code/foreign subtrees (script, style,
 * foreignObject, image, set/animate, use, a) are dropped whole, text
 * content is escaped, and the result is re-scanned — a payload that still
 * carries a channel literal after cleaning refuses as data.
 */
export function sanitizeNotebookSvg(svg: string): NotebookSvgSanitize {
  if (svg.length > NOTEBOOK_SVG_BYTES_MAX) return { ok: false, reason: 'over-svg-cap' }
  const trimmed = svg.trim()
  if (!/^<svg[\s>]/i.test(trimmed)) return { ok: false, reason: 'not-an-svg-root' }
  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  TAG_RE.lastIndex = 0
  while ((m = TAG_RE.exec(trimmed)) !== null) {
    out += escapeText(trimmed.slice(last, m.index))
    last = m.index + m[0].length
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    if (SVG_DROP_SUBTREE.has(tag)) {
      if (!closing && m[4] !== '/') {
        // Skip the whole subtree: content up to the matching close tag.
        const closeRe = new RegExp('</\\s*' + m[2] + '\\s*>', 'i')
        const rest = trimmed.slice(last)
        const close = closeRe.exec(rest)
        if (close !== null) last = last + close.index + close[0].length
        else last = trimmed.length
        // The engine's cursor must follow the manual skip, or the already
        // consumed close tag re-matches on the next exec() round.
        TAG_RE.lastIndex = last
      }
      continue
    }
    if (!SVG_ALLOWED_TAGS.has(tag)) continue
    const attrs = closing || m[4] === '/' ? '' : sanitizeAttrs(m[3] ?? '')
    if (attrs === null) {
      // An event handler on an allowed element is treated like a foreign
      // subtree: drop the element WITH its content — a bare close tag
      // would leave unbalanced markup in the payload.
      if (!closing && m[4] !== '/') {
        const closeRe = new RegExp('</\\s*' + m[2] + '\\s*>', 'i')
        const rest = trimmed.slice(last)
        const close = closeRe.exec(rest)
        if (close !== null) last = last + close.index + close[0].length
        else last = trimmed.length
        TAG_RE.lastIndex = last
      }
      continue
    }
    out += '<' + (closing ? '/' : '') + m[2] + attrs + (m[4] === '/' ? '/>' : '>')
  }
  out += escapeText(trimmed.slice(last))
  if (/javascript:/i.test(out) || /data:text\/html/i.test(out)) {
    return { ok: false, reason: 'unsafe-svg' }
  }
  return { ok: true, svg: out, bytes: out.length }
}

// ---------------------------------------------------------------------------
// Session (scope: "State persistence within a session and reset.")
// ---------------------------------------------------------------------------

/** The recorded verdict vocabulary a session stores per cell. */
export type NotebookRunOutcome = 'ok' | 'error' | 'timeout' | 'refused'

export interface NotebookCellRecord {
  cellId: string
  language: string | null
  runs: number
  lastVerdict: NotebookRunOutcome | null
  updatedAt: number
}

/** The vexel.notebook/v1 state manifest (persistence within a session). */
export interface NotebookSessionManifest {
  version: 1
  threadId: string
  cells: NotebookCellRecord[]
  runs: number
  resetAt: number | null
  /** Epoch ms the manifest was created (the session's identity stamp). */
  createdAt: number
}

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const OUTCOMES: readonly NotebookRunOutcome[] = ['ok', 'error', 'timeout', 'refused']

export function createNotebookSession(threadId: string, nowMs: number): NotebookSessionManifest {
  return { version: 1, threadId, cells: [], runs: 0, resetAt: null, createdAt: nowMs }
}

export type NotebookSessionParse =
  | { ok: true; manifest: NotebookSessionManifest }
  | {
      ok: false
      reason:
        | 'not-json'
        | 'unsupported-version'
        | 'bad-shape'
        | 'over-cell-cap'
        | 'over-state-bytes'
    }

/**
 * Parse a persisted session fail-closed: wrong schema/version, wrong
 * shapes, reserved keys and over-cap payloads refuse as data — the caller
 * keeps its in-memory state instead of trusting a hostile store.
 */
export function parseNotebookSession(raw: string): NotebookSessionParse {
  if (raw.length > NOTEBOOK_STATE_BYTES_MAX) return { ok: false, reason: 'over-state-bytes' }
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'not-json' }
  }
  if (typeof payload !== 'object' || payload === null) return { ok: false, reason: 'bad-shape' }
  const obj = payload as Record<string, unknown>
  // The schema marker is written by serializeNotebookSession and tolerated
  // absent on older payloads; a WRONG marker refuses up front.
  if ((obj['schema'] !== undefined && obj['schema'] !== NOTEBOOK_SCHEMA) || obj['version'] !== 1) {
    return { ok: false, reason: 'unsupported-version' }
  }
  if (
    typeof obj['threadId'] !== 'string' ||
    obj['threadId'] === '' ||
    typeof obj['runs'] !== 'number' ||
    !Number.isInteger(obj['runs']) ||
    obj['runs'] < 0 ||
    (obj['resetAt'] !== null && typeof obj['resetAt'] !== 'number') ||
    typeof obj['createdAt'] !== 'number' ||
    !Number.isInteger(obj['createdAt']) ||
    !Array.isArray(obj['cells'])
  ) {
    return { ok: false, reason: 'bad-shape' }
  }
  const cells: NotebookCellRecord[] = []
  for (const entry of obj['cells']) {
    if (typeof entry !== 'object' || entry === null) return { ok: false, reason: 'bad-shape' }
    const cell = entry as Record<string, unknown>
    if (
      typeof cell['cellId'] !== 'string' ||
      cell['cellId'] === '' ||
      RESERVED_KEYS.has(cell['cellId']) ||
      (cell['language'] !== null && typeof cell['language'] !== 'string') ||
      typeof cell['runs'] !== 'number' ||
      !Number.isInteger(cell['runs']) ||
      cell['runs'] < 0 ||
      (cell['lastVerdict'] !== null &&
        !OUTCOMES.includes(cell['lastVerdict'] as NotebookRunOutcome)) ||
      typeof cell['updatedAt'] !== 'number' ||
      !Number.isInteger(cell['updatedAt'])
    ) {
      return { ok: false, reason: 'bad-shape' }
    }
    cells.push({
      cellId: cell['cellId'],
      language: cell['language'],
      runs: cell['runs'],
      lastVerdict: (cell['lastVerdict'] as unknown as NotebookRunOutcome | null) ?? null,
      updatedAt: cell['updatedAt'],
    })
  }
  if (cells.length > NOTEBOOK_CELLS_MAX) return { ok: false, reason: 'over-cell-cap' }
  return {
    ok: true,
    manifest: {
      version: 1,
      threadId: obj['threadId'],
      cells,
      runs: obj['runs'],
      resetAt: obj['resetAt'],
      createdAt: obj['createdAt'],
    },
  }
}

/** The persisted form: the manifest plus its schema marker. */
export function serializeNotebookSession(manifest: NotebookSessionManifest): string {
  return JSON.stringify({ schema: NOTEBOOK_SCHEMA, ...manifest })
}

export type NotebookSessionRecord =
  | { ok: true; manifest: NotebookSessionManifest }
  | { ok: false; refused: 'over-cell-cap' | 'over-state-bytes' }

/**
 * Record one run on the session (immutable): upsert the cell record, bump
 * the counters, and refuse past the cell/state caps so persistence can
 * never grow unbounded within a session.
 */
export function recordNotebookRun(
  manifest: NotebookSessionManifest,
  cellId: string,
  language: string | null,
  verdict: NotebookRunOutcome,
  nowMs: number
): NotebookSessionRecord {
  const existing = manifest.cells.find((c) => c.cellId === cellId)
  let cells: NotebookCellRecord[]
  if (existing === undefined) {
    if (manifest.cells.length >= NOTEBOOK_CELLS_MAX) return { ok: false, refused: 'over-cell-cap' }
    cells = [
      ...manifest.cells,
      { cellId, language, runs: 1, lastVerdict: verdict, updatedAt: nowMs },
    ]
  } else {
    cells = manifest.cells.map((c) =>
      c.cellId === cellId
        ? { ...c, language, runs: c.runs + 1, lastVerdict: verdict, updatedAt: nowMs }
        : c
    )
  }
  const next: NotebookSessionManifest = { ...manifest, cells, runs: manifest.runs + 1 }
  if (serializeNotebookSession(next).length > NOTEBOOK_STATE_BYTES_MAX) {
    return { ok: false, refused: 'over-state-bytes' }
  }
  return { ok: true, manifest: next }
}

/**
 * The reset affordance: cell records clear (the kernel state is dropped by
 * the runner seam — a fresh Worker), the run counter resets, and resetAt
 * stamps when it happened so the UI can label the session honestly.
 */
export function resetNotebookSession(
  manifest: NotebookSessionManifest,
  nowMs: number
): NotebookSessionManifest {
  return { ...manifest, cells: [], runs: 0, resetAt: nowMs }
}
