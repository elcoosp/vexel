/**
 * M61 (milestones/M61.md) — Export v2: the pure render pipeline.
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Markdown with front matter (date, source URL, model label if
 *     visible), stable heading levels."
 *   - "HTML with embedded CSS and syntax highlighting; print stylesheet
 *     for PDF."
 *   - "JSON conforming to a versioned schema for re-import (M108)."
 *   - "Secret scan pass and redaction option" — enforced by the CALLER
 *     (the export dialog runs the M18 `decideOutboundScan` over the
 *     rendered document before it leaves the page; this module never
 *     decides egress).
 *   - "Streamed generation for 1000+ turns without freezing."
 *
 * Acceptance criteria pinned here (quoted verbatim): "Exports contain
 * 100% of selected turns." / "HTML opens offline and prints cleanly." /
 * "JSON round-trips in M108 tests."
 *
 * The pre-M61 export (`thread-tools.ts` `buildCleanThreadMarkdown`) was
 * one Markdown dump of the whole thread from a DOM clone. V2 renders from
 * the M49 ResponseModel data instead of the DOM (the M60/M61 selection
 * lists ride the M59 index for detached turns), supports three formats,
 * per-turn selection and include/exclude options, and streams per-turn
 * chunks — `iterExportChunks` yields one chunk per turn so a 1000-turn
 * thread never builds one giant string in a single synchronous step
 * (the M61 bench pins 1000 turns < 2 s).
 *
 * Dependency discipline: the renderer imports NOTHING (not even
 * @vexel/core) — the collision-safe fence rule is reimplemented here over
 * the same invariant (the fence must outgrow any backtick run inside the
 * code), and syntax highlighting arrives through the injected
 * `highlightCode` seam so the 42-grammar registry (a lazy highlight-chunk
 * module) never couples into the export surface. Zero network egress: the
 * module is pure string work.
 */
import type { ResponseBlock } from '../../adapters/response-model.ts'

export type ExportFormat = 'markdown' | 'html' | 'json'

/** The versioned JSON schema marker (M108 re-import reads it first). */
export const EXPORT_SCHEMA_VERSION = 'vexel.export.v1'

/** One selected turn for export (plain data — no DOM handles). */
export interface ExportTurn {
  /** 0-based turn ordinal in document order (the M59 index contract). */
  ordinal: number
  /** The prompt text (null when the turn never resolved one). */
  prompt: string | null
  /** The turn's answer blocks in order (the M49 model). */
  blocks: readonly ResponseBlock[]
  /** Attachment names listed on the prompt (the M0 extraction). */
  attachments: readonly string[]
  /** Whether the turn completed streaming before export. */
  complete: boolean
}

export interface ExportMeta {
  /** ISO timestamp of the export. */
  exportedAt: string
  /** The page URL the thread came from. */
  sourceUrl: string
  /** The model label when the page exposes one; null otherwise. */
  modelLabel: string | null
  /** Total turns in the thread (selected ones may be fewer). */
  turnCount: number
}

/**
 * The injected highlight seam: return the HTML for one code block with
 * `tok-*` spans (the M52 tokenizer's kind vocabulary), or undefined to let
 * the renderer fall back to escaped plain text (still valid, still
 * offline) — the dialog's lazy tokenizer answers undefined for languages
 * outside the exact/alias tiers.
 */
export type HighlightCode = (code: string, lang: string) => string | undefined

export interface ExportOptions {
  format: ExportFormat
  /** Selected ordinals (rendered in document order, deduped) or 'all'. */
  selectedTurns: readonly number[] | 'all'
  includeCode: boolean
  includeAttachments: boolean
  includeCitations: boolean
  /**
   * M93: the prompt transform the caller wires for the session-mode guard
   * ("Guard against mode text leaking into exports unless chosen") — the
   * dialog passes `stripModePreface` while the include switch is off. A
   * prompt that transforms to whitespace exports as null (no phantom
   * prompt line); prompts are otherwise never rewritten.
   */
  promptTransform?: (prompt: string) => string
  /** Optional M52 highlighter (HTML only; see HighlightCode). */
  highlightCode?: HighlightCode
}

// ---------------------------------------------------------------------------
// Selection + per-option filtering ("Exports contain 100% of selected
// turns" — the selection functions are the single source of that contract).
// ---------------------------------------------------------------------------

/**
 * Resolve the selection: 'all' keeps every turn; an ordinal list keeps the
 * listed turns in DOCUMENT order, deduped, ignoring unknown ordinals.
 */
export function selectExportTurns(
  turns: readonly ExportTurn[],
  selection: readonly number[] | 'all'
): ExportTurn[] {
  if (selection === 'all') return [...turns]
  const wanted = new Set(selection)
  return turns.filter((turn) => wanted.has(turn.ordinal))
}

/**
 * Apply the include/exclude options to one turn's blocks and attachments.
 * Code and citation blocks drop out of every format; attachments drop
 * when the option is off (the JSON re-import must not carry what the user
 * excluded). The M93 promptTransform rides here so every format (and the
 * streamed iterator below, which funnels through prepareTurns) strips the
 * session-mode preface consistently.
 */
export function filterExportBlocks(turn: ExportTurn, options: ExportOptions): ExportTurn {
  const blocks = turn.blocks.filter((block) => {
    if (block.kind === 'code' && !options.includeCode) return false
    if (block.kind === 'citation' && !options.includeCitations) return false
    return true
  })
  const attachments = options.includeAttachments ? turn.attachments : []
  let prompt = turn.prompt
  if (options.promptTransform && prompt !== null) {
    const transformed = options.promptTransform(prompt)
    prompt = transformed.trim() === '' ? null : transformed
  }
  return { ...turn, blocks, attachments, prompt }
}

function prepareTurns(turns: readonly ExportTurn[], options: ExportOptions): ExportTurn[] {
  // The selection is honored HERE (not just by the caller): every render
  // path — the streamed iterator included — renders exactly the selected
  // ordinals, in document order, with the include/exclude options applied
  // ("Exports contain 100% of selected turns").
  return selectExportTurns(turns, options.selectedTurns).map((turn) =>
    filterExportBlocks(turn, options)
  )
}

// ---------------------------------------------------------------------------
// Shared helpers (dependency-free: the fence rule and HTML escaping live
// here so @vexel/core and the highlight chunk stay out of the export path).
// ---------------------------------------------------------------------------

/** The BUG-13 fence rule: outgrow any backtick run inside the code. */
function fenceFor(code: string): string {
  let longest = 0
  let run = 0
  for (const ch of code) {
    if (ch === '`') {
      run += 1
      if (run > longest) longest = run
    } else {
      run = 0
    }
  }
  return '`'.repeat(Math.max(3, longest + 1))
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const FRONT_MATTER_ORDER = ['exported', 'source', 'model', 'turns'] as const

function frontMatterLines(meta: ExportMeta): string[] {
  const lines: string[] = ['---']
  const values: Record<string, string> = {
    exported: meta.exportedAt,
    source: meta.sourceUrl,
    model: meta.modelLabel ?? '',
    turns: String(meta.turnCount),
  }
  for (const key of FRONT_MATTER_ORDER) {
    if (key === 'model' && meta.modelLabel === null) continue
    lines.push(key + ': ' + values[key])
  }
  lines.push('---')
  return lines
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

function blockToMarkdown(block: ResponseBlock): string {
  switch (block.kind) {
    case 'heading': {
      // Stable heading levels: prompts render `##`, so answer headings
      // demote by one and never shallower than `###`.
      const level = Math.min(6, Math.max(2, (block.level ?? 2) + 1))
      return '\n' + '#'.repeat(level) + ' ' + collapse(block.text) + '\n'
    }
    case 'code': {
      const lang = block.language ?? ''
      const fence = fenceFor(block.text)
      return '\n' + fence + lang + '\n' + block.text.replace(/\n$/, '') + '\n' + fence + '\n'
    }
    case 'citation':
      return '- [' + collapse(block.text) + '](' + (block.href ?? '') + ')'
    case 'list':
      return block.text
        .split('\n')
        .map((line) => (line.trim() ? '- ' + line.trim() : ''))
        .join('\n')
    case 'table':
      return block.text
    default:
      return collapse(block.text)
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function markdownHeaderChunk(meta: ExportMeta): string {
  return frontMatterLines(meta).join('\n') + '\n'
}

function markdownTurnChunk(turn: ExportTurn, index: number): string {
  const parts: string[] = []
  const label = turn.prompt ? collapse(turn.prompt) : '(no prompt captured)'
  parts.push('\n---\n\n## Prompt ' + String(index + 1) + ' — ' + label + '\n')
  if (turn.attachments.length > 0) {
    parts.push('> Attachments: ' + turn.attachments.map((a) => '`' + a + '`').join(', ') + '\n')
  }
  for (const block of turn.blocks) parts.push(blockToMarkdown(block))
  return parts.join('\n') + '\n'
}

function renderMarkdown(
  turns: readonly ExportTurn[],
  meta: ExportMeta,
  options: ExportOptions
): string {
  const prepared = prepareTurns(turns, options)
  return (
    markdownHeaderChunk(meta) +
    prepared.map((turn, index) => markdownTurnChunk(turn, index)).join('')
  )
}

// ---------------------------------------------------------------------------
// HTML (embedded CSS + print stylesheet; zero external resources)
// ---------------------------------------------------------------------------

const HTML_CSS = [
  ':root { color-scheme: light; }',
  'body { margin: 0; background: #ffffff; color: #202124; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; }',
  '.thread { max-width: 46rem; margin: 0 auto; padding: 2rem 1.25rem; }',
  '.meta { font-size: 12px; color: #5f6368; border-bottom: 1px solid #e0e0e0; padding-bottom: 1rem; }',
  '.meta a { color: #1a73e8; text-decoration: none; }',
  '.turn { border-bottom: 1px solid #ececec; padding: 1.25rem 0; }',
  '.turn h2 { font-size: 15px; color: #202124; margin: 0 0 0.75rem; }',
  '.attachments { font-size: 12px; color: #5f6368; }',
  'code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }',
  'p code { background: #f1f3f4; border-radius: 4px; padding: 0.1em 0.3em; }',
  'pre { background: #f8f9fa; border: 1px solid #e0e0e0; border-radius: 8px; overflow-x: auto; padding: 0.85rem 1rem; }',
  'pre code { background: transparent; padding: 0; }',
  '.tok-keyword { color: #a626a4; }',
  '.tok-string { color: #50a14f; }',
  '.tok-number { color: #b76b01; }',
  '.tok-function { color: #4078f2; }',
  '.tok-type { color: #c18401; }',
  '.tok-decorator { color: #986801; }',
  '.tok-comment { color: #9aa0a6; font-style: italic; }',
  'blockquote { margin: 0.5rem 0; padding: 0.25rem 0.9rem; border-inline-start: 3px solid #e0e0e0; color: #5f6368; }',
  // The M61 print stylesheet: the PDF path prints cleanly — no chrome.
  '@media print {',
  '  body { color: #000; font-size: 12px; }',
  '  .thread { max-width: none; padding: 0; }',
  '  .turn { break-inside: avoid-page; border-bottom: 1px solid #ccc; }',
  '  pre { border-color: #ccc; background: #fff; }',
  '  a { color: inherit; }',
  '}',
].join('\n')

function htmlHeaderChunk(meta: ExportMeta): string {
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>Vexel thread export</title>\n<style>\n' +
    HTML_CSS +
    '\n</style>\n</head>\n<body>\n<main class="thread">\n' +
    '<p class="meta">Exported ' +
    escapeHtml(meta.exportedAt) +
    ' · ' +
    String(meta.turnCount) +
    ' turns · source: <a href="' +
    escapeHtml(meta.sourceUrl) +
    '">original thread</a>' +
    (meta.modelLabel ? ' · ' + escapeHtml(meta.modelLabel) : '') +
    '</p>\n'
  )
}

function codeToHtml(block: ResponseBlock, highlight: HighlightCode | undefined): string {
  const lang = block.language ?? ''
  const body = highlight ? highlight(block.text, lang) : escapeHtml(block.text.replace(/\n$/, ''))
  return (
    '<pre><code' +
    (lang ? ' data-lang="' + escapeHtml(lang) + '"' : '') +
    '>' +
    body +
    '</code></pre>'
  )
}

function blockToHtml(block: ResponseBlock, highlight: HighlightCode | undefined): string {
  switch (block.kind) {
    case 'heading': {
      const level = Math.min(6, Math.max(3, (block.level ?? 2) + 1))
      return (
        '<h' + String(level) + '>' + escapeHtml(collapse(block.text)) + '</h' + String(level) + '>'
      )
    }
    case 'code':
      return codeToHtml(block, highlight)
    case 'citation':
      return (
        '<p><a href="' +
        escapeHtml(block.href ?? '') +
        '">' +
        escapeHtml(collapse(block.text)) +
        '</a></p>'
      )
    case 'list':
      return (
        '<ul>' +
        block.text
          .split('\n')
          .filter((line) => line.trim())
          .map((line) => '<li>' + escapeHtml(line.trim()) + '</li>')
          .join('') +
        '</ul>'
      )
    case 'table':
      return '<pre><code>' + escapeHtml(block.text) + '</code></pre>'
    default:
      return '<p>' + escapeHtml(collapse(block.text)) + '</p>'
  }
}

function htmlTurnChunk(
  turn: ExportTurn,
  index: number,
  highlight: HighlightCode | undefined
): string {
  const label = turn.prompt ? collapse(turn.prompt) : '(no prompt captured)'
  const parts: string[] = []
  parts.push(
    '<section class="turn">\n<h2>Prompt ' +
      String(index + 1) +
      ' — ' +
      escapeHtml(label) +
      '</h2>\n'
  )
  if (turn.attachments.length > 0) {
    parts.push(
      '<p class="attachments">Attachments: ' +
        turn.attachments.map((a) => '<code>' + escapeHtml(a) + '</code>').join(', ') +
        '</p>\n'
    )
  }
  for (const block of turn.blocks) parts.push(blockToHtml(block, highlight) + '\n')
  parts.push('</section>\n')
  return parts.join('')
}

function renderHtml(
  turns: readonly ExportTurn[],
  meta: ExportMeta,
  options: ExportOptions
): string {
  const prepared = prepareTurns(turns, options)
  return (
    htmlHeaderChunk(meta) +
    prepared.map((turn, index) => htmlTurnChunk(turn, index, options.highlightCode)).join('') +
    '</main>\n</body>\n</html>\n'
  )
}

// ---------------------------------------------------------------------------
// JSON (the versioned re-import schema; deterministic key order)
// ---------------------------------------------------------------------------

function renderJson(
  turns: readonly ExportTurn[],
  meta: ExportMeta,
  options: ExportOptions
): string {
  const prepared = prepareTurns(turns, options)
  return (
    '{"schema":"' +
    EXPORT_SCHEMA_VERSION +
    '","meta":' +
    JSON.stringify(meta) +
    ',"turns":[' +
    prepared.map((turn) => JSON.stringify(turn)).join(',') +
    ']}\n'
  )
}

// ---------------------------------------------------------------------------
// The streaming seam ("Streamed generation for 1000+ turns without
// freezing") and the single-string convenience over it.
// ---------------------------------------------------------------------------

/**
 * Stream the document: one header chunk, one chunk per turn (never a
 * giant concat), one footer chunk. The export dialog feeds the chunks to
 * a Blob progressively so the UI stays responsive on 1000-turn threads.
 */
export function* iterExportChunks(
  turns: readonly ExportTurn[],
  meta: ExportMeta,
  options: ExportOptions
): Generator<string> {
  const prepared = prepareTurns(turns, options)
  if (options.format === 'markdown') {
    yield markdownHeaderChunk(meta)
    for (let i = 0; i < prepared.length; i++) yield markdownTurnChunk(prepared[i]!, i)
    yield ''
    return
  }
  if (options.format === 'html') {
    yield htmlHeaderChunk(meta)
    for (let i = 0; i < prepared.length; i++) {
      yield htmlTurnChunk(prepared[i]!, i, options.highlightCode)
    }
    yield '</main>\n</body>\n</html>\n'
    return
  }
  // JSON: the array head/foot ride the header/footer chunks; every turn is
  // its own serialized chunk (the M108 re-import parses the whole doc).
  const preparedMeta = JSON.stringify(meta)
  yield '{"schema":"' + EXPORT_SCHEMA_VERSION + '","meta":' + preparedMeta + ',"turns":['
  for (let i = 0; i < prepared.length; i++) {
    yield (i > 0 ? ',' : '') + JSON.stringify(prepared[i]!)
  }
  yield ']}\n'
}

/** Render the whole document (the streamed join — one contract, two shapes). */
export function renderExport(
  turns: readonly ExportTurn[],
  meta: ExportMeta,
  options: ExportOptions
): string {
  return [...iterExportChunks(turns, meta, options)].join('')
}

export const renderExportMarkdown = renderMarkdown
export const renderExportHtml = renderHtml
export const renderExportJson = renderJson
