/**
 * reading-mode — the M137 pure reading layer.
 *
 *   M137 (milestones/M137.md): "Offer one-click TL;DR, outline and
 *   extraction of TODOs/commands/links from long answers using on-device
 *   models with heuristics fallback."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Actions work offline." → every function runs on the M60 turn model
 *     alone; the TL;DR decision table degrades to the bundled M105
 *     extractive engine whenever the AI tier is off, absent or
 *     governor-blocked — no network primitive in this module (the M105/M20
 *     egress rule).
 *   - "Extractors precise on fixtures." → extractReadingItems is
 *     marker-driven and line-anchored (checkbox items, explicit
 *     TODO:/FIXME:/HACK:/NOTE: markers at line start, shell-fenced
 *     commands, citation/inline links) and runReadingEval is the labeled
 *     count gate: precision ≥ READING_EVAL_MIN_PRECISION per kind and
 *     ZERO false positives on the negative corpus — the M51/M110
 *     accuracy-gate discipline.
 *   - "Summaries labeled as generated." → every TL;DR verdict carries
 *     generated: true plus the engine line (the on-device model or the
 *     bundled heuristic); the AI tier's reply never lands raw
 *     (sanitizeTldrReply strips conversational boilerplate, markdown
 *     headings and bullet markers, caps at the planned sentence budget).
 *
 * Scope pinned here (quoted verbatim):
 *   - "Action bar per answer with local summarization." → planTldr is the
 *     per-answer decision table.
 *   - "Outline generation from headings/semantic." → buildReadingOutline
 *     over the M60 turn sources with jump coordinates — the risk
 *     mitigation's "source jump links".
 *   - "Extractors for TODOs, commands (display only), links." → commands
 *     carry displayOnly: true forever (Vexel never executes an extracted
 *     command — ROADMAP principle 2, human in the loop).
 *   - "Copy/insert results." → exportReadingMarkdown is the digest the
 *     card copies; planReadingAction is THE keyboard decision table the
 *     pointer and the keyboard share (the M60/M132 discipline).
 *
 * Pure logic only (no chrome.*, no DOM — exactly the read-aloud.ts
 * discipline): the reading-panel wiring injects the adapter model and the
 * AI tier, so the unit suite pins every decision table without a page.
 */
import { runExtractiveEngine } from './ai-engine.ts'
import { codeBlockLabel } from './thread-model.ts'
import type { ThreadTurnSource, OutlineBlockSource } from './thread-model.ts'

// ---------------------------------------------------------------------------
// Vocabulary + caps
// ---------------------------------------------------------------------------

/** The three extractors (M137 scope: "TODOs, commands (display only), links"). */
export type ReadingExtractKind = 'todo' | 'command' | 'link'

export interface ReadingOutlineEntry {
  /** Stable id (the card's list semantics; derived from the coordinates). */
  id: string
  kind: 'heading' | 'list' | 'code'
  label: string
  /** Heading level 2–6 (heading entries). */
  level?: number
  turnOrdinal: number
  /** The block's index within its turn's model (the jump target). */
  blockIndex: number
  /** A detached (restored) turn: outline-able, never jumpable. */
  detached: boolean
}

export interface ReadingOutline {
  entries: readonly ReadingOutlineEntry[]
  /** The honest bound flag: entries past MAX_OUTLINE_ENTRIES were cut. */
  truncated: boolean
}

export interface ReadingExtracted {
  kind: ReadingExtractKind
  /** The bounded extracted text (the item's display form). */
  text: string
  turnOrdinal: number
  blockIndex: number
  /** Commands are display-only forever — never wired to execution. */
  displayOnly: boolean
  /** Language (commands) / href (links) / null (todos). */
  detail: string | null
}

export interface TldrVerdict {
  /** The bounded summary text (what the card shows and copies). */
  text: string
  /** The engine that produced it (the card's label line). */
  engine: 'native' | 'heuristic'
  /** Always true — AC 3: "Summaries labeled as generated." */
  generated: boolean
  turnOrdinal: number
}

export const TLDR_MAX_SENTENCES = 5
/** Prose characters the summarizer source may carry (bounded, honest cut). */
export const MAX_TLDR_SOURCE_CHARS = 20_000
/** Extracted items per digest (the 500-turn degrade never explodes). */
export const MAX_EXTRACTED_ITEMS = 120
/** Outline entries per digest. */
export const MAX_OUTLINE_ENTRIES = 150
/** Characters per extracted/outline label (the display bound). */
const MAX_ITEM_CHARS = 200
/** The eval gate (AC 2 — "Extractors precise on fixtures."). */
export const READING_EVAL_MIN_PRECISION = 0.9

const SHELL_LANGUAGES = new Set([
  'sh',
  'bash',
  'zsh',
  'shell',
  'console',
  'terminal',
  'powershell',
  'pwsh',
  'cmd',
  'ps1',
  'batch',
])

const TODO_MARKERS = ['TODO:', 'FIXME:', 'HACK:', 'NOTE:'] as const

/**
 * The explicit marker as a SENTENCE opener: at line start or right after
 * sentence-terminal punctuation — the annotation convention. Case-sensitive
 * on purpose ("a methodological note:" is prose, `NOTE:` is a marker —
 * precision first, the eval corpus pins it).
 */
const PROSE_TODO_PATTERN = /(?:^|(?<=[.!?])\s+)(TODO|FIXME|HACK|NOTE):\s*([^.!?]*[.!?]?)/g

/** One prose-marker extraction (marker kept in the text, sentence-bounded). */
function proseTodosOf(line: string): string[] {
  const out: string[] = []
  for (const match of line.matchAll(PROSE_TODO_PATTERN)) {
    const marker = match[1] ?? 'TODO'
    const rest = (match[2] ?? '').trim()
    if (rest === '') continue
    out.push(marker + ': ' + rest)
  }
  return out
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function bound(text: string): string {
  const out = collapse(text)
  return out.length > MAX_ITEM_CHARS ? out.slice(0, MAX_ITEM_CHARS) : out
}

// ---------------------------------------------------------------------------
// Outline (scope: "Outline generation from headings/semantic.")
// ---------------------------------------------------------------------------

/**
 * Build the reading outline over the M60 turn sources: one entry per
 * heading (any level 2–6), per list block (the item count in the label)
 * and per code block (the M60 filename-or-language label). Every entry
 * carries its jump coordinates; detached turns stay outline-able and are
 * marked honestly. Bounded at MAX_OUTLINE_ENTRIES with the truncated flag.
 */
export function buildReadingOutline(turns: readonly ThreadTurnSource[]): ReadingOutline {
  const entries: ReadingOutlineEntry[] = []
  let truncated = false
  for (const turn of turns) {
    for (let i = 0; i < turn.blocks.length; i++) {
      if (entries.length >= MAX_OUTLINE_ENTRIES) {
        truncated = true
        break
      }
      const block: OutlineBlockSource = turn.blocks[i] ?? { kind: 'text', text: '' }
      if (block.kind === 'heading' && collapse(block.text) !== '') {
        entries.push({
          id: 'vexel-reading-' + String(turn.ordinal) + '-' + String(i),
          kind: 'heading',
          label: bound(block.text),
          level: block.level,
          turnOrdinal: turn.ordinal,
          blockIndex: i,
          detached: turn.detached,
        })
        continue
      }
      if (block.kind === 'list') {
        const items = block.text
          .split('\n')
          .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, ''))
          .filter((line) => collapse(line) !== '')
        if (items.length === 0) continue
        entries.push({
          id: 'vexel-reading-' + String(turn.ordinal) + '-' + String(i),
          kind: 'list',
          label:
            bound(items[0] ?? '') + (items.length > 1 ? ` (+${String(items.length - 1)})` : ''),
          turnOrdinal: turn.ordinal,
          blockIndex: i,
          detached: turn.detached,
        })
        continue
      }
      if (block.kind === 'code') {
        const { label } = codeBlockLabel(block.text, block.language ?? null)
        entries.push({
          id: 'vexel-reading-' + String(turn.ordinal) + '-' + String(i),
          kind: 'code',
          label: bound(label),
          turnOrdinal: turn.ordinal,
          blockIndex: i,
          detached: turn.detached,
        })
      }
    }
  }
  return { entries, truncated }
}

// ---------------------------------------------------------------------------
// Extractors (scope: "Extractors for TODOs, commands (display only), links")
// ---------------------------------------------------------------------------

const URL_PATTERN = /https?:\/\/[^\s<>)"']+/g

/** One shell line: strip the `$`/`>` prompt, skip comments and continuations. */
function shellCommandOf(line: string): string | null {
  let out = line.trim()
  for (const prefix of ['$ ', '$', '> ', 'PS> ']) {
    if (out.startsWith(prefix)) {
      out = out.slice(prefix.length).trim()
      break
    }
  }
  if (out === '' || out.startsWith('#')) return null
  if (out.endsWith('\\')) return null
  return out
}

/** The explicit TODO marker a line starts with (after an optional bullet). */
function todoMarkerOf(line: string): string | null {
  const bare = line.trim().replace(/^\s*(?:[-*+]\s*)?\[(?: |x|X)\]\s*/, '')
  for (const marker of TODO_MARKERS) {
    if (bare.startsWith(marker)) return bare
  }
  return null
}

/** The open checkbox item a line carries (`- [ ] text`), null when checked. */
function openCheckboxOf(line: string): string | null {
  const match = /^\s*[-*+]\s+\[ \]\s+(.+)$/.exec(line)
  const text = match?.[1]?.trim() ?? null
  if (text === null || text === '') return null
  return todoMarkerOf(text) ?? text
}

/**
 * Run the three extractors over the turn sources, in block order:
 * TODOs (explicit markers in prose + open checkbox items — checked items
 * are done and never re-extracted), commands (shell-fenced lines with the
 * prompt stripped, comments skipped, display-only forever) and links
 * (citation blocks plus inline URLs, deduped). Bounded at
 * MAX_EXTRACTED_ITEMS — precision first, the count bound is the honesty.
 */
export function extractReadingItems(turns: readonly ThreadTurnSource[]): ReadingExtracted[] {
  const items: ReadingExtracted[] = []
  for (const turn of turns) {
    for (let i = 0; i < turn.blocks.length; i++) {
      if (items.length >= MAX_EXTRACTED_ITEMS) break
      const block: OutlineBlockSource = turn.blocks[i] ?? { kind: 'text', text: '' }
      if (block.kind === 'code' && SHELL_LANGUAGES.has((block.language ?? '').toLowerCase())) {
        for (const line of block.text.split('\n')) {
          if (items.length >= MAX_EXTRACTED_ITEMS) break
          const command = shellCommandOf(line)
          if (command === null) continue
          items.push({
            kind: 'command',
            text: bound(command),
            turnOrdinal: turn.ordinal,
            blockIndex: i,
            displayOnly: true,
            detail: block.language ?? null,
          })
        }
        continue
      }
      if (block.kind === 'text' || block.kind === 'list' || block.kind === 'heading') {
        for (const line of block.text.split('\n')) {
          if (items.length >= MAX_EXTRACTED_ITEMS) break
          const markers = proseTodosOf(line)
          for (const text of markers) {
            if (items.length >= MAX_EXTRACTED_ITEMS) break
            items.push({
              kind: 'todo',
              text: bound(text),
              turnOrdinal: turn.ordinal,
              blockIndex: i,
              displayOnly: false,
              detail: null,
            })
          }
          if (markers.length > 0) continue
          const checkbox = openCheckboxOf(line)
          if (checkbox !== null) {
            items.push({
              kind: 'todo',
              text: bound(checkbox),
              turnOrdinal: turn.ordinal,
              blockIndex: i,
              displayOnly: false,
              detail: null,
            })
          }
        }
      }
      if (block.kind === 'citation') {
        const href = collapse(block.href ?? block.text)
        if (href !== '' && /^https?:\/\//.test(href)) {
          items.push({
            kind: 'link',
            text: bound(block.text),
            turnOrdinal: turn.ordinal,
            blockIndex: i,
            displayOnly: false,
            detail: href,
          })
        }
        continue
      }
      if (block.kind === 'text' || block.kind === 'list' || block.kind === 'heading') {
        for (const line of block.text.split('\n')) {
          if (items.length >= MAX_EXTRACTED_ITEMS) break
          for (const match of line.match(URL_PATTERN) ?? []) {
            const href = match.replace(/[.,;:]+$/, '')
            items.push({
              kind: 'link',
              text: bound(href),
              turnOrdinal: turn.ordinal,
              blockIndex: i,
              displayOnly: false,
              detail: href,
            })
          }
        }
      }
    }
  }
  // Inline links dedupe by href (a URL cited twice is one link).
  const seen = new Set<string>()
  const deduped: ReadingExtracted[] = []
  for (const item of items) {
    const key = item.kind === 'link' ? (item.detail ?? item.text) : null
    if (key !== null) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    deduped.push(item)
  }
  return deduped
}

// ---------------------------------------------------------------------------
// TL;DR (scope: "Action bar per answer with local summarization.")
// ---------------------------------------------------------------------------

/**
 * Flatten one answer's prose into the summarizer source: text/heading/
 * list/table blocks joined (code never enters — the summary summarizes
 * the answer's words, not its listings), bounded at MAX_TLDR_SOURCE_CHARS
 * with an explicit omission marker.
 */
export function collectTldrSource(turn: ThreadTurnSource): string {
  const parts: string[] = []
  for (const block of turn.blocks) {
    const text = collapse(block.text)
    if (text === '' || block.kind === 'code' || block.kind === 'citation') continue
    parts.push(text)
  }
  const joined = parts.join(' ')
  if (joined.length <= MAX_TLDR_SOURCE_CHARS) return joined
  return (
    joined.slice(0, MAX_TLDR_SOURCE_CHARS) +
    ` … ${joined.length - MAX_TLDR_SOURCE_CHARS} chars omitted …`
  )
}

export type TldrPlan =
  | { kind: 'ai'; input: string; maxSentences: number; timeoutMs: number; turnOrdinal: number }
  | { kind: 'heuristic'; input: string; maxSentences: number; turnOrdinal: number }
  | { kind: 'empty'; reason: 'no-prose' }

/**
 * The per-answer TL;DR decision table: an empty prose source answers
 * `empty` honestly; the on-device tier (`ai.enabled` + a healthy
 * governor) plans the native run; everything else — tier off, absent,
 * governor-blocked, offline — plans the bundled heuristic (AC 1: "Actions
 * work offline.").
 */
export function planTldr(
  turn: ThreadTurnSource,
  env: { aiEnabled: boolean; governorOk: boolean }
): TldrPlan {
  const input = collectTldrSource(turn)
  if (collapse(input) === '') return { kind: 'empty', reason: 'no-prose' }
  const maxSentences = TLDR_MAX_SENTENCES
  if (env.aiEnabled && env.governorOk) {
    return { kind: 'ai', input, maxSentences, timeoutMs: 2000, turnOrdinal: turn.ordinal }
  }
  return { kind: 'heuristic', input, maxSentences, turnOrdinal: turn.ordinal }
}

/**
 * The verbatim-ruled prompt template for the on-device tier (the M113
 * discipline: the reply must keep the source's language, must not invent
 * facts, must stay a plain digest).
 */
export function buildTldrPrompt(input: string): string {
  return [
    'Summarize the following answer for a developer who wants the gist.',
    'Rules: Do not invent facts; keep the answer language; plain sentences only,',
    'no headings, no bullet lists, no markdown. Answer with the summary text only.',
    '',
    input,
  ].join('\n')
}

/**
 * The AI reply never lands raw: conversational boilerplate ("Sure!", "Let
 * me know…"), markdown headings, bullet markers and fences are stripped;
 * the remainder is capped at `maxSentences`. An empty remainder answers
 * null (the caller falls back to the heuristic — never a fabricated
 * summary).
 */
export function sanitizeTldrReply(raw: string, maxSentences: number): string | null {
  const cap = Math.max(1, Math.min(8, maxSentences))
  const kept: string[] = []
  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith('#') || trimmed.startsWith('```')) continue
    let line = trimmed
    // Conversational openers — strip; a line that was only boilerplate is
    // dropped entirely (never summary content).
    for (;;) {
      const stripped = line
        .replace(/^(?:sure|certainly|of course|absolutely|okay|thanks|great)\b[!,.:]?\s*/i, '')
        .replace(/^here(?:'s| is)[^:]*:\s*/i, '')
        .trim()
      if (stripped === line) break
      line = stripped
    }
    if (line === '') continue
    if (/^(?:let me know|hope this helps|feel free|good luck|happy coding)\b/i.test(line)) continue
    if (/^(?:[-*+]|\d+[.)])\s+/.test(line)) line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    if (line !== '') kept.push(line)
  }
  const body = kept.join(' ').replace(/\s+/g, ' ').trim()
  if (body === '') return null
  const sentences = body.split(/(?<=[.!?。！？])\s+/).filter((s) => s.trim() !== '')
  return sentences.slice(0, cap).join(' ')
}

/**
 * The bundled heuristic TL;DR over the M105 extractive engine — the
 * offline fallback that keeps the action working on every browser. The
 * verdict is labeled generated (AC 3) with the honest engine line.
 */
export function heuristicTldr(plan: Extract<TldrPlan, { kind: 'heuristic' }>): TldrVerdict {
  const reply = runExtractiveEngine({
    task: 'summarize',
    input: plan.input,
    maxSentences: plan.maxSentences,
  })
  const text = reply.ok ? reply.text : ''
  return {
    text: collapse(text),
    engine: 'heuristic',
    generated: true,
    turnOrdinal: plan.turnOrdinal,
  }
}

// ---------------------------------------------------------------------------
// Digest export (scope: "Copy/insert results.")
// ---------------------------------------------------------------------------

export interface ReadingDigestInput {
  turnOrdinal: number
  tldr: TldrVerdict | null
  outline: ReadingOutline
  items: readonly ReadingExtracted[]
}

/**
 * The Markdown digest the card copies: the labeled summary, the outline
 * and the three extractor sections. Empty parts collapse; an empty digest
 * says so honestly.
 */
export function exportReadingMarkdown(input: ReadingDigestInput): string {
  const lines: string[] = []
  const turnLabel = 'Answer ' + String(input.turnOrdinal + 1)
  lines.push('# Reading digest — ' + turnLabel)
  if (input.tldr !== null && input.tldr.text !== '') {
    lines.push(
      '',
      '## TL;DR',
      '',
      input.tldr.text,
      '',
      `_(generated — ${input.tldr.engine} engine, on-device)_`
    )
  }
  if (input.outline.entries.length > 0) {
    lines.push('', '## Outline', '')
    for (const entry of input.outline.entries) {
      const indent = entry.kind === 'heading' && (entry.level ?? 2) > 2 ? '  ' : ''
      const mark =
        entry.kind === 'heading'
          ? 'h '
          : entry.kind === 'list'
            ? '• '
            : entry.kind === 'code'
              ? '# '
              : '- '
      const where = entry.detached ? ' (restored turn)' : ''
      lines.push(`${indent}- ${mark}${entry.label}${where}`)
    }
  }
  const todos = input.items.filter((item) => item.kind === 'todo')
  const commands = input.items.filter((item) => item.kind === 'command')
  const links = input.items.filter((item) => item.kind === 'link')
  if (todos.length > 0) {
    lines.push('', '## TODOs', '')
    for (const item of todos) lines.push('- [ ] ' + item.text)
  }
  if (commands.length > 0) {
    lines.push(
      '',
      '## Commands (display only)',
      '',
      '_Never executed — Vexel displays, you run._',
      ''
    )
    for (const item of commands) lines.push('- `' + item.text + '`')
  }
  if (links.length > 0) {
    lines.push('', '## Links', '')
    for (const item of links)
      lines.push('- [' + item.text + '](' + (item.detail ?? item.text) + ')')
  }
  if (
    (input.tldr === null || input.tldr.text === '') &&
    input.outline.entries.length === 0 &&
    input.items.length === 0
  ) {
    lines.push('', 'Nothing extracted from this answer yet.')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// The keyboard decision table (pointer and keyboard share one path)
// ---------------------------------------------------------------------------

export type ReadingTab = 'tldr' | 'outline' | 'extract'

export interface ReadingCardState {
  tab: ReadingTab
  itemAt: number
  itemCount: number
}

export type ReadingAction =
  | { kind: 'tab'; to: ReadingTab }
  | { kind: 'item'; to: number }
  | { kind: 'copy' }
  | { kind: 'close' }
  | { kind: 'none' }

const TAB_ORDER: readonly ReadingTab[] = ['tldr', 'outline', 'extract']

/**
 * THE keyboard decision table: ArrowLeft/Right (and h/l) switch tabs with
 * wrap-around, ArrowUp/Down (and j/k) walk the items bounded, t/o/e jump
 * straight to a tab, c copies the digest, Escape closes. Unknown keys are
 * ignored — never an accidental close.
 */
export function planReadingAction(state: ReadingCardState, key: string): ReadingAction {
  const at = TAB_ORDER.indexOf(state.tab)
  const step = (delta: number): ReadingAction => {
    const to = TAB_ORDER[(at + delta + TAB_ORDER.length) % TAB_ORDER.length]
    return to === undefined ? { kind: 'none' } : { kind: 'tab', to }
  }
  if (key === 'Escape') return { kind: 'close' }
  if (key === 'ArrowRight' || key === 'l') return step(1)
  if (key === 'ArrowLeft' || key === 'h') return step(-1)
  if (key === 't') return { kind: 'tab', to: 'tldr' }
  if (key === 'o') return { kind: 'tab', to: 'outline' }
  if (key === 'e') return { kind: 'tab', to: 'extract' }
  if (key === 'c') return { kind: 'copy' }
  if (key === 'j' || key === 'ArrowDown') {
    const to = state.itemAt + 1
    return to >= state.itemCount ? { kind: 'none' } : { kind: 'item', to }
  }
  if (key === 'k' || key === 'ArrowUp') {
    const to = state.itemAt - 1
    return to < 0 ? { kind: 'none' } : { kind: 'item', to }
  }
  return { kind: 'none' }
}

// ---------------------------------------------------------------------------
// The eval gate (AC 2 — "Extractors precise on fixtures.")
// ---------------------------------------------------------------------------

export interface ReadingEvalCase {
  name: string
  turns: readonly ThreadTurnSource[]
  /** The labeled truth per kind (the fixture's known item counts). */
  expected: { todo: number; command: number; link: number }
}

export interface ReadingEvalReport {
  cases: ReadonlyArray<{
    name: string
    actual: { todo: number; command: number; link: number }
    expected: { todo: number; command: number; link: number }
    falsePositives: number
    falseNegatives: number
  }>
  precision: { todo: number; command: number; link: number }
  /** Total false positives — the gate refuses ANY (the M51 rule). */
  falsePositives: number
  gate: {
    passed: boolean
    falsePositives: number
    precision: { todo: number; command: number; link: number }
  }
}

/**
 * The count-based accuracy gate: per kind, tp = min(actual, expected),
 * fp = max(0, actual − expected), fn = max(0, expected − actual); the gate
 * passes iff there are ZERO false positives overall and every kind's
 * precision ≥ READING_EVAL_MIN_PRECISION (the M51/M110 discipline —
 * recall is reported, never gamed).
 */
export function runReadingEval(cases: readonly ReadingEvalCase[]): ReadingEvalReport {
  const kinds: readonly ReadingExtractKind[] = ['todo', 'command', 'link']
  const rows: Array<ReadingEvalReport['cases'][number]> = []
  const totals = {
    todo: { tp: 0, fp: 0, fn: 0 },
    command: { tp: 0, fp: 0, fn: 0 },
    link: { tp: 0, fp: 0, fn: 0 },
  }
  for (const entry of cases) {
    const items = extractReadingItems(entry.turns)
    const actual = {
      todo: items.filter((item) => item.kind === 'todo').length,
      command: items.filter((item) => item.kind === 'command').length,
      link: items.filter((item) => item.kind === 'link').length,
    }
    const row = {
      name: entry.name,
      actual,
      expected: entry.expected,
      falsePositives: 0,
      falseNegatives: 0,
    }
    for (const kind of kinds) {
      const tp = Math.min(actual[kind], entry.expected[kind])
      const fp = Math.max(0, actual[kind] - entry.expected[kind])
      const fn = Math.max(0, entry.expected[kind] - actual[kind])
      totals[kind].tp += tp
      totals[kind].fp += fp
      totals[kind].fn += fn
      row.falsePositives += fp
      row.falseNegatives += fn
    }
    rows.push(row)
  }
  const precision = { todo: 1, command: 1, link: 1 } as {
    todo: number
    command: number
    link: number
  }
  for (const kind of kinds) {
    const total = totals[kind]
    const denom = total.tp + total.fp
    precision[kind] = denom === 0 ? 1 : total.tp / denom
  }
  const falsePositives = rows.reduce((sum, row) => sum + row.falsePositives, 0)
  const passed =
    falsePositives === 0 &&
    precision.todo >= READING_EVAL_MIN_PRECISION &&
    precision.command >= READING_EVAL_MIN_PRECISION &&
    precision.link >= READING_EVAL_MIN_PRECISION
  return {
    cases: rows,
    precision,
    falsePositives,
    gate: { passed, falsePositives, precision },
  }
}
