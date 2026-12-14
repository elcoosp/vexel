/**
 * M125 example — the thread carry-over model without a browser.
 *
 * Drives the pure model the panel and the fresh-page consumer share: the
 * heuristic draft over the M61 export turns (goals from the first
 * prompt, decision-verb sentences from the answers, question-shaped and
 * TODO/TBD lines as open questions, the freshest code blocks as key
 * code), the deterministic template with the provenance line ("Summary
 * editable before use." — compose, EDIT, parse back), the budget gate
 * with the M42 estimator and the explicit over-budget refusal ("Carry-
 * over fits budget."), the deterministic trim that names what it dropped,
 * the TTL-bounded pending hand-off ("Open new thread via URL and insert
 * after adapter ready." — the envelope the fresh page consumes), and the
 * additive carriedFrom stamp ("Link preserved." — first link wins).
 *
 * A real deployment runs this inside the extension: the panel renders
 * the sections as editable fields, the fresh page's content script
 * consumes the hand-off once the composer answers ready, and the
 * background stamps the library link on the fresh capture.
 *
 * Run: node examples/thread-carryover.mts
 */
import {
  CARRYOVER_LIMITS,
  buildCarryOverPrompt,
  deriveCarryOverDraft,
  matchPendingCarryOver,
  parseCarryOverPrompt,
  planCarryOverBudget,
  trimCarryOverToBudget,
  withCarriedFrom,
  type CarryOverSections,
} from '../packages/extension/src/features/thread-carryover.ts'
import type { ExportTurn } from '@vexel/core'

// 1. A small two-turn thread (the shape the M49 response model produces).
const turns: ExportTurn[] = [
  {
    id: 't0',
    prompt: '- Fix the ingest pipeline\n- Keep the CSV importer stable',
    blocks: [{ kind: 'text', text: 'Looking at the code now.' }],
    attachments: [],
  },
  {
    id: 't1',
    prompt: 'What about the error path?',
    blocks: [
      {
        kind: 'text',
        text:
          'We decided to use retry queues instead of a broker because the deploy is ' +
          'single-host. Open question: which backoff curve? TODO pick the jitter constants.',
      },
      { kind: 'code', text: 'const retry = makeRetry({ attempts: 3 })\n', language: 'ts' },
    ],
    attachments: [],
  },
]

const draft = deriveCarryOverDraft(turns)
console.log('[draft]')
console.log('  goals:', JSON.stringify(draft.goals))
console.log('  decisions:', JSON.stringify(draft.decisions))
console.log('  open questions:', JSON.stringify(draft.openQuestions))
console.log('  key code blocks:', draft.keyCode.length, '(freshest first)')

// 2. The template: compose → EDIT → parse (the acceptance bar: "Summary
// editable before use.").
const source = {
  title: 'Refactor the ingest pipeline',
  sourceUrl: 'https://www.google.com/search?udm=50&q=ingest',
}
const prompt = buildCarryOverPrompt(draft, source)
const edited = prompt.replace('retry queues', 'a broker with DLQs')
const parsed = parseCarryOverPrompt(edited)
console.log('\n[edit round trip]')
console.log('  composed chars:', prompt.length)
console.log(
  '  parse back:',
  parsed !== null && parsed.decisions[0]?.includes('broker with DLQs') ? 'OK' : 'MISMATCH'
)
console.log('  unparseable text refuses:', parseCarryOverPrompt('random chat') === null)

// 3. The budget gate + the deterministic trim ("Carry-over fits budget.").
const plan = planCarryOverBudget(edited, { budgetTokens: 128_000, turnCount: 2 })
console.log('\n[budget]')
if (plan.ok) {
  console.log('  tokens:', plan.tokens, 'of', plan.budgetTokens, '— fits, turnCount carried')
} else {
  console.log('  over by', plan.overBy, 'tokens (explicit refusal)')
}
const fat: CarryOverSections = {
  goals: Array.from({ length: 6 }, (_, i) => 'g'.repeat(160) + String(i)),
  decisions: Array.from({ length: 6 }, (_, i) => 'd'.repeat(160) + String(i)),
  openQuestions: [],
  keyCode: Array.from({ length: 3 }, (_, i) => ({
    language: 'ts',
    text: 'const big' + String(i) + ' = ' + '"x".repeat(400);\n',
    turnOrdinal: i,
  })),
}
const trimmed = trimCarryOverToBudget(fat, {
  budgetTokens: 120,
  title: source.title,
  sourceUrl: source.sourceUrl,
})
console.log('\n[trim]')
if (trimmed.ok) {
  console.log(
    '  fitted:',
    trimmed.tokens,
    'tokens · dropped key code:',
    trimmed.droppedKeyCode,
    '· dropped list items:',
    trimmed.droppedItems
  )
} else {
  console.log('  refused:', trimmed.code)
}

// 4. The pending hand-off TTL ("insert after adapter ready" — the fresh
// page consumes this envelope).
const now = 1_700_000_000_000
const pending = {
  prompt: edited,
  carriedFrom: { threadId: 'lib-abc', sourceUrl: source.sourceUrl, title: source.title },
  createdAt: now,
}
console.log('\n[hand-off]')
console.log('  inside TTL:', matchPendingCarryOver(pending, { now: now + 1000 }) !== null)
console.log(
  '  past TTL:',
  matchPendingCarryOver(pending, { now: now + CARRYOVER_LIMITS.handoffTtlMs + 1 }) === null
)

// 5. The library link ("Link preserved." — additive, first link wins).
const captured = {
  id: 'lib-new',
  title: 'Fresh thread',
  capturedAt: now,
  updatedAt: now,
  sourceUrl: 'https://www.google.com/search?udm=50&q=fresh',
  modelLabel: null,
  turns: [],
  tags: [],
  collection: null,
  pinned: false,
  archived: false,
  contentHash: 'hash',
  turnCount: 0,
  sizeBytes: 0,
}
const linked = withCarriedFrom(captured, pending.carriedFrom)
const relinked = withCarriedFrom(linked, {
  threadId: 'other',
  sourceUrl: null,
  title: 'other',
})
console.log('\n[link]')
console.log('  stamped:', linked.carriedFrom?.threadId, '←', linked.carriedFrom?.title)
console.log('  first link wins:', relinked.carriedFrom?.threadId === 'lib-abc')
