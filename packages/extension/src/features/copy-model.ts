/**
 * M62 (milestones/M62.md) — Copy v2: the pure copy model.
 *
 *   "Clean Markdown conversion handling tables, lists, citations and nested
 *    code."
 *   "'Copy as context' using core formats."
 *   "Size notification and large-copy handling via Clipboard API fallbacks."
 *   "Keyboard shortcuts."
 *
 * The mitigation the plan pins — "Risk: HTML-to-Markdown edge cases.
 * Mitigation: model-based conversion from ResponseModel" — is the module's
 * whole shape: the converter reads the adapter's structured blocks (the
 * same `ThreadTurnSource` shape the M60 rail and the M59 detached index
 * feed), never the DOM, so UI chrome text is unrepresentable by
 * construction (the "No UI chrome text included" acceptance criterion) and
 * detached (virtualized) turns copy exactly like live ones ("Works with
 * virtualized turns").
 *
 * The golden fixtures in packages/extension/test/unit/copy-model.test.ts
 * pin the byte-exact reference rendering ("Copied Markdown renders
 * identically to the source in a reference renderer"); code blocks go
 * through the core collision-safe `fence()` (BUG-13) and "copy as context"
 * reuses the M47 attachment formats verbatim, so what a copied turn looks
 * like to another model is exactly what a plan attachment looks like.
 *
 * No DOM here — the same module runs in unit tests, benches and the
 * content surface (the module-budget rule of the M34 decomposition).
 */
import { fence, formatFileAttachment, type ContextFormat } from '@vexel/core'
import { applyCurrentPiiRestorePolicy } from './pii-restore.ts'
import type { ThreadTurnSource } from './thread-model'

export type CopyPart = 'turn' | 'answer' | 'prompt'

/** The M62 per-turn copy actions (the rail menu's decision table rows). */
export type CopyActionId =
  | 'copy-turn'
  | 'copy-answer'
  | 'copy-prompt'
  | 'copy-code'
  | 'copy-context'

export interface CopyActionQuery {
  /** The turn carries a user prompt. */
  hasPrompt: boolean
  /** The turn carries answer blocks. */
  hasAnswer: boolean
  /** The answer carries at least one code block. */
  hasCode: boolean
}

function cleanLine(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+$/g, '')
}

function cleanBlock(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map(cleanLine)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function headingMarkdown(block: { text: string; level?: number }): string {
  const level = Math.min(6, Math.max(2, block.level ?? 2))
  return '#'.repeat(level) + ' ' + cleanBlock(block.text)
}

function listMarkdown(text: string): string {
  const items = cleanBlock(text)
    .split('\n')
    .filter((line) => line.length > 0)
  return items.map((line) => '- ' + line).join('\n')
}

/**
 * The adapter's table text is one row per line with ` | ` cell joins
 * (adapters/response-model.ts tableText). Re-emit as a GitHub-flavored
 * table whose first line is the header, so a reference renderer draws the
 * same table the page shows.
 */
function tableMarkdown(text: string): string {
  const rows = cleanBlock(text)
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.split(' | ').map((cell) => cell.trim()))
  if (rows.length === 0) return ''
  const columns = Math.max(...rows.map((cells) => cells.length))
  const bar = (cells: string[]): string => {
    const padded = cells.slice()
    while (padded.length < columns) padded.push('')
    return '| ' + padded.join(' | ') + ' |'
  }
  const separator = '| ' + Array.from({ length: columns }, () => '---').join(' | ') + ' |'
  return [bar(rows[0]!), separator, ...rows.slice(1).map(bar)].join('\n')
}

function citationMarkdown(block: { text: string; href?: string | null }): string {
  const label = cleanBlock(block.text)
  const href = (block.href ?? '').trim()
  if (!href || href.startsWith('#')) return '- ' + label
  return '- [' + label + '](' + href + ')'
}

function blockToMarkdown(block: {
  kind: string
  text: string
  level?: number
  language?: string | null
  href?: string | null
}): string {
  switch (block.kind) {
    case 'heading':
      return headingMarkdown(block)
    case 'list':
      return listMarkdown(block.text)
    case 'table':
      return tableMarkdown(block.text)
    case 'citation':
      return citationMarkdown(block)
    case 'code':
      // BUG-13 (M0): the fence outgrows any backtick run inside the code —
      // the core fence() is the same collision-safe rule the pack and the
      // M47 formats use, so nested code never terminates its wrapper early.
      return fence(cleanBlock(block.text).replace(/\n$/, ''), block.language ?? '')
    default:
      return cleanBlock(block.text)
  }
}

/**
 * The clean Markdown for one turn (or one of its parts). Blocks join with
 * a blank line; empty blocks and empty turns render as '' — the caller
 * decides what an empty copy means (the surface reports "nothing found"
 * instead of writing an empty clipboard).
 *
 * M116: the answer text rides the reversible-redaction policy (the
 * pii-restore registry) BEFORE rendering — 'keep-placeholders' (the
 * default) copies the redacted form verbatim, 'restore-values'
 * re-substitutes the originals. The policy is a no-op while the M116
 * feature is disabled, so every pre-M116 copy path is byte-identical.
 */
export function turnToMarkdown(source: ThreadTurnSource, part: CopyPart = 'turn'): string {
  const restored: ThreadTurnSource = {
    ...source,
    prompt: source.prompt === null ? null : applyCurrentPiiRestorePolicy(source.prompt),
    blocks: source.blocks.map((block) => ({
      ...block,
      text: applyCurrentPiiRestorePolicy(block.text),
    })),
  }
  const prompt = cleanBlock(restored.prompt ?? '')
  const answer = restored.blocks
    .map(blockToMarkdown)
    .filter((md) => md.length > 0)
    .join('\n\n')
  if (part === 'prompt') return prompt
  if (part === 'answer') return answer
  return prompt && answer ? prompt + '\n\n' + answer : prompt || answer
}

/**
 * The per-turn action decision table (the "Action menu per turn from the
 * rail and hover affordance" scope task): what the menu offers for a turn
 * head. A turn with no content offers nothing — the rail then shows no
 * affordance at all.
 */
export function planCopyActions(query: CopyActionQuery): readonly CopyActionId[] {
  const actions: CopyActionId[] = []
  if (query.hasPrompt || query.hasAnswer) actions.push('copy-turn')
  if (query.hasAnswer) actions.push('copy-answer')
  if (query.hasPrompt) actions.push('copy-prompt')
  if (query.hasCode) actions.push('copy-code')
  if (query.hasPrompt || query.hasAnswer || query.hasCode) actions.push('copy-context')
  return actions
}

export interface ContextCopyInput {
  /** The 0-based thread ordinal the copied content belongs to. */
  ordinal: number
  markdown: string
}

export interface ContextCopyOptions {
  /** The M47 attachment format (default `markdown`). */
  format?: ContextFormat
  /** Gutter every content line (default false). */
  lineNumbers?: boolean
  /** Keep at most N content lines, marking the rest (default: keep all). */
  maxLines?: number
}

export interface ContextCopyResult {
  relPath: string
  content: string
  truncated: boolean
  omittedLines: number
}

/**
 * "Copy as context" using core formats: the turn becomes an M47 attachment
 * block (`vexel-turn-<ordinal>.md`) with the collision-safe fence, the
 * caller-chosen format and the `[… N lines omitted …]` truncation marker —
 * byte-for-byte the shape the M43 planner attaches for files.
 */
export function copyAsContext(
  input: ContextCopyInput,
  options: ContextCopyOptions = {}
): ContextCopyResult {
  const relPath = 'vexel-turn-' + String(Math.max(0, input.ordinal)).padStart(4, '0') + '.md'
  const rendered = formatFileAttachment(
    { relPath, content: input.markdown },
    {
      format: options.format ?? 'markdown',
      lineNumbers: options.lineNumbers,
      maxLines: options.maxLines,
    }
  )
  return {
    relPath,
    content: rendered.content,
    truncated: rendered.truncated,
    omittedLines: rendered.omittedLines,
  }
}

export interface ClipboardSupport {
  /** `navigator.clipboard.writeText` is available. */
  asyncClipboard: boolean
  /** The `document.execCommand('copy')` fallback is callable. */
  execCommand: boolean
}

export type ClipboardStrategy = 'async-clipboard' | 'exec-command-fallback' | 'unavailable'

export interface ClipboardWritePlan {
  strategy: ClipboardStrategy
  /** Over LARGE_COPY_CHARS: the surface must size-notify. */
  large: boolean
}

/**
 * The Clipboard API fallback decision table ("Size notification and
 * large-copy handling via Clipboard API fallbacks"): async clipboard
 * first, the `execCommand('copy')` fallback second, and an explicit
 * `unavailable` verdict so the surface can tell the user honestly instead
 * of failing silently.
 */
export function clipboardWritePlan(support: ClipboardSupport, chars: number): ClipboardWritePlan {
  const strategy: ClipboardStrategy = support.asyncClipboard
    ? 'async-clipboard'
    : support.execCommand
      ? 'exec-command-fallback'
      : 'unavailable'
  return { strategy, large: chars > LARGE_COPY_CHARS }
}

/**
 * The large-copy threshold (characters): past it the copy surface adds the
 * size notification line even on success, so a huge copy is never silent.
 */
export const LARGE_COPY_CHARS = 400_000

/** KB with one decimal — the same rounding the thread export notifies in. */
export function copySizeKb(chars: number): number {
  return Math.round(chars / 100) / 10
}
