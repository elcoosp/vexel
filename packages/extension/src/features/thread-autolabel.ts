/**
 * thread-autolabel — the M110 pure auto-label layer.
 *
 *   M110 (milestones/M110.md): "Generate concise titles, summaries and
 *   tags for library threads with on-device models, always editable and
 *   attributable."
 *   Scope: "Prompt templates per task with length limits and language
 *   awareness." / "Queueing with idle-time scheduling and cancellation." /
 *   "Provenance marker (`auto`/`edited`) in data." / "Quality eval with
 *   human-rated sample." / "Fallback to heuristic titles."
 *   Acceptance criteria pinned here:
 *   - "Titles rated acceptable ≥ 85% in eval." → runAutoLabelEval replays
 *     the human-rated sample through the engine and reports the ratio;
 *     the unit suite asserts the bar over the heuristic engine that ships.
 *   - "Never overwrites user edits." → applyAutoLabels refuses every label
 *     whose provenance is `edited`; planRenameThread/planSetSummary mark
 *     the user's writes `edited` in thread-library.ts.
 *   - "Works offline." → the heuristic engine (deriveThreadTitle title,
 *     first-sentences summary, term-frequency tags) fills every label with
 *     zero network primitives; the module is scanned against
 *     AI_EGRESS_BLOCKED_PATTERNS by the unit suite.
 *
 * Pure logic only (no chrome.*, no DOM, no Worker — exactly the
 * thread-library.ts discipline): the background manager, the routes and
 * the library panel share one seam and the tests pin the decision tables.
 * The AI tier (native built-in model via the M105 `ai.run` seam) is the
 * manager's choice; this module owns the templates, the sanitizers, the
 * queue, the apply table, the heuristics and the eval.
 */
import {
  deriveThreadTitle,
  LIBRARY_SUMMARY_LENGTH_MAX,
  LIBRARY_TITLE_LENGTH_MAX,
  normalizeTag,
  type LibraryThreadV1,
} from './thread-library.ts'
import { decideGovernor, type GovernorInputs } from './ai-capability.ts'
import { tokenizeForSearch } from './library-search.ts'
import type { ExportTurn } from '@vexel/core'

// ---------------------------------------------------------------------------
// Vocabulary + caps
// ---------------------------------------------------------------------------

/** The three labels M110 generates for a library thread. */
export type AutoLabelTaskId = 'title' | 'summary' | 'tags'

export type AutoLabelEngine = 'ai' | 'heuristic'

/** The generated summary rides the library's summary clamp. */
export const AUTOLABEL_SUMMARY_LENGTH_MAX = LIBRARY_SUMMARY_LENGTH_MAX
/** At most five machine tags per thread (the user's own tags are separate). */
export const AUTOLABEL_TAGS_MAX = 5
/** The AI input is a bounded thread flatten — prompt economy on-device. */
export const AUTOLABEL_TEXT_CHARS = 6000

// ---------------------------------------------------------------------------
// The thread → text seam (shared by the prompts and the heuristics)
// ---------------------------------------------------------------------------

/**
 * Flatten a thread into the text the prompts and the heuristic tagger
 * consume: prompts and block texts, each block clipped, capped at
 * AUTOLABEL_TEXT_CHARS (mirrors the M106 threadEmbeddingText discipline).
 */
export function autoLabelThreadText(
  turns: readonly ExportTurn[],
  maxChars: number = AUTOLABEL_TEXT_CHARS
): string {
  const parts: string[] = []
  let total = 0
  const push = (piece: string): void => {
    if (total >= maxChars) return
    const room = maxChars - total
    parts.push(piece.length > room ? piece.slice(0, room) : piece)
    total += parts[parts.length - 1]!.length
  }
  for (const turn of turns) {
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') push(prompt)
    for (const block of turn.blocks) {
      const text = block.text.trim()
      if (text === '') continue
      push(text.length > 600 ? text.slice(0, 600) : text)
    }
  }
  return parts.join('\n')
}

// ---------------------------------------------------------------------------
// Prompt templates per task (length limits + language awareness)
// ---------------------------------------------------------------------------

export interface AutoLabelPromptSpec {
  task: AutoLabelTaskId
  prompt: string
  /** The output clamp the sanitizer enforces on the model's reply. */
  maxChars: number
}

const TASK_LIMITS: Record<AutoLabelTaskId, number> = {
  title: LIBRARY_TITLE_LENGTH_MAX,
  summary: AUTOLABEL_SUMMARY_LENGTH_MAX,
  tags: 200,
}

/**
 * The per-task template. `locale` is the UI language tag; the template
 * pins the response language to the THREAD's own language (language
 * awareness — a French thread gets a French title regardless of the UI
 * locale) and the length limit the sanitizer enforces.
 */
export function buildAutoLabelPrompt(
  task: AutoLabelTaskId,
  threadText: string,
  opts: { locale?: string } = {}
): AutoLabelPromptSpec {
  const locale = opts.locale ?? 'en'
  const limit = TASK_LIMITS[task]
  const capped =
    threadText.length > AUTOLABEL_TEXT_CHARS
      ? threadText.slice(0, AUTOLABEL_TEXT_CHARS)
      : threadText
  let instruction: string
  if (task === 'title') {
    instruction =
      'Generate ONE concise thread title of at most ' +
      limit +
      " characters for the saved conversation below. Write the title in the conversation's own language (" +
      locale +
      '). Reply with the title line only — no quotes, no explanation.'
  } else if (task === 'summary') {
    instruction =
      'Summarize the saved conversation below in ONE paragraph of at most ' +
      limit +
      " characters. Write the summary in the conversation's own language (" +
      locale +
      '). Reply with the summary text only — no preamble, no lists.'
  } else {
    instruction =
      'Extract up to ' +
      AUTOLABEL_TAGS_MAX +
      " lowercase kebab-case topic tags for the saved conversation below. Write the tags in the conversation's own language (" +
      locale +
      '). Reply with a JSON array of strings only — no explanation.'
  }
  return {
    task,
    prompt: instruction + '\n\n<thread>\n' + capped + '\n</thread>',
    maxChars: limit,
  }
}

// ---------------------------------------------------------------------------
// Sanitizers (the model's reply never lands raw)
// ---------------------------------------------------------------------------

function clipTo(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max - 1).trimEnd() + '…'
}

/**
 * Clamp a generated title: strip wrapping quotes/markdown, collapse
 * whitespace and newlines, enforce the 80-char cap. An empty result stays
 * empty — the apply table skips it instead of blanking the label.
 */
export function sanitizeGeneratedTitle(raw: string): string {
  let text = raw.trim()
  // The guillemets/curly quotes are escape-assembled (M0.3 BUG-31: no
  // accented/non-ASCII literals in shipped string literals).
  const guillemetOpen = '\u00ab'
  const guillemetClose = '\u00bb'
  const curlyOpen = '\u201c'
  const curlyClose = '\u201d'
  const wrapPairs: Array<[string, string]> = [
    ['"', '"'],
    [guillemetOpen, guillemetClose],
    [curlyOpen, curlyClose],
  ]
  for (const [open, close] of wrapPairs) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(1, -1).trim()
      break
    }
  }
  text = text.replace(/^#+\s*/, '')
  text = text.replace(/\s+/g, ' ').trim()
  return clipTo(text, LIBRARY_TITLE_LENGTH_MAX)
}

/**
 * Clamp generated tags: each input is either a JSON array literal (the
 * tags template's reply shape) or a single tag; every tag goes through
 * the M108 normalizer, dedupes, and the set caps at AUTOLABEL_TAGS_MAX.
 */
export function sanitizeGeneratedTags(raw: readonly string[]): string[] {
  const out: string[] = []
  for (const entry of raw) {
    let candidates: string[]
    const trimmed = entry.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        candidates = Array.isArray(parsed)
          ? parsed.filter((t): t is string => typeof t === 'string')
          : []
      } catch {
        candidates = [trimmed]
      }
    } else {
      candidates = trimmed.length === 0 ? [] : [trimmed]
    }
    for (const candidate of candidates) {
      const tag = normalizeTag(candidate)
      if (tag === '' || out.includes(tag)) continue
      out.push(tag)
      if (out.length >= AUTOLABEL_TAGS_MAX) return out
    }
  }
  return out
}

function clipSummary(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (text === '') return ''
  return clipTo(text, AUTOLABEL_SUMMARY_LENGTH_MAX)
}

/** Clamp a generated summary to the 280-char line (whitespace-collapsed). */
export function sanitizeGeneratedSummary(raw: string): string {
  return clipSummary(raw)
}

// ---------------------------------------------------------------------------
// The heuristic engine (the offline fallback)
// ---------------------------------------------------------------------------

/** The M108 title heuristic IS the fallback title generator. */
export function heuristicThreadTitle(turns: readonly ExportTurn[]): string {
  return deriveThreadTitle(turns)
}

const SENTENCE_SPLIT = /(?<=[.!?。！？])\s+/

/**
 * The fallback summary: the first non-empty text block's first two
 * sentences (prompt fallback when a thread has no prose), whitespace-
 * collapsed and clamped. Deterministic, offline, no engine needed.
 */
export function heuristicThreadSummary(turns: readonly ExportTurn[]): string {
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'code') continue
      const text = block.text.replace(/\s+/g, ' ').trim()
      if (text === '') continue
      const sentences = text.split(SENTENCE_SPLIT).filter((s) => s.length > 0)
      const head = sentences.slice(0, 2).join(' ')
      return clipSummary(head)
    }
  }
  for (const turn of turns) {
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') return clipSummary(prompt)
  }
  return ''
}

/** Content-word stopword set for the tagger (the M109 discipline, smaller). */
const TAG_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'what',
  'how',
  'why',
  'when',
  'which',
  'does',
  'your',
  'from',
  'into',
  'have',
  'best',
  'way',
  'want',
  'need',
  'make',
  'there',
  'should',
  'could',
  'would',
  'about',
  'after',
  'before',
  'some',
  'just',
  'like',
  'than',
  'then',
  'them',
  'they',
  'will',
  'been',
  'also',
  'over',
  'under',
  'work',
  'works',
  'question',
])

const WORD_RE = /[\p{L}\p{N}]+/gu

/**
 * The fallback tagger: the most frequent content words over prompts and
 * prose blocks (the M108 normalizer output), plus the code-block languages
 * (they are the cheapest reliable topic tags). Deterministic, offline.
 */
export function heuristicThreadTags(
  turns: readonly ExportTurn[],
  opts: { max?: number } = {}
): string[] {
  const max = opts.max ?? AUTOLABEL_TAGS_MAX
  const freq = new Map<string, number>()
  for (const turn of turns) {
    const sources: string[] = []
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') sources.push(prompt)
    for (const block of turn.blocks) {
      if (block.kind === 'code') continue
      const text = block.text.trim()
      if (text !== '') sources.push(text)
    }
    for (const source of sources) {
      for (const match of source.toLowerCase().matchAll(WORD_RE)) {
        const word = match[0]
        if (!word || word.length < 4 || TAG_STOPWORDS.has(word)) continue
        freq.set(word, (freq.get(word) ?? 0) + 1)
      }
    }
  }
  const out: string[] = []
  const ranked = [...freq.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  for (const [word] of ranked) {
    const tag = normalizeTag(word)
    if (tag === '' || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= max) return out
  }
  if (out.length < max) {
    for (const turn of turns) {
      for (const block of turn.blocks) {
        if (block.kind !== 'code' || !block.language) continue
        const tag = normalizeTag(block.language)
        if (tag === '' || out.includes(tag)) continue
        out.push(tag)
        if (out.length >= max) return out
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Queue planning (idle-time scheduling inputs) + cancellation support
// ---------------------------------------------------------------------------

export interface AutoLabelCandidate {
  id: string
  /** The labels this thread is missing, in task order. */
  needs: AutoLabelTaskId[]
}

/**
 * The queue planner: a thread needs `title` while its provenance is
 * absent (the M108 derived state), `summary` while it has none, and
 * `tags` while none were attempted. An `edited` label NEVER re-enters the
 * queue ("Never overwrites user edits."); an `auto` label is done (the
 * refresh path goes through applyAutoLabels directly, not the queue).
 * `maxPerRun` bounds a batch — the manager's idle slice size.
 */
export function planAutoLabelQueue(
  threads: readonly LibraryThreadV1[],
  opts: { maxPerRun?: number } = {}
): AutoLabelCandidate[] {
  const out: AutoLabelCandidate[] = []
  for (const thread of threads) {
    const needs: AutoLabelTaskId[] = []
    if (thread.titleProvenance == null) needs.push('title')
    if (thread.summary == null) needs.push('summary')
    if (thread.tagsProvenance == null) needs.push('tags')
    if (needs.length > 0) out.push({ id: thread.id, needs })
  }
  return opts.maxPerRun !== undefined ? out.slice(0, opts.maxPerRun) : out
}

export type AutoLabelStartDecision =
  | { ok: true }
  | {
      ok: false
      reason: 'disabled' | 'no-pending' | 'busy' | 'not-idle' | 'governor-blocked'
    }

/**
 * The idle-start decision table: the queue may start only when the
 * opt-in is on, work is pending, no batch is running, the host is idle,
 * and the M105 resource governor allows it (battery / data-saver).
 */
export function decideAutoLabelStart(inputs: {
  enabled: boolean
  pending: number
  running: boolean
  idle: boolean
  governor: GovernorInputs
}): AutoLabelStartDecision {
  if (!inputs.enabled) return { ok: false, reason: 'disabled' }
  if (inputs.pending === 0) return { ok: false, reason: 'no-pending' }
  if (inputs.running) return { ok: false, reason: 'busy' }
  if (!inputs.idle) return { ok: false, reason: 'not-idle' }
  if (!decideGovernor(inputs.governor).ok) return { ok: false, reason: 'governor-blocked' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// The apply table (provenance-aware, user edits are sacred)
// ---------------------------------------------------------------------------

export interface AutoLabelPatch {
  title?: { value: string; engine: AutoLabelEngine }
  summary?: { value: string; engine: AutoLabelEngine }
  tags?: { value: string[]; engine: AutoLabelEngine }
}

export interface AutoLabelSkip {
  task: AutoLabelTaskId
  reason: 'edited-title' | 'edited-summary' | 'edited-tags' | 'empty-value'
}

export type AutoLabelApplyResult =
  | {
      ok: true
      threads: LibraryThreadV1[]
      applied: AutoLabelTaskId[]
      skipped: AutoLabelSkip[]
    }
  | { ok: false; reason: 'unknown-thread' }

/**
 * The provenance decision table, per task in patch order:
 * - the thread's `edited` label is NEVER overwritten (acceptance 2) — the
 *   patch answers a typed skip instead;
 * - an empty generated value is skipped, never blank a label;
 * - otherwise the sanitized value lands with provenance `auto` (an `auto`
 *   label may be refreshed — regenerating over an `auto` label is the
 *   panel's explicit action).
 * The user's own M108 `tags` list is untouched: machine tags land in
 * `autoTags` only.
 */
export function applyAutoLabels(
  threads: readonly LibraryThreadV1[],
  id: string,
  patch: AutoLabelPatch,
  opts: { now: number }
): AutoLabelApplyResult {
  const index = threads.findIndex((t) => t.id === id)
  if (index < 0) return { ok: false, reason: 'unknown-thread' }
  const thread = threads[index]!
  const applied: AutoLabelTaskId[] = []
  const skipped: AutoLabelSkip[] = []
  const next: LibraryThreadV1 = { ...thread }

  if (patch.title) {
    if (thread.titleProvenance === 'edited') {
      skipped.push({ task: 'title', reason: 'edited-title' })
    } else {
      const value = sanitizeGeneratedTitle(patch.title.value)
      if (value === '') {
        skipped.push({ task: 'title', reason: 'empty-value' })
      } else {
        next.title = value
        next.titleProvenance = 'auto'
        applied.push('title')
      }
    }
  }
  if (patch.summary) {
    if (thread.summaryProvenance === 'edited') {
      skipped.push({ task: 'summary', reason: 'edited-summary' })
    } else {
      const value = sanitizeGeneratedSummary(patch.summary.value)
      if (value === '') {
        skipped.push({ task: 'summary', reason: 'empty-value' })
      } else {
        next.summary = value
        next.summaryProvenance = 'auto'
        applied.push('summary')
      }
    }
  }
  if (patch.tags) {
    if (thread.tagsProvenance === 'edited') {
      skipped.push({ task: 'tags', reason: 'edited-tags' })
    } else {
      const value = sanitizeGeneratedTags(patch.tags.value)
      if (value.length === 0) {
        skipped.push({ task: 'tags', reason: 'empty-value' })
      } else {
        next.autoTags = value
        next.tagsProvenance = 'auto'
        applied.push('tags')
      }
    }
  }

  if (applied.length === 0) {
    return { ok: true, threads: [...threads], applied, skipped }
  }
  next.updatedAt = opts.now
  const out = [...threads]
  out[index] = next
  return { ok: true, threads: out, applied, skipped }
}

/**
 * Record that a label task was ATTEMPTED and produced nothing usable —
 * the provenance marker flips to `auto` with the current label kept, so
 * the queue stops re-selecting the thread without fabricating content
 * (the M106 re-embed progress semantics: attempted ≠ pending).
 */
export function markLabelAttempt(
  threads: readonly LibraryThreadV1[],
  id: string,
  task: AutoLabelTaskId,
  now: number
): LibraryThreadV1[] {
  return threads.map((thread) => {
    if (thread.id !== id) return thread
    const next = { ...thread, updatedAt: now }
    if (task === 'title' && thread.titleProvenance == null) next.titleProvenance = 'auto'
    if (task === 'summary' && thread.summary == null) {
      next.summary = ''
      next.summaryProvenance = 'auto'
    }
    if (task === 'tags' && thread.tagsProvenance == null) {
      next.autoTags = []
      next.tagsProvenance = 'auto'
    }
    return next
  })
}

// ---------------------------------------------------------------------------
// Quality eval (scope: "Quality eval with human-rated sample")
// ---------------------------------------------------------------------------

export interface AutoLabelEvalCase {
  id: string
  turns: ExportTurn[]
  /** The human-rated acceptable titles for this thread's content. */
  acceptable: readonly string[]
}

export interface AutoLabelEvalRow {
  id: string
  title: string
  score: number
  acceptable: boolean
}

export interface AutoLabelEvalReport {
  cases: number
  acceptable: number
  ratio: number
  threshold: number
  perCase: AutoLabelEvalRow[]
}

/** Token-overlap (Jaccard) between the generated title and a rated one. */
function titleOverlap(a: string, b: string): number {
  const left = new Set(tokenizeForSearch(a))
  const right = new Set(tokenizeForSearch(b))
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const term of left) {
    if (right.has(term)) shared += 1
  }
  return shared / (left.size + right.size - shared)
}

const TITLE_NEAR_DUPLICATE_OVERLAP = 0.5

/**
 * Replay the rated sample through a title generator and report the
 * acceptable ratio. A generated title counts when it equals a rated
 * title (case-insensitive) or is a near-duplicate by token overlap —
 * the same discipline as the M51 corpus (produced vs rated expected).
 */
export function runAutoLabelEval(
  cases: readonly AutoLabelEvalCase[],
  opts: {
    threshold?: number
    generate?: (turns: readonly ExportTurn[]) => string
  } = {}
): AutoLabelEvalReport {
  const threshold = opts.threshold ?? 0.85
  const generate = opts.generate ?? heuristicThreadTitle
  const perCase: AutoLabelEvalRow[] = []
  let acceptable = 0
  for (const testCase of cases) {
    const title = generate(testCase.turns)
    let score = 0
    let ok = false
    for (const rated of testCase.acceptable) {
      if (rated.trim().toLowerCase() === title.trim().toLowerCase()) {
        score = 1
        ok = true
        break
      }
      const overlap = titleOverlap(title, rated)
      if (overlap > score) score = overlap
      if (overlap >= TITLE_NEAR_DUPLICATE_OVERLAP) ok = true
    }
    if (ok) acceptable += 1
    perCase.push({ id: testCase.id, title, score, acceptable: ok })
  }
  const ratio = cases.length === 0 ? 0 : acceptable / cases.length
  return { cases: cases.length, acceptable, ratio, threshold, perCase }
}
