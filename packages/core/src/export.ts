/**
 * M61 (milestones/M61.md) — Export v2: the pure document builders.
 *
 *   "Markdown with front matter (date, source URL, model label if visible),
 *    stable heading levels."
 *   "HTML with embedded CSS and syntax highlighting; print stylesheet for
 *    PDF."
 *   "JSON conforming to a versioned schema for re-import (M108)."
 *   "Streamed generation for 1000+ turns without freezing."
 *   "Exports contain 100% of selected turns."
 *
 * Zero-dependency and DOM-free, like every @vexel/core module: the caller
 * (the extension's export panel) assembles `ExportSourceTurn`s from the
 * adapter's M49 response model plus the per-turn attachments, and the
 * builders here produce the three formats. The versioned JSON
 * (`vexel.export/v1`) is the re-import contract M108 builds on —
 * `parseExportJson` fails closed on unknown schemas, wrong shapes or
 * truncated input instead of trusting the payload.
 *
 * Streaming is the primitive, not a wrapper: `exportChunks` yields
 * bounded segments (a header chunk, then per-turn chunks, then a footer)
 * whose concatenation is byte-identical to the `serializeExport*` whole —
 * the serializers ARE the chunk joins — so the panel can download a
 * 1000-turn thread without building one giant string in one step, and the
 * format correctness is testable by concatenation.
 *
 * Syntax highlighting stays a seam: `@vexel/core` cannot depend on the
 * extension's tokenizer, so `serializeExportHtml` takes an optional
 * `highlight(code, lang)` callback (the extension passes its M52
 * tokenizer's HTML); its output is embedded verbatim as trusted
 * extension-owned markup — everything else is escaped.
 */
import { fence } from './fence.ts'

/** The versioned re-import schema tag (M61; M108 builds on this). */
export const EXPORT_SCHEMA = 'vexel.export/v1'

export interface ExportBlock {
  kind: 'text' | 'heading' | 'code' | 'table' | 'list' | 'citation'
  text: string
  /** Heading level 1–6 (heading blocks). */
  level?: number
  /** Language tag (code blocks). */
  language?: string | null
  /** Citation target (citation blocks). */
  href?: string | null
}

export interface ExportSourceTurn {
  prompt?: string | null
  blocks?: readonly ExportBlock[]
  attachments?: readonly string[]
}

export interface ExportMeta {
  /** ISO-8601 export timestamp. */
  exportedAt: string
  /** The page URL the thread came from, when known. */
  sourceUrl?: string | null
  /** The model label if the page exposes one, else null. */
  modelLabel?: string | null
}

export interface ExportSourceModel {
  meta: ExportMeta
  turns: readonly ExportSourceTurn[]
}

/** One turn of the export document: stable id, prompt, answer, attachments. */
export interface ExportTurn {
  id: string
  prompt: string | null
  blocks: readonly ExportBlock[]
  attachments: readonly string[]
}

export interface ExportDocument {
  schema: string
  meta: ExportMeta
  turns: readonly ExportTurn[]
}

export interface ExportOptions {
  /** Default true. */
  includeCode?: boolean
  /** Default true. */
  includeCitations?: boolean
  /** Default true. */
  includeAttachments?: boolean
  /** The `ExportTurn.id`s to keep, in thread order; null = every turn. */
  selectedTurnIds?: readonly string[] | null
}

export interface ExportFormatOptions {
  /** Turns per streamed chunk (default 200). */
  turnsPerChunk?: number
  /** The trusted HTML highlighter seam (code, language) → HTML. */
  highlight?: (code: string, lang: string | null) => string
}

export type ExportFormat = 'markdown' | 'html' | 'json'

function turnId(ordinal: number): string {
  // Same stable-id scheme as the M60 thread model, so rail selections and
  // export selections name the same turns.
  return 'vexel-turn-' + String(ordinal)
}

/**
 * Build the export document: select turns (100% of the selected ones, in
 * thread order, nothing dropped), assign the stable ids, and apply the
 * include/exclude options to blocks and attachments.
 */
export function buildExportDocument(
  model: ExportSourceModel,
  options: ExportOptions = {}
): ExportDocument {
  const includeCode = options.includeCode !== false
  const includeCitations = options.includeCitations !== false
  const includeAttachments = options.includeAttachments !== false
  const selected = options.selectedTurnIds ?? null
  const wanted = selected ? new Set(selected) : null
  const turns: ExportTurn[] = []
  for (let i = 0; i < model.turns.length; i++) {
    const id = turnId(i)
    if (wanted && !wanted.has(id)) continue
    const source = model.turns[i]
    const blocks = (source.blocks ?? []).filter((block) => {
      if (block.kind === 'code') return includeCode
      if (block.kind === 'citation') return includeCitations
      return true
    })
    turns.push({
      id,
      prompt: source.prompt ?? null,
      blocks,
      attachments: includeAttachments ? [...(source.attachments ?? [])] : [],
    })
  }
  return {
    schema: EXPORT_SCHEMA,
    meta: { ...model.meta },
    turns,
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Answer headings are demoted below the document's own structure. */
function demotedHeadingLevel(level: number | undefined): number {
  return Math.min(6, Math.max(1, (level ?? 2) + 3))
}

function markdownBlock(block: ExportBlock): string {
  if (block.kind === 'heading') {
    return '#'.repeat(demotedHeadingLevel(block.level)) + ' ' + block.text
  }
  if (block.kind === 'code') {
    const lang = block.language ?? ''
    return fence(block.text, lang)
  }
  if (block.kind === 'list') {
    return block.text
      .split('\n')
      .map((line) => '- ' + line)
      .join('\n')
  }
  if (block.kind === 'citation') {
    return '- [' + block.text + '](' + (block.href ?? '') + ')'
  }
  return block.text
}

function markdownTurn(turn: ExportTurn, index: number): string {
  const lines: string[] = ['## Turn ' + String(index + 1), '', '### Prompt', '']
  if (turn.attachments.length > 0) {
    lines.push('> Attachments: ' + turn.attachments.map((a) => '`' + a + '`').join(', '), '')
  }
  if (turn.prompt) lines.push(turn.prompt, '')
  lines.push('### Answer', '')
  for (const block of turn.blocks) lines.push(markdownBlock(block), '')
  // Every turn segment ends with a blank line, so chunk concatenation and
  // within-chunk joins produce byte-identical output.
  return lines.join('\n') + '\n'
}

function markdownFrontMatter(doc: ExportDocument): string {
  const lines = ['---', 'exported: ' + doc.meta.exportedAt]
  if (doc.meta.sourceUrl) lines.push('source: ' + doc.meta.sourceUrl)
  if (doc.meta.modelLabel) lines.push('model: ' + doc.meta.modelLabel)
  lines.push('schema: ' + EXPORT_SCHEMA, '---', '', '')
  return lines.join('\n')
}

function htmlBlock(block: ExportBlock, highlight: ExportFormatOptions['highlight']): string {
  if (block.kind === 'heading') {
    const level = demotedHeadingLevel(block.level)
    return '<h' + String(level) + '>' + escapeHtml(block.text) + '</h' + String(level) + '>'
  }
  if (block.kind === 'code') {
    const lang = block.language ?? null
    const langClass = lang ? ' class="language-' + escapeHtml(lang) + '"' : ''
    const body = highlight ? highlight(block.text, lang) : escapeHtml(block.text)
    return '<pre><code' + langClass + '>' + body + '</code></pre>'
  }
  if (block.kind === 'list') {
    const items = block.text
      .split('\n')
      .map((line) => '<li>' + escapeHtml(line) + '</li>')
      .join('')
    return '<ul>' + items + '</ul>'
  }
  if (block.kind === 'citation') {
    return (
      '<ul><li><a href="' +
      escapeHtml(block.href ?? '') +
      '">' +
      escapeHtml(block.text) +
      '</a></li></ul>'
    )
  }
  return '<p>' + escapeHtml(block.text) + '</p>'
}

function htmlTurn(
  turn: ExportTurn,
  index: number,
  highlight: ExportFormatOptions['highlight']
): string {
  const parts: string[] = ['<section class="turn" id="' + turn.id + '">']
  parts.push('<h2>Turn ' + String(index + 1) + '</h2>')
  if (turn.prompt) {
    parts.push('<div class="prompt">' + escapeHtml(turn.prompt) + '</div>')
  }
  if (turn.attachments.length > 0) {
    const chips = turn.attachments
      .map((a) => '<span class="attachment">' + escapeHtml(a) + '</span>')
      .join('')
    parts.push('<div class="attachments">' + chips + '</div>')
  }
  parts.push('<div class="answer">')
  for (const block of turn.blocks) parts.push(htmlBlock(block, highlight))
  parts.push('</div>', '</section>')
  // Every turn segment ends with a newline (uniform chunk concatenation).
  return parts.join('\n') + '\n'
}

/**
 * The offline stylesheet: everything embedded, plus the print stylesheet
 * the PDF path rides ("HTML opens offline and prints cleanly").
 */
function htmlHead(doc: ExportDocument): string {
  const title = 'Vexel thread export — ' + doc.meta.exportedAt
  const css = [
    ':root { color-scheme: light; }',
    'body { margin: 0 auto; max-width: 52rem; padding: 2rem 1rem; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #202124; background: #ffffff; }',
    '.meta { font-size: 12px; color: #5f6368; border-bottom: 1px solid #e0e0e0; padding-bottom: 0.75rem; margin-bottom: 1.5rem; }',
    '.turn { margin: 0 0 2rem; }',
    '.turn > h2 { font-size: 1.05rem; color: #5f6368; border-bottom: 1px solid #f1f3f4; padding-bottom: 0.25rem; }',
    '.prompt { background: #f1f3f4; border-radius: 8px; padding: 0.6rem 0.9rem; margin-bottom: 0.9rem; white-space: pre-wrap; }',
    '.attachments { margin: 0.5rem 0; }',
    '.attachment { display: inline-block; background: #e8f0fe; color: #1967d2; border-radius: 999px; padding: 0.1rem 0.6rem; margin: 0 0.25rem 0.25rem 0; font-size: 12px; }',
    '.answer pre { background: #f8f9fa; border: 1px solid #e0e0e0; border-radius: 8px; padding: 0.75rem 1rem; overflow-x: auto; font-size: 13px; }',
    '.answer code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }',
    '.answer ul { margin: 0.4rem 0; padding-left: 1.4rem; }',
    'a { color: #1a73e8; }',
    '@media print {',
    '  body { max-width: none; padding: 0; margin: 1.5cm; }',
    '  .turn { break-inside: avoid-page; }',
    '  .answer pre { border: none; background: #ffffff; }',
    '  a { color: inherit; }',
    '}',
  ].join('\n')
  return (
    [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>' + escapeHtml(title) + '</title>',
      '<style>',
      css,
      '</style>',
      '</head>',
      '<body>',
      '<main class="vexel-export">',
      '<header class="meta">Exported ' +
        escapeHtml(doc.meta.exportedAt) +
        (doc.meta.sourceUrl ? ' · ' + escapeHtml(doc.meta.sourceUrl) : '') +
        (doc.meta.modelLabel ? ' · ' + escapeHtml(doc.meta.modelLabel) : '') +
        '</header>',
    ].join('\n') + '\n'
  )
}

function jsonHeader(doc: ExportDocument): string {
  // The header is the JSON of { schema, meta } minus its closing brace,
  // extended with the turns array — deterministic and parse-safe.
  const head = JSON.stringify({ schema: doc.schema, meta: doc.meta }, null, 2)
  return head.slice(0, -1) + ',\n  "turns": ['
}

function jsonTurn(turn: ExportTurn, first: boolean): string {
  const body = JSON.stringify(turn, null, 2).replace(/\n/g, '\n    ')
  return (first ? '' : ',\n') + '    ' + body
}

/**
 * Streamed generation: a header chunk, then `turnsPerChunk` turns per
 * chunk, then the footer. The concatenation is byte-identical to the
 * `serializeExport*` whole (the serializers delegate here), so the export
 * panel can download 1000+ turns without freezing on one giant string.
 */
export function* exportChunks(
  doc: ExportDocument,
  format: ExportFormat,
  options: ExportFormatOptions = {}
): Generator<string> {
  const perChunk = Math.max(1, options.turnsPerChunk ?? 200)
  if (format === 'markdown') {
    yield markdownFrontMatter(doc)
    for (let i = 0; i < doc.turns.length; i += perChunk) {
      const slice = doc.turns.slice(i, i + perChunk)
      yield slice.map((turn, j) => markdownTurn(turn, i + j)).join('')
    }
    return
  }
  if (format === 'html') {
    yield htmlHead(doc)
    for (let i = 0; i < doc.turns.length; i += perChunk) {
      const slice = doc.turns.slice(i, i + perChunk)
      yield slice.map((turn, j) => htmlTurn(turn, i + j, options.highlight)).join('')
    }
    yield '</main>\n</body>\n</html>'
    return
  }
  yield jsonHeader(doc)
  for (let i = 0; i < doc.turns.length; i += perChunk) {
    const slice = doc.turns.slice(i, i + perChunk)
    yield slice.map((turn, j) => jsonTurn(turn, i + j === 0)).join('')
  }
  yield '\n  ]\n}'
}

/** Markdown with YAML front matter (date, source URL, model label, schema). */
export function serializeExportMarkdown(
  doc: ExportDocument,
  options: ExportFormatOptions = {}
): string {
  return [...exportChunks(doc, 'markdown', options)].join('')
}

/** Self-contained offline HTML with embedded CSS and the print stylesheet. */
export function serializeExportHtml(
  doc: ExportDocument,
  options: ExportFormatOptions = {}
): string {
  return [...exportChunks(doc, 'html', options)].join('')
}

/** The versioned JSON document (deterministic byte order). */
export function serializeExportJson(
  doc: ExportDocument,
  options: ExportFormatOptions = {}
): string {
  return [...exportChunks(doc, 'json', options)].join('')
}

export type ExportParseResult = { ok: true; doc: ExportDocument } | { ok: false; reason: string }

function isExportBlock(value: unknown): value is ExportBlock {
  if (typeof value !== 'object' || value === null) return false
  const block = value as ExportBlock
  if (
    block.kind !== 'text' &&
    block.kind !== 'heading' &&
    block.kind !== 'code' &&
    block.kind !== 'table' &&
    block.kind !== 'list' &&
    block.kind !== 'citation'
  ) {
    return false
  }
  return typeof block.text === 'string'
}

function isExportTurn(value: unknown): value is ExportTurn {
  if (typeof value !== 'object' || value === null) return false
  const turn = value as ExportTurn
  if (typeof turn.id !== 'string' || turn.id.length === 0) return false
  if (turn.prompt !== null && typeof turn.prompt !== 'string') return false
  if (!Array.isArray(turn.blocks) || !turn.blocks.every(isExportBlock)) return false
  if (!Array.isArray(turn.attachments) || !turn.attachments.every((a) => typeof a === 'string')) {
    return false
  }
  return true
}

function isExportMeta(value: unknown): value is ExportMeta {
  if (typeof value !== 'object' || value === null) return false
  const meta = value as ExportMeta
  return typeof meta.exportedAt === 'string'
}

/**
 * The M108 re-import seam: parse and validate the versioned schema.
 * Fails closed — unknown schema tags, wrong shapes and truncated JSON all
 * return `{ ok: false, reason }`, never a partially-trusted document.
 */
export function parseExportJson(text: string): ExportParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, reason: 'not an object' }
  const doc = parsed as Partial<ExportDocument>
  if (doc.schema !== EXPORT_SCHEMA)
    return { ok: false, reason: 'unknown schema: ' + String(doc.schema) }
  if (!isExportMeta(doc.meta)) return { ok: false, reason: 'invalid meta' }
  if (!Array.isArray(doc.turns) || !doc.turns.every(isExportTurn)) {
    return { ok: false, reason: 'invalid turns' }
  }
  return {
    ok: true,
    doc: { schema: doc.schema, meta: doc.meta as ExportMeta, turns: doc.turns as ExportTurn[] },
  }
}
