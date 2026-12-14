/**
 * M125 bench — the carry-over model under its shape budgets.
 *
 *   M125 (milestones/M125.md): the plan sets no numeric budget for the
 *   summary itself; the binding constraints are structural — the draft
 *   derivation and the compose/parse round trip run synchronously inside
 *   the panel (every keystroke re-costs the prompt), and the budget gate
 *   ("Carry-over fits budget.") plus the trim (the deterministic degrade)
 *   must stay interactive. Pinned here on a 60-turn thread with 30 code
 *   blocks: derive + compose + parse + budget + trim p95 each far under
 *   the 50 ms interaction bound.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/thread-carryover.bench.ts`.
 */
import {
  buildCarryOverPrompt,
  deriveCarryOverDraft,
  parseCarryOverPrompt,
  planCarryOverBudget,
  trimCarryOverToBudget,
} from '../src/features/thread-carryover.ts'
import type { ExportTurn } from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// A realistic 60-turn thread with 30 code blocks (~90k chars).
const turns: ExportTurn[] = []
for (let i = 0; i < 60; i++) {
  const withCode = i % 2 === 0
  turns.push({
    id: 't' + String(i),
    prompt:
      'Goal ' +
      String(i) +
      ': implement the piece ' +
      String(i) +
      ' of the pipeline. We decided on approach ' +
      String(i % 7) +
      '. Is variant ' +
      String(i) +
      ' right?',
    blocks: [
      {
        kind: 'text',
        text:
          'We decided to use approach ' +
          String(i % 7) +
          ' for piece ' +
          String(i) +
          '. Open question: how does the backoff curve behave at scale ' +
          String(i) +
          '? TODO pick the jitter constants.',
      },
      ...(withCode
        ? [
            {
              kind: 'code' as const,
              text:
                Array.from(
                  { length: 20 },
                  (_, j) => 'const v' + String(i) + '_' + String(j) + ' = ' + String(i * j)
                ).join('\n') + '\n',
              language: 'ts',
            },
          ]
        : []),
    ],
    attachments: [],
  })
}

const deriveSamples: number[] = []
let draft = deriveCarryOverDraft([])
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  draft = deriveCarryOverDraft(turns)
  deriveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const composeSamples: number[] = []
let prompt = ''
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  prompt = buildCarryOverPrompt(draft, {
    title: 'Bench thread',
    sourceUrl: 'https://www.google.com/search?udm=50&q=bench',
  })
  composeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const parseSamples: number[] = []
let roundTrips = false
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseCarryOverPrompt(prompt)
  roundTrips = parsed !== null && parsed.goals.length > 0
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const budgetSamples: number[] = []
let fits = false
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planCarryOverBudget(prompt, { budgetTokens: 128_000, turnCount: 60 })
  fits = plan.ok
  budgetSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const trimSamples: number[] = []
let trimmedOk = false
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimCarryOverToBudget(draft, {
    budgetTokens: 120,
    title: 'Bench thread',
    sourceUrl: null,
  })
  trimmedOk = trimmed.ok
  trimSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  turns: turns.length,
  draftGoals: draft.goals.length,
  draftDecisions: draft.decisions.length,
  draftQuestions: draft.openQuestions.length,
  draftCode: draft.keyCode.length,
  promptChars: prompt.length,
  deriveP95Ms: Number(p95(deriveSamples).toFixed(3)),
  composeP95Ms: Number(p95(composeSamples).toFixed(3)),
  parseP95Ms: Number(p95(parseSamples).toFixed(3)),
  budgetP95Ms: Number(p95(budgetSamples).toFixed(3)),
  trimP95Ms: Number(p95(trimSamples).toFixed(3)),
  roundTrips,
  fits,
  trimmedOk,
}
console.log(JSON.stringify(result, null, 2))
if (result.deriveP95Ms >= 50) {
  console.error('FAIL: derive p95 above the 50 ms interaction bound')
  process.exit(1)
}
if (result.composeP95Ms >= 10 || result.parseP95Ms >= 10 || result.budgetP95Ms >= 10) {
  console.error('FAIL: compose/parse/budget p95 above the 10 ms keystroke bound')
  process.exit(1)
}
if (result.trimP95Ms >= 50) {
  console.error('FAIL: trim p95 above the 50 ms interaction bound')
  process.exit(1)
}
if (!result.roundTrips || !result.fits || !result.trimmedOk) {
  console.error('FAIL: the model invariants broke (round trip / budget / trim)')
  process.exit(1)
}
if (result.draftGoals === 0 || result.draftCode === 0) {
  console.error('FAIL: the draft extraction found nothing in the bench thread')
  process.exit(1)
}
console.log('PASS thread-carryover shapes (derive < 50 ms, compose/parse/budget < 10 ms)')
