/**
 * M113 budget bench (milestones/M113.md).
 *
 * Acceptance criterion measured here (quoted verbatim): "p95 latency < 2 s
 * on reference hardware." The AI tier's deadline IS the budget —
 * REWRITE_MAX_TIMEOUT_MS = 2000, enforced by planRewriteRun and the
 * manager's AbortSignal — and the deterministic scaffold engine (the
 * offline path every browser takes) is budgeted far below it: the clarity
 * analysis, the segmentation, the scaffold rewrite + the M94 LCS diff and
 * the feedback tuner all stay sub-millisecond so the card renders
 * instantly even on the scaffold path.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. analyzePromptClarity over a realistic draft,
 * 2. splitPromptSegments over a fence-heavy draft,
 * 3. buildScaffoldSuggestion (analyze + rewrite + LCS diff),
 * 4. planRewriteRun (native + scaffold + degraded paths),
 * 5. verifyVerbatimSegments over an AI-shaped reply,
 * 6. recordFeedback + tuneFindings over a full 200-entry ledger.
 *
 * Budgets: analysis ≤ 0.05 ms p95, segmentation ≤ 0.2 ms p95, full
 * suggestion ≤ 2 ms p95, run plan ≤ 0.02 ms p95, verbatim guard ≤ 0.1 ms
 * p95, ledger ops ≤ 0.5 ms p95 — all against the 2000 ms deadline.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/prompt-rewrite.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  analyzePromptClarity,
  buildScaffoldSuggestion,
  planRewriteRun,
  recordFeedback,
  splitPromptSegments,
  tuneFindings,
  verifyVerbatimSegments,
  emptyRewriteFeedback,
  type RewriteFeedbackLedgerV1,
} from '../src/features/prompt-rewrite.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const DRAFT =
  'How do I write a retry loop for the service worker fetch handler?\n' +
  '```\nwhile (true) { await fetch(url) }\n```\n' +
  'keep @src/retry.ts working and use /skill tests'

const AI_REPLY =
  'Goal:\nWrite a cancellable retry loop.\n\nConstraints:\n- TypeScript, no new deps\n\n' +
  'Expected output:\n- the full function\n\n```\nwhile (true) { await fetch(url) }\n```\n' +
  'keep @src/retry.ts working and use /skill tests'

const NATIVE_ENV = {
  rewriteEnabled: true,
  aiEnabled: true,
  rewriter: 'available' as const,
  promptApi: 'unavailable' as const,
}
const SCAFFOLD_ENV = {
  rewriteEnabled: true,
  aiEnabled: false,
  rewriter: 'unavailable' as const,
  promptApi: 'unavailable' as const,
}

let ledger: RewriteFeedbackLedgerV1 = emptyRewriteFeedback()
for (let i = 0; i < 200; i++) {
  ledger = recordFeedback(
    ledger,
    i % 3 === 0 ? ['missing-goal'] : ['missing-output'],
    i % 3 !== 0,
    i
  )
}

// Warm-up.
for (let i = 0; i < 30; i++) {
  analyzePromptClarity(DRAFT)
  splitPromptSegments(DRAFT)
  buildScaffoldSuggestion(DRAFT, {})
  planRewriteRun({ text: DRAFT }, NATIVE_ENV)
  verifyVerbatimSegments(DRAFT, AI_REPLY)
  tuneFindings(ledger, [{ code: 'missing-goal' }, { code: 'missing-output' }])
}

function measure(name: string, budgetMs: number, run: () => void): number {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    run()
    samples.push(performance.now() - t0)
  }
  const p95 = percentile(samples, 95)
  console.log(
    `${name}: p95 ${p95.toFixed(3)} ms (budget ${budgetMs} ms) — ${p95 <= budgetMs ? 'ok' : 'OVER BUDGET'}`
  )
  return p95
}

let failures = 0
function check(name: string, actual: number, budget: number): void {
  if (actual > budget) {
    failures += 1
    console.error(`BUDGET FAIL ${name}: ${actual.toFixed(3)} > ${budget}`)
  }
}

const analyzeP95 = measure('analyzePromptClarity', 0.05, () => analyzePromptClarity(DRAFT))
check('analyze', analyzeP95, 0.05)

const segmentP95 = measure('splitPromptSegments', 0.2, () => splitPromptSegments(DRAFT))
check('segments', segmentP95, 0.2)

const suggestP95 = measure('buildScaffoldSuggestion (analyze + rewrite + LCS diff)', 2, () =>
  buildScaffoldSuggestion(DRAFT, {})
)
check('suggest', suggestP95, 2)

const planP95 = measure('planRewriteRun (native + scaffold + degraded)', 0.02, () => {
  planRewriteRun({ text: DRAFT }, NATIVE_ENV)
  planRewriteRun({ text: DRAFT }, SCAFFOLD_ENV)
  planRewriteRun({ text: DRAFT, timeoutMs: 10_000 }, NATIVE_ENV)
})
check('plan', planP95, 0.02)

const verbatimP95 = measure('verifyVerbatimSegments (AI reply guard)', 0.1, () =>
  verifyVerbatimSegments(DRAFT, AI_REPLY)
)
check('verbatim', verbatimP95, 0.1)

const ledgerP95 = measure('recordFeedback + tuneFindings (200-entry ledger)', 0.5, () => {
  tuneFindings(recordFeedback(ledger, ['missing-goal'], true, Date.now()), [
    { code: 'missing-goal' },
    { code: 'missing-output' },
  ])
})
check('ledger', ledgerP95, 0.5)

// The deadline IS the acceptance budget — pin the clamp itself.
const clamped = planRewriteRun({ text: DRAFT, timeoutMs: 60_000 }, NATIVE_ENV)
console.log(
  `deadline clamp: ${clamped.kind === 'native' && clamped.timeoutMs <= 2000 ? 'ok' : 'OVER BUDGET'} (${clamped.kind === 'native' ? clamped.timeoutMs : '?'} ms ≤ 2000 ms)`
)
if (clamped.kind !== 'native' || clamped.timeoutMs > 2000) failures += 1

if (failures > 0) {
  console.error(`${failures} budget failure(s)`)
  process.exit(1)
}
console.log('prompt-rewrite bench: all budgets ok')
