/**
 * core/context-format — selectable attachment formats and the collision
 * -safe fence (M47).
 *
 * M47 (milestones/M47.md): "Offer selectable attachment formats (markdown
 * fences, XML-tagged, plain, with/without line numbers) with
 * collision-safe fences and clear truncation markers." It addresses
 * BUG-13: "fixed 3/4-backtick fences corrupt files that contain fences;
 * format choice affects model comprehension" — the markdown format here
 * wraps every payload with the collision-safe core `fence()`
 * (packages/core/src/fence.ts), whose opening run is longer than any
 * backtick run inside the content, and the M43 planner renders its file
 * blocks through this module (the fixed 4-backtick `fenceBlock` in
 * context-engine.ts was exactly the BUG-13 pattern).
 *
 * Acceptance criteria driven (milestones/M47.md):
 *   "Files with nested fences round-trip." — `fence()`/`unfence()`
 *     round-trip every input; the planner test pins it end to end.
 *   "All formats pass a validity test." — per-format structural validity
 *     via {@link validateFormattedAttachment} (markdown: adaptive run +
 *     round-trip; xml: CDATA escape fixed point; plain: banner header).
 *   "Marker text localized only in UI, never in payload." — the payload
 *     marker is the fixed English spec `[… N lines omitted …]`, a pure
 *     function of the omitted count; no locale input exists here.
 *
 * Scope: "Line-number option and path headers; stable ordering" (the
 * multi-file render preserves the caller's planner-ranked order); the
 * per-attachment override is the `format`/`lineNumbers` options — the
 * persisted extension setting lands with the attachment-surface
 * milestone that consumes this seam (the M47 default is recorded in
 * docs/adr/0029-context-attachment-formats.md).
 *
 * No `node:` imports, no DOM — the same module runs in the bridge, the
 * extension and tests/benches.
 */

import { fence, maxBacktickRun, unfence } from './fence.ts'

/** Re-exported for consumers checking fence collisions themselves. */
export { maxBacktickRun, unfence }

/** The three plan formats (M47 risk mitigation: "keep three formats"). */
export type ContextFormat = 'markdown' | 'xml' | 'plain'

/** The plan's marker prefix — payload-fixed English, never localized. */
export const CONTEXT_MARKER_PREFIX = '[… '
/** The plan's marker suffix. */
export const CONTEXT_MARKER_SUFFIX = ' lines omitted …]'

/**
 * M47 truncation marker spec: "`[… N lines omitted …]`" — a stable
 * payload constant, not a UI string.
 */
export function lineOmissionMarker(omittedLines: number): string {
  return CONTEXT_MARKER_PREFIX + String(omittedLines) + CONTEXT_MARKER_SUFFIX
}

/** CDATA terminator, escaped per the XML `]]]]><![CDATA[>` idiom. */
const CDATA_CLOSE = ']]>'
const CDATA_ESCAPE = ']]]]><![CDATA[>'

/** Escape a body for safe embedding inside a CDATA section. */
export function escapeCdata(body: string): string {
  return body.split(CDATA_CLOSE).join(CDATA_ESCAPE)
}

/** Inverse of {@link escapeCdata}. */
export function unescapeCdata(escaped: string): string {
  return escaped.split(CDATA_ESCAPE).join(CDATA_CLOSE)
}

/** XML attribute escaping for the path header. */
function escapeXmlAttribute(path: string): string {
  return path
    .split('&')
    .join('&amp;')
    .split('"')
    .join('&quot;')
    .split('<')
    .join('&lt;')
    .split('>')
    .join('&gt;')
}

/**
 * The markdown file block: the `#### File:` path header over the
 * collision-safe fenced body (BUG-13: the run adapts to the content).
 */
export function renderMarkdownBlock(body: string, lang = ''): string {
  return fence(body, lang)
}

/** The xml file block: a `<file path>` wrapper with CDATA-safe escaping. */
export function renderXmlBlock(relPath: string, body: string): string {
  return (
    '<file path="' +
    escapeXmlAttribute(relPath) +
    '">\n<![CDATA[\n' +
    escapeCdata(body) +
    '\n]]>\n</file>'
  )
}

/** The plain file block: a `==== path ====` banner over the raw body. */
export function renderPlainBlock(relPath: string, body: string): string {
  return '==== ' + relPath + ' ====\n' + body
}

/** Recover the body from an xml block; null when the block is not one. */
export function extractXmlBody(block: string): string | null {
  const m = /^<file path="[^"]*">\n<!\[CDATA\[\n([\s\S]*)\n\]\]>\n<\/file>$/.exec(block)
  if (!m) return null
  return unescapeCdata(m[1] ?? '')
}

/** Recover the body from a plain block; null when the banner is missing. */
export function extractPlainBody(block: string): string | null {
  const nl = block.indexOf('\n')
  if (nl === -1 || !block.startsWith('==== ') || !block.slice(0, nl).endsWith(' ====')) {
    return null
  }
  return block.slice(nl + 1)
}

/**
 * Gutter every line (`N | line`, width-padded). The gutter is payload
 * formatting, not file content — {@link stripLineNumberGutter} inverts a
 * single gutter line.
 */
export function numberLines(content: string): string {
  const hadTrailingNewline = content.endsWith('\n') && content.length > 1
  const lines = (hadTrailingNewline ? content.slice(0, -1) : content).split('\n')
  const width = String(lines.length).length
  const rendered = lines.map((line, i) => String(i + 1).padStart(width) + ' | ' + line)
  return rendered.join('\n') + (hadTrailingNewline ? '\n' : '')
}

/** Strip one `N | ` gutter prefix; lines without a gutter pass through. */
export function stripLineNumberGutter(line: string): string {
  const m = /^\d+ \| /.exec(line)
  return m ? line.slice(m[0].length) : line
}

export interface FormatAttachmentInput {
  /** Workspace-relative path — the path header identity. */
  relPath: string
  /** Fence language tag for the markdown format (default ''). */
  lang?: string
  content: string
}

export interface FormatAttachmentOptions {
  /** The attachment format (default `markdown`). */
  format?: ContextFormat
  /** Gutter every content line (default false). */
  lineNumbers?: boolean
  /** Keep at most N content lines, marking the rest (default: keep all). */
  maxLines?: number
}

export interface FormattedAttachment {
  relPath: string
  format: ContextFormat
  lineNumbers: boolean
  /** Content lines kept in the payload (the marker is not a line). */
  renderedLines: number
  /** Content lines cut by maxLines (0 when whole). */
  omittedLines: number
  /** True when maxLines cut the content. */
  truncated: boolean
  /** The full payload block, header included. */
  content: string
}

function splitLines(content: string): { lines: string[]; hadTrailing: boolean } {
  const hadTrailing = content.endsWith('\n') && content.length > 1
  return { lines: (hadTrailing ? content.slice(0, -1) : content).split('\n'), hadTrailing }
}

function applyLineTruncation(
  content: string,
  maxLines: number
): { lines: string[]; omitted: number; hadTrailing: boolean } {
  const { lines, hadTrailing } = splitLines(content)
  if (lines.length <= maxLines) return { lines, omitted: 0, hadTrailing }
  return { lines: lines.slice(0, maxLines), omitted: lines.length - maxLines, hadTrailing }
}

/**
 * Render one file attachment in the requested format. The body is
 * line-truncated BEFORE the format renderer runs, so every format gets
 * the same marker semantics; the gutter (when requested) applies to
 * content lines only — the omission marker is payload meta, never a
 * numbered line.
 */
export function formatFileAttachment(
  input: FormatAttachmentInput,
  options: FormatAttachmentOptions = {}
): FormattedAttachment {
  const format: ContextFormat = options.format ?? 'markdown'
  const lineNumbers = options.lineNumbers === true
  const cut =
    options.maxLines !== undefined && options.maxLines >= 0
      ? applyLineTruncation(input.content, options.maxLines)
      : { ...splitLines(input.content), omitted: 0 }
  // Content lines only (the marker is appended below, unnumbered).
  let body = cut.lines.join('\n') + (cut.hadTrailing && cut.omitted === 0 ? '\n' : '')
  if (lineNumbers) body = numberLines(body)
  if (cut.omitted > 0) {
    body =
      body +
      (body.endsWith('\n') || body === '' ? '' : '\n') +
      lineOmissionMarker(cut.omitted) +
      (cut.hadTrailing ? '\n' : '')
  }
  let content: string
  switch (format) {
    case 'xml':
      content = renderXmlBlock(input.relPath, body)
      break
    case 'plain':
      content = renderPlainBlock(input.relPath, body)
      break
    default:
      content = '#### File: ' + input.relPath + '\n' + renderMarkdownBlock(body, input.lang ?? '')
  }
  return {
    relPath: input.relPath,
    format,
    lineNumbers,
    renderedLines: cut.lines.length,
    omittedLines: cut.omitted,
    truncated: cut.omitted > 0,
    content,
  }
}

export interface FormattedAttachments {
  /** All blocks joined in the caller's order (stable, planner-ranked). */
  content: string
  format: ContextFormat
  lineNumbers: boolean
  count: number
  truncated: boolean
  omittedLines: number
}

/**
 * Render many attachments in the caller's order — stable ordering is the
 * M43 planner's ranking responsibility; this layer never re-sorts.
 */
export function formatContextAttachments(
  files: readonly FormatAttachmentInput[],
  options: FormatAttachmentOptions = {}
): FormattedAttachments {
  const rendered = files.map((file) => formatFileAttachment(file, options))
  const joined = rendered.map((a) => a.content).join('\n\n')
  return {
    content: joined,
    format: options.format ?? 'markdown',
    lineNumbers: options.lineNumbers === true,
    count: rendered.length,
    truncated: rendered.some((a) => a.truncated),
    omittedLines: rendered.reduce((sum, a) => sum + a.omittedLines, 0),
  }
}

/**
 * Per-format structural validity (M47: "All formats pass a validity
 * test"): markdown re-fences to itself with a run that dominates the
 * inner runs; xml re-escapes to itself (CDATA fixed point); plain
 * carries its banner. An invalid block returns false.
 */
export function validateFormattedAttachment(attachment: FormattedAttachment): boolean {
  const { content, relPath, format } = attachment
  if (format === 'xml') {
    const inner = extractXmlBody(content)
    if (inner === null) return false
    return (
      escapeCdata(inner) ===
      (content.match(/^<file path="[^"]*">\n<!\[CDATA\[\n([\s\S]*)\n\]\]>\n<\/file>$/)?.[1] ?? null)
    )
  }
  if (format === 'plain') {
    const body = extractPlainBody(content)
    if (body === null) return false
    return renderPlainBlock(relPath, body) === content
  }
  // markdown: the header must name the file and the fenced body must
  // round-trip with a wrapper run longer than every inner run.
  const nl = content.indexOf('\n')
  if (nl === -1) return false
  const header = content.slice(0, nl)
  const fenced = content.slice(nl + 1)
  if (header !== '#### File: ' + relPath) return false
  const body = unfence(fenced)
  if (body === fenced) return false
  const open = /^(`{3,})/.exec(fenced)?.[1]?.length ?? 0
  return open >= 3 && open > maxBacktickRun(body)
}
