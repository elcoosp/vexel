/**
 * thread-carryover — the M125 thread carry-over model (pure layer).
 *
 * M125 (milestones/M125.md): "Generate a compact, editable state
 * summary (goals, decisions, open questions, key code) and start a new
 * thread with it plus selected attachments."
 *
 * Acceptance criteria encoded here (milestones/M125.md, quoted verbatim):
 * - "Summary editable before use." — the composed prompt is THE payload:
 *   buildCarryOverPrompt renders the four sections into the deterministic
 *   template, parseCarryOverPrompt parses an (edited) prompt back into
 *   the same section shape, and nothing regenerates after the user's
 *   last edit. A non-template text refuses to parse (fail-closed) — the
 *   panel keeps its local edit state instead of guessing.
 * - "Carry-over fits budget." — planCarryOverBudget costs the composed
 *   prompt with the M42 calibrated estimator (estimateTokens) against
 *   the caller's budget and answers an explicit E_OVER_BUDGET refusal;
 *   trimCarryOverToBudget degrades deterministically (key code items
 *   first — they dominate the byte count — then the longest list tails)
 *   and NAMES what it dropped. Silence is never an option here.
 * - "Link preserved." — the pending hand-off envelope
 *   (matchPendingCarryOver, TTL-bounded by CARRYOVER_LIMITS.handoffTtlMs)
 *   survives the new-thread navigation, and withCarriedFrom stamps the
 *   additive `carriedFrom` ref on the fresh library capture (the M161
 *   siteId additive precedent: optional, fail-closed validated at the
 *   store layer, first link wins — no relink churn).
 *
 * Scope tasks served: the structured summary template (the four plan
 * sections), on-device generation with heuristic fallback
 * (deriveCarryOverDraft — bounded, deterministic extraction over the
 * M61 export turns; the heuristic is the baseline, exactly like the
 * M110 auto-label engine, and its output lands in the SAME editable
 * sections an AI tier would fill), selecting code/attachments to carry
 * over with budget (the selection rides the same estimator through
 * composeCarryOverPrompt over the EDITED sections), opening the new
 * thread via URL and inserting after the adapter is ready (the pending
 * hand-off is the envelope the fresh page's content script consumes —
 * the URL seam is ai-mode-url's newAiModeThreadUrl(), the insert seam is
 * the M87 `vexel-template-insert` event; both stay out of this module —
 * pure logic only, no DOM, no storage).
 *
 * "Risk: lost nuance. Mitigation: user review step and original thread
 * link." — the whole design: everything lands in editable fields, and
 * the provenance line carries the original thread's title + URL.
 */
import { estimateTokens } from '@vexel/core'
import type { ExportTurn } from '@vexel/core'

/** The hand-off lives exactly 5 minutes: long enough to cross the
 * navigation + first capture, short enough that a forgotten hand-off
 * never links a random later thread. */
export const CARRYOVER_LIMITS = {
  /** Bounded per-section list length (the compact in "compact"). */
  maxListItems: 6,
  /** The code blocks carried per summary. */
  maxKeyCodeItems: 3,
  /** Each carried code block's clamp. */
  maxKeyCodeChars: 1_200,
  /** Each list line's clamp. */
  maxLineChars: 200,
  /** The bounded thread flatten input (the M110 discipline). */
  maxThreadChars: 6_000,
  /** The composed prompt's hard cap. */
  maxPromptChars: 8_000,
  /** The pending hand-off TTL. */
  handoffTtlMs: 5 * 60_000,
} as const

/** One carried code block (the plan's "key code"). */
export interface CarryOverCodeItem {
  language: string | null
  text: string
  /** The 0-based ordinal of the turn the block came from (provenance). */
  turnOrdinal: number
}

/** The structured summary (the plan's four sections). */
export interface CarryOverSections {
  goals: string[]
  decisions: string[]
  openQuestions: string[]
  keyCode: CarryOverCodeItem[]
}

/** The old-thread link the fresh capture carries ("Link preserved."). */
export interface CarryOverFromRef {
  /** The old thread's library id when it was captured, else null. */
  threadId: string | null
  /** The old thread's URL. */
  sourceUrl: string | null
  /** The old thread's title (the provenance line). */
  title: string
}

/** The pending hand-off envelope the fresh page consumes. */
export interface PendingCarryOver {
  prompt: string
  carriedFrom: CarryOverFromRef
  createdAt: number
}

/** Clamp one list line (whitespace-collapsed, bounded). */
function clampLine(line: string): string {
  const collapsed = line.replace(/\s+/g, ' ').trim()
  return collapsed.length > CARRYOVER_LIMITS.maxLineChars
    ? collapsed.slice(0, CARRYOVER_LIMITS.maxLineChars - 1) + '…'
    : collapsed
}

/** Sentence-ish split (periods, question marks, newlines). */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

const DECISION_RE =
  /\b(?:decided|decision|we(?:'| a)re going with|going with|went with|chose|chosen|instead of|settled on|final approach|approach:|will use|should use)\b/i
/**
 * The M125 heuristic draft: goals from the FIRST user prompt (the task
 * statement lives at the start of a thread), decisions from the answers
 * (decision-verb sentences, newest last), open questions from
 * question-shaped sentences and TODO/TBD markers anywhere, key code from
 * the LAST blocks first (the freshest state wins the cap). Bounded and
 * deterministic — same thread, byte-equal draft.
 */
export function deriveCarryOverDraft(turns: readonly ExportTurn[]): CarryOverSections {
  const goals: string[] = []
  const decisions: string[] = []
  const openQuestions: string[] = []
  const keyCode: CarryOverCodeItem[] = []
  // 1. Goals: the first prompt(s) that carry the task statement.
  for (const turn of turns) {
    if (goals.length >= CARRYOVER_LIMITS.maxListItems) break
    if (turn.prompt === null) continue
    const prompt = turn.prompt.slice(0, CARRYOVER_LIMITS.maxThreadChars)
    for (const line of prompt.split('\n')) {
      if (goals.length >= CARRYOVER_LIMITS.maxListItems) break
      const clamped = clampLine(line.replace(/^[-*•\d.\s]+/, ''))
      if (clamped.length < 3) continue
      if (goals.includes(clamped)) continue
      goals.push(clamped)
    }
    if (goals.length > 0) break
  }
  // 2. Decisions + open questions from the bounded thread text.
  const answerText: string[] = []
  let used = 0
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'code') continue
      if (used >= CARRYOVER_LIMITS.maxThreadChars) break
      answerText.push(block.text.slice(0, CARRYOVER_LIMITS.maxThreadChars - used))
      used += Math.min(block.text.length, CARRYOVER_LIMITS.maxThreadChars - used)
    }
  }
  for (const sentence of sentences(answerText.join('\n'))) {
    if (DECISION_RE.test(sentence) && decisions.length < CARRYOVER_LIMITS.maxListItems) {
      const clamped = clampLine(sentence)
      if (!decisions.includes(clamped)) decisions.push(clamped)
    }
    const questionShaped = sentence.endsWith('?')
    const markerShaped = /\b(?:todo|tbd|open question|unclear|unresolved|to decide)\b/i.test(
      sentence
    )
    if ((questionShaped || markerShaped) && openQuestions.length < CARRYOVER_LIMITS.maxListItems) {
      const clamped = clampLine(sentence)
      if (!openQuestions.includes(clamped) && clamped.length >= 4) openQuestions.push(clamped)
    }
  }
  // 3. Key code: the LAST blocks first (freshest state wins the cap).
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (turn === undefined) continue
    for (let b = turn.blocks.length - 1; b >= 0; b--) {
      if (keyCode.length >= CARRYOVER_LIMITS.maxKeyCodeItems) break
      const block = turn.blocks[b]
      if (block === undefined || block.kind !== 'code') continue
      const text = block.text
      if (text.trim() === '') continue
      const clamped =
        text.length > CARRYOVER_LIMITS.maxKeyCodeChars
          ? text.slice(0, CARRYOVER_LIMITS.maxKeyCodeChars - 1) + '\n…'
          : text
      keyCode.push({
        language: block.language ?? null,
        text: clamped,
        turnOrdinal: i,
      })
    }
    if (keyCode.length >= CARRYOVER_LIMITS.maxKeyCodeItems) break
  }
  return { goals, decisions, openQuestions, keyCode }
}

const SECTION_HEADS = {
  goals: '## Goals',
  decisions: '## Decisions',
  openQuestions: '## Open questions',
  keyCode: '## Key code',
} as const

const SECTION_KEYS = Object.keys(SECTION_HEADS) as Array<keyof typeof SECTION_HEADS>

function renderList(lines: readonly string[]): string {
  if (lines.length === 0) return '- (none)'
  return lines.map((line) => '- ' + line).join('\n')
}

function renderCode(items: readonly CarryOverCodeItem[]): string {
  if (items.length === 0) return '- (none carried)'
  return items.map((item) => '```' + (item.language ?? '') + '\n' + item.text + '\n```').join('\n')
}

/**
 * The deterministic template (the plan's four sections + the provenance
 * line that keeps the original thread one click away). Same sections,
 * same source — byte-equal prompt.
 */
export function buildCarryOverPrompt(
  sections: CarryOverSections,
  source: { title: string; sourceUrl: string | null }
): string {
  const lines: string[] = [
    'Carry-over from "' + source.title + '" — continue from this state:',
    '',
    SECTION_HEADS.goals,
    renderList(sections.goals),
    '',
    SECTION_HEADS.decisions,
    renderList(sections.decisions),
    '',
    SECTION_HEADS.openQuestions,
    renderList(sections.openQuestions),
    '',
    SECTION_HEADS.keyCode,
    renderCode(sections.keyCode),
  ]
  if (source.sourceUrl !== null) {
    lines.push('', 'Original thread: ' + source.sourceUrl)
  }
  const prompt = lines.join('\n')
  return prompt.length > CARRYOVER_LIMITS.maxPromptChars
    ? prompt.slice(0, CARRYOVER_LIMITS.maxPromptChars - 1) + '\n…'
    : prompt
}

/**
 * Parse a (possibly user-edited) template back into the section shape.
 * Fail-closed: text that does not carry the section heads answers null —
 * the caller keeps its own edit state instead of guessing.
 */
export function parseCarryOverPrompt(text: string): CarryOverSections | null {
  if (text.trim() === '') return null
  const sectionOf = (key: keyof typeof SECTION_HEADS): string[] | null => {
    const head = SECTION_HEADS[key]
    const at = text.indexOf(head)
    if (at < 0) return null
    let end = text.length
    for (const other of SECTION_KEYS) {
      if (other === key) continue
      const otherAt = text.indexOf(SECTION_HEADS[other], at + head.length)
      if (otherAt >= 0 && otherAt < end) end = otherAt
    }
    // A trailing "Original thread:" line belongs to no section.
    const originAt = text.indexOf('Original thread:', at + head.length)
    if (originAt >= 0 && originAt < end) end = originAt
    return text
      .slice(at + head.length, end)
      .trim()
      .split('\n')
  }
  const goalsRaw = sectionOf('goals')
  const decisionsRaw = sectionOf('decisions')
  const questionsRaw = sectionOf('openQuestions')
  const codeRaw = sectionOf('keyCode')
  if (goalsRaw === null || decisionsRaw === null || questionsRaw === null || codeRaw === null) {
    return null
  }
  const list = (raw: string[]): string[] =>
    raw
      .map((line) => line.replace(/^-\s?/, '').trim())
      .filter((line) => line !== '' && line !== '(none)')
  const keyCode: CarryOverCodeItem[] = []
  const codeBody = codeRaw.join('\n')
  const fenceRe = /```(\w*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null = fenceRe.exec(codeBody)
  while (match !== null) {
    keyCode.push({
      language: match[1] === '' ? null : (match[1] ?? null),
      text: match[2] ?? '',
      turnOrdinal: 0,
    })
    match = fenceRe.exec(codeBody)
  }
  if (keyCode.length === 0 && codeBody.replace(/^-\s?/, '').trim() !== '') {
    // Unfenced code lines (the user removed the fences) ride as-is.
    const bare = list(codeRaw)
    if (bare.length > 0 && bare[0] !== '(none carried)') {
      keyCode.push({ language: null, text: bare.join('\n'), turnOrdinal: 0 })
    }
  }
  return {
    goals: list(goalsRaw),
    decisions: list(decisionsRaw),
    openQuestions: list(questionsRaw),
    keyCode,
  }
}

export type CarryOverBudgetPlan =
  | { ok: true; tokens: number; budgetTokens: number; turnCount: number }
  | { ok: false; code: 'E_OVER_BUDGET'; tokens: number; budgetTokens: number; overBy: number }

/**
 * The budget gate ("Carry-over fits budget."): cost the composed prompt
 * with the M42 calibrated estimator and answer the honest verdict —
 * over budget is an explicit refusal with the numbers, never a silent
 * truncation.
 */
export function planCarryOverBudget(
  prompt: string,
  opts: { budgetTokens: number; turnCount: number }
): CarryOverBudgetPlan {
  const tokens = Math.max(1, estimateTokens(prompt))
  if (tokens > opts.budgetTokens) {
    return {
      ok: false,
      code: 'E_OVER_BUDGET',
      tokens,
      budgetTokens: opts.budgetTokens,
      overBy: tokens - opts.budgetTokens,
    }
  }
  return { ok: true, tokens, budgetTokens: opts.budgetTokens, turnCount: opts.turnCount }
}

export type CarryOverTrimResult =
  | {
      ok: true
      prompt: string
      tokens: number
      budgetTokens: number
      droppedKeyCode: number
      droppedItems: number
    }
  | { ok: false; code: 'E_OVER_BUDGET'; tokens: number; budgetTokens: number }

/**
 * The deterministic degrade for an over-budget draft: drop key code
 * items first (they dominate the byte count), then trim the LONGEST
 * list tails, until the prompt fits or only the headers remain (an
 * empty-skeleton prompt always fits). Names what was dropped.
 */
export function trimCarryOverToBudget(
  sections: CarryOverSections,
  opts: { budgetTokens: number; title: string; sourceUrl: string | null }
): CarryOverExtract<true> | CarryOverExtract<false> {
  let keyCode = [...sections.keyCode]
  let goals = [...sections.goals]
  let decisions = [...sections.decisions]
  let openQuestions = [...sections.openQuestions]
  let droppedKeyCode = 0
  let droppedItems = 0
  const cost = (): number => {
    const prompt = buildCarryOverPrompt(
      { goals, decisions, openQuestions, keyCode },
      { title: opts.title, sourceUrl: opts.sourceUrl }
    )
    return Math.max(1, estimateTokens(prompt))
  }
  while (cost() > opts.budgetTokens) {
    if (keyCode.length > 0) {
      keyCode.pop()
      droppedKeyCode++
      continue
    }
    const lists = [
      { key: 'goals' as const, items: goals },
      { key: 'decisions' as const, items: decisions },
      { key: 'openQuestions' as const, items: openQuestions },
    ]
    let longest: { key: 'goals' | 'decisions' | 'openQuestions'; at: number; len: number } | null =
      null
    for (const list of lists) {
      for (let i = 0; i < list.items.length; i++) {
        const len = list.items[i]?.length ?? 0
        if (longest === null || len > longest.len) longest = { key: list.key, at: i, len }
      }
    }
    if (longest === null) break
    if (longest.key === 'goals') goals = goals.filter((_, i) => i !== longest?.at)
    if (longest.key === 'decisions') decisions = decisions.filter((_, i) => i !== longest?.at)
    if (longest.key === 'openQuestions') {
      openQuestions = openQuestions.filter((_, i) => i !== longest?.at)
    }
    droppedItems++
  }
  const prompt = buildCarryOverPrompt(
    { goals, decisions, openQuestions, keyCode },
    { title: opts.title, sourceUrl: opts.sourceUrl }
  )
  const tokens = Math.max(1, estimateTokens(prompt))
  if (tokens > opts.budgetTokens) {
    return { ok: false, code: 'E_OVER_BUDGET', tokens, budgetTokens: opts.budgetTokens }
  }
  return { ok: true, prompt, tokens, budgetTokens: opts.budgetTokens, droppedKeyCode, droppedItems }
}

type CarryOverExtract<Ok extends boolean> = Ok extends true
  ? {
      ok: true
      prompt: string
      tokens: number
      budgetTokens: number
      droppedKeyCode: number
      droppedItems: number
    }
  : { ok: false; code: 'E_OVER_BUDGET'; tokens: number; budgetTokens: number }

/**
 * The TTL gate for the pending hand-off: inside the TTL the envelope
 * answers verbatim; past it the hand-off is dead (a stale prompt must
 * never insert into an unrelated later thread).
 */
export function matchPendingCarryOver(
  pending: PendingCarryOver,
  opts: { now: number; ttlMs?: number }
): PendingCarryOver | null {
  const ttl = opts.ttlMs ?? CARRYOVER_LIMITS.handoffTtlMs
  if (opts.now - pending.createdAt > ttl) return null
  return pending
}

/**
 * Stamp the additive carriedFrom ref on the fresh library capture
 * ("Link preserved."). The first link wins — a record that already
 * carries one is returned untouched (no relink churn), and the input
 * record is never mutated.
 */
export function withCarriedFrom<T extends { carriedFrom?: CarryOverFromRef | null }>(
  thread: T,
  ref: CarryOverFromRef
): T {
  if (thread.carriedFrom !== undefined && thread.carriedFrom !== null) return thread
  return { ...thread, carriedFrom: ref }
}
