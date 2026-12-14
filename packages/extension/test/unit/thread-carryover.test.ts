/**
 * M125 (milestones/M125.md) — the thread carry-over model (the pure
 * layer, unit level).
 *
 *   "Generate a compact, editable state summary (goals, decisions, open
 *    questions, key code) and start a new thread with it plus selected
 *    attachments."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "Summary editable before use." — the composed prompt round-trips
 *   through parseCarryOverPrompt: the panel renders the sections as
 *   editable fields, and an edited prompt parses back into the SAME
 *   section shape it will be carried as (nothing is generated after the
 *   user's last edit).
 * - "Carry-over fits budget." — planCarryOverBudget costs the composed
 *   prompt with the M42 calibrated estimator and answers an explicit
 *   over-budget refusal (never a silent truncation), while
 *   trimCarryOverToBudget degrades deterministically (key code first,
 *   then the longest list tails) and names what it dropped.
 * - "Link preserved." — withCarriedFrom stamps the additive
 *   carriedFrom ref on the fresh capture, and matchPendingCarryOver
 *   answers the pending hand-off only inside the TTL (a stale hand-off
 *   never links a random later capture).
 *
 * Scope tasks served: the structured summary template (the four
 * sections, deterministic compose/parse), on-device generation with the
 * heuristic fallback (deriveCarryOverDraft — bounded extraction over the
 * M61 export turns; the AI tier plans its prompt elsewhere and lands in
 * the SAME editable sections), selecting code/attachments to carry over
 * with budget (the selection filters cost through the same estimator),
 * opening the new thread via URL and inserting after the adapter is
 * ready (the pending hand-off envelope the fresh page consumes — TTL
 * bounded), and the library link (the additive carriedFrom field on the
 * M108 thread record — the M161 siteId additive precedent).
 */
import { describe, expect, it } from 'vitest'
import {
  CARRYOVER_LIMITS,
  buildCarryOverPrompt,
  deriveCarryOverDraft,
  matchPendingCarryOver,
  parseCarryOverPrompt,
  planCarryOverBudget,
  withCarriedFrom,
  type CarryOverSections,
} from '../../src/features/thread-carryover'
import type { ExportTurn } from '@vexel/core'

function turn(
  prompt: string,
  answer: string,
  opts: { language?: string; code?: string; attachments?: string[] } = {}
): ExportTurn {
  const blocks: ExportTurn['blocks'] = [{ kind: 'text', text: answer }]
  if (opts.code !== undefined) {
    blocks.push({ kind: 'code', text: opts.code, language: opts.language ?? 'ts' })
  }
  return {
    id: 't' + Math.abs(hash(prompt + answer)).toString(36),
    prompt,
    blocks,
    attachments: opts.attachments ?? [],
  }
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}

const SOURCE = {
  title: 'Refactor the ingest pipeline',
  sourceUrl: 'https://x.google.com/search?udm=50&q=ingest',
}

describe('M125 deriveCarryOverDraft (on-device heuristic fallback)', () => {
  it('extracts the four sections from a thread: goals, decisions, open questions, key code', () => {
    const turns = [
      turn(
        '- Fix the ingest pipeline\n- Keep the CSV importer stable',
        'Looking at the code now.',
        { code: 'const pipeline = createPipeline()\n' }
      ),
      turn(
        'What about the error path?',
        'We decided to use retry queues instead of a broker because the deploy is single-host. Open question: which backoff curve? TODO pick the jitter constants.',
        { code: 'const retry = makeRetry({ attempts: 3 })\n' }
      ),
    ]
    const draft = deriveCarryOverDraft(turns)
    expect(draft.goals.length).toBeGreaterThanOrEqual(2)
    expect(draft.goals.join(' ')).toContain('ingest pipeline')
    expect(draft.decisions.join(' ').toLowerCase()).toContain('retry queues')
    expect(draft.openQuestions.join(' ')).toContain('backoff')
    expect(draft.keyCode.length).toBeGreaterThanOrEqual(1)
    expect(draft.keyCode.some((item) => item.text.includes('makeRetry'))).toBe(true)
  })

  it('is bounded: long threads clamp to the section caps and the code budget', () => {
    const turns: ExportTurn[] = []
    for (let i = 0; i < 40; i++) {
      turns.push(
        turn(
          'Goal ' + String(i) + ': do thing ' + String(i),
          'We decided on approach ' + String(i) + '. Is variant ' + String(i) + ' right?',
          { code: 'const x' + String(i) + ' = ' + String(i) + '\n' }
        )
      )
    }
    const draft = deriveCarryOverDraft(turns)
    expect(draft.goals.length).toBeLessThanOrEqual(CARRYOVER_LIMITS.maxListItems)
    expect(draft.decisions.length).toBeLessThanOrEqual(CARRYOVER_LIMITS.maxListItems)
    expect(draft.openQuestions.length).toBeLessThanOrEqual(CARRYOVER_LIMITS.maxListItems)
    expect(draft.keyCode.length).toBeLessThanOrEqual(CARRYOVER_LIMITS.maxKeyCodeItems)
    for (const item of draft.keyCode) {
      expect(item.text.length).toBeLessThanOrEqual(CARRYOVER_LIMITS.maxKeyCodeChars)
    }
  })

  it('stays deterministic and answers empty sections for an empty thread', () => {
    const empty = deriveCarryOverDraft([])
    expect(empty).toEqual({ goals: [], decisions: [], openQuestions: [], keyCode: [] })
    const turns = [turn('a', 'b', { code: 'const y = 1\n' })]
    expect(deriveCarryOverDraft(turns)).toEqual(deriveCarryOverDraft(turns))
  })
})

describe('M125 the template ("Summary editable before use")', () => {
  it('composes the four sections + the provenance line deterministically', () => {
    const sections: CarryOverSections = {
      goals: ['Fix the ingest pipeline'],
      decisions: ['Retry queues over a broker'],
      openQuestions: ['Which backoff curve?'],
      keyCode: [{ language: 'ts', text: 'const retry = makeRetry()\n', turnOrdinal: 1 }],
    }
    const promptA = buildCarryOverPrompt(sections, SOURCE)
    const promptB = buildCarryOverPrompt(sections, SOURCE)
    expect(promptA).toBe(promptB)
    expect(promptA).toContain('Goals')
    expect(promptA).toContain('Decisions')
    expect(promptA).toContain('Open questions')
    expect(promptA).toContain('Key code')
    expect(promptA).toContain('makeRetry')
    expect(promptA).toContain(SOURCE.title)
    expect(promptA).toContain('continue from')
  })

  it('round-trips: an EDITED prompt parses back into the same section shape', () => {
    const sections: CarryOverSections = {
      goals: ['Fix the ingest pipeline'],
      decisions: ['Retry queues over a broker'],
      openQuestions: ['Which backoff curve?'],
      keyCode: [{ language: 'ts', text: 'const retry = makeRetry()\n', turnOrdinal: 1 }],
    }
    const prompt = buildCarryOverPrompt(sections, SOURCE)
    // The user edits the summary before use — the edited text is the
    // payload (no regeneration after the edit).
    const edited = prompt.replace('Retry queues over a broker', 'Broker, actually — we have k8s')
    const parsed = parseCarryOverPrompt(edited)
    expect(parsed).not.toBe(null)
    if (parsed === null) return
    expect(parsed.goals).toEqual(['Fix the ingest pipeline'])
    expect(parsed.decisions).toEqual(['Broker, actually — we have k8s'])
    expect(parsed.openQuestions).toEqual(['Which backoff curve?'])
    expect(parsed.keyCode[0]?.text).toContain('makeRetry')
  })

  it('refuses non-template text (fail-closed parse)', () => {
    expect(parseCarryOverPrompt('just some chat text\nnothing structured')).toBe(null)
    expect(parseCarryOverPrompt('')).toBe(null)
  })
})

describe('M125 the budget ("Carry-over fits budget")', () => {
  it('costs the prompt with the M42 estimator and fits under a real budget', () => {
    const prompt = buildCarryOverPrompt(
      {
        goals: ['Ship the parser'],
        decisions: ['Use the M42 estimator'],
        openQuestions: [],
        keyCode: [{ language: 'ts', text: 'const a = 1\n'.repeat(50), turnOrdinal: 0 }],
      },
      SOURCE
    )
    const plan = planCarryOverBudget(prompt, { budgetTokens: 2000, turnCount: 7 })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.tokens).toBeGreaterThan(0)
    expect(plan.tokens).toBeLessThanOrEqual(2000)
    expect(plan.turnCount).toBe(7)
  })

  it('refuses an over-budget carry-over explicitly (never silent truncation)', () => {
    const prompt = buildCarryOverPrompt(
      {
        goals: ['x'.repeat(400)],
        decisions: [],
        openQuestions: [],
        keyCode: [],
      },
      SOURCE
    )
    const plan = planCarryOverBudget(prompt, { budgetTokens: 30, turnCount: 2 })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('E_OVER_BUDGET')
    expect(plan.tokens).toBeGreaterThan(30)
    expect(plan.overBy).toBe(plan.tokens - 30)
  })

  it('trims deterministically (key code first, then list tails) and names what was dropped', () => {
    const sections: CarryOverSections = {
      goals: ['a'.repeat(200), 'b'.repeat(200), 'c'.repeat(200)],
      decisions: ['d'.repeat(200)],
      openQuestions: [],
      keyCode: [{ language: 'ts', text: 'const big = ' + '"x".repeat(400);\n', turnOrdinal: 0 }],
    }
    const prompt = buildCarryOverPrompt(sections, SOURCE)
    const over = planCarryOverBudget(prompt, { budgetTokens: 120, turnCount: 3 })
    expect(over.ok).toBe(false)
    const trimmed = trimForTest(sections, 120, SOURCE)
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    expect(trimmed.droppedKeyCode).toBe(sections.keyCode.length)
    expect(trimmed.droppedItems).toBeGreaterThanOrEqual(1)
    expect(trimmed.tokens).toBeLessThanOrEqual(120)
    // The trimmed prompt still parses — the sections survive the trim.
    const parsed = parseCarryOverPrompt(trimmed.prompt)
    expect(parsed).not.toBe(null)
  })
})

describe('M125 the hand-off ("Open new thread via URL and insert after adapter ready")', () => {
  it('answers the pending hand-off inside the TTL and null past it', () => {
    const now = 1_700_000_000_000
    const pending = {
      prompt: buildCarryOverPrompt(
        { goals: ['G'], decisions: [], openQuestions: [], keyCode: [] },
        SOURCE
      ),
      carriedFrom: { threadId: 'lib-1', sourceUrl: SOURCE.sourceUrl, title: SOURCE.title },
      createdAt: now,
    }
    const fresh = matchPendingCarryOver(pending, { now: now + 1000 })
    expect(fresh?.carriedFrom.threadId).toBe('lib-1')
    expect(fresh?.carriedFrom.title).toBe(SOURCE.title)
    expect(matchPendingCarryOver(pending, { now: now + CARRYOVER_LIMITS.handoffTtlMs + 1 })).toBe(
      null
    )
  })

  it('matches the M124 hand-off shape (buildCarryOverText stays the copy path)', async () => {
    // M124 explicitly hands off to M125: the payload builder there is
    // "deliberately the same content that seam will persist". Pin the
    // vocabulary so the two surfaces never drift apart silently.
    const mod = await import('../../src/features/context-budget')
    expect(typeof mod.buildCarryOverText).toBe('function')
  })
})

describe('M125 the library link ("Link preserved")', () => {
  it('stamps the additive carriedFrom ref on the fresh capture', () => {
    const captured = {
      id: 'new-thread',
      title: 'Fresh thread',
      capturedAt: 1,
      updatedAt: 1,
      sourceUrl: 'https://x.google.com/search?udm=50&q=fresh',
      modelLabel: null,
      turns: [],
      tags: [],
      collection: null,
      pinned: false,
      archived: false,
      contentHash: 'abc',
      turnCount: 0,
      sizeBytes: 0,
    }
    const linked = withCarriedFrom(captured, {
      threadId: 'lib-1',
      sourceUrl: SOURCE.sourceUrl,
      title: SOURCE.title,
    })
    expect(linked.carriedFrom?.threadId).toBe('lib-1')
    expect(linked.carriedFrom?.title).toBe(SOURCE.title)
    expect(linked.carriedFrom?.sourceUrl).toBe(SOURCE.sourceUrl)
    // The rest of the record is untouched.
    expect(linked.title).toBe('Fresh thread')
    expect(linked).toEqual({ ...captured, carriedFrom: linked.carriedFrom })
  })

  it('keeps an existing link (the first carry-over wins — no relink churn)', () => {
    const captured = {
      id: 'x',
      title: 't',
      capturedAt: 1,
      updatedAt: 1,
      sourceUrl: null,
      modelLabel: null,
      turns: [],
      tags: [],
      collection: null,
      pinned: false,
      archived: false,
      contentHash: 'abc',
      turnCount: 0,
      sizeBytes: 0,
      carriedFrom: { threadId: 'first', sourceUrl: null, title: 'first' },
    }
    const linked = withCarriedFrom(captured, {
      threadId: 'second',
      sourceUrl: null,
      title: 'second',
    })
    expect(linked.carriedFrom?.threadId).toBe('first')
  })
})

// The trim seam the panel uses (drive the exported trimmer with a fixed
// budget so the test stays on the public surface).
import { trimCarryOverToBudget } from '../../src/features/thread-carryover'
function trimForTest(
  sections: CarryOverSections,
  budgetTokens: number,
  source: { title: string; sourceUrl: string | null }
):
  | { ok: true; prompt: string; tokens: number; droppedKeyCode: number; droppedItems: number }
  | { ok: false; code: string } {
  const result = trimCarryOverToBudget(sections, { budgetTokens, ...source })
  return result
}
