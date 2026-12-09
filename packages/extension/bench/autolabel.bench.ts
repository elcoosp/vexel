/**
 * M110 budget bench (milestones/M110.md).
 *
 * The auto-label layer runs on the background's idle path over the sealed
 * library, so every step must stay far below the user-visible budget:
 * the queue planner, the idle-start decision, the provenance apply table,
 * the heuristic engine (the offline fallback that labels a whole batch),
 * and the quality eval replay.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. planAutoLabelQueue over 500 threads,
 * 2. decideAutoLabelStart,
 * 3. applyAutoLabels over 500 threads,
 * 4. the full heuristic label (title + summary + tags) for one thread,
 * 5. a heuristic batch over 200 threads (title + summary + tags each),
 * 6. runAutoLabelEval over the 12-case rated sample.
 *
 * Budgets: queue ≤ 1 ms p95, idle decision ≤ 0.01 ms p95, apply ≤ 1 ms
 * p95, one heuristic thread ≤ 0.5 ms p95, a 200-thread heuristic batch
 * ≤ 120 ms p95 (idle-scheduled, never main-thread), eval ≤ 2 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/autolabel.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  applyAutoLabels,
  autoLabelThreadText,
  decideAutoLabelStart,
  heuristicThreadSummary,
  heuristicThreadTags,
  heuristicThreadTitle,
  planAutoLabelQueue,
  runAutoLabelEval,
  type AutoLabelEvalCase,
} from '../src/features/thread-autolabel.ts'
import { planCaptureThreads, type LibraryThreadV1 } from '../src/features/thread-library.ts'
import type { ExportTurn } from '@vexel/core'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const NOW = 1_700_000_000_000
const TOPICS = [
  'postgres planner tuning jsonb indexes queries',
  'chrome extension service worker lifecycle alarms',
  'typescript generics inference conditional types',
  'css cascade layers grid flexbox specificity',
  'git rebase bisect worktree stash conflicts',
]

function thread(i: number): LibraryThreadV1 {
  const topic = TOPICS[i % TOPICS.length]!
  const turns: ExportTurn[] = [
    {
      id: 't-' + i + '-0',
      prompt: 'How do I work with ' + topic + '? (thread ' + i + ')',
      blocks: [
        { kind: 'text', text: topic + ' explained: ' + topic.split(' ').reverse().join(' ') },
        { kind: 'code', text: 'SELECT 1 -- ' + i, language: 'postgres' },
      ],
      attachments: [],
    },
  ]
  const res = planCaptureThreads([], { turns, capturedAt: NOW + i }, { now: NOW + i })
  if (!('added' in res) || res.added.length !== 1) throw new Error('fixture failed')
  return res.added[0]!
}

const THREADS_500: LibraryThreadV1[] = []
for (let i = 0; i < 500; i++) THREADS_500.push(thread(i))
const THREADS_200: LibraryThreadV1[] = []
for (let i = 0; i < 200; i++) THREADS_200.push(thread(i))
const EVAL_CASES: AutoLabelEvalCase[] = THREADS_200.slice(0, 12).map((t, i) => ({
  id: 'case-' + i,
  turns: t.turns,
  acceptable: [TOPICS[i % TOPICS.length]!],
}))

const GOVERNOR = { battery: { level: 0.9, charging: true }, saveData: false }

// Warm-up.
for (let i = 0; i < 30; i++) {
  planAutoLabelQueue(THREADS_500, {})
  decideAutoLabelStart({
    enabled: true,
    pending: 4,
    running: false,
    idle: true,
    governor: GOVERNOR,
  })
  applyAutoLabels(
    THREADS_500,
    THREADS_500[0]!.id,
    { title: { value: 'x', engine: 'ai' } },
    { now: NOW }
  )
  const turns = THREADS_200[0]!.turns
  heuristicThreadTitle(turns)
  heuristicThreadSummary(turns)
  heuristicThreadTags(turns)
  runAutoLabelEval(EVAL_CASES, { threshold: 0.85 })
}

function measure(name: string, budgetMs: number, run: () => void): number {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    run()
    samples.push(performance.now() - t0)
  }
  const p95 = percentile(samples, 95)
  const verdict = p95 <= budgetMs ? 'ok' : 'OVER BUDGET'
  console.log(`${name}: p95 ${p95.toFixed(3)} ms (budget ${budgetMs} ms) — ${verdict}`)
  return p95
}

let failures = 0
function check(name: string, actual: number, budget: number): void {
  if (actual > budget) {
    failures += 1
    console.error(`BUDGET FAIL ${name}: ${actual.toFixed(3)} > ${budget}`)
  }
}

// 1. The queue planner over 500 threads.
const queueP95 = measure('planAutoLabelQueue (500 threads)', 1, () => {
  planAutoLabelQueue(THREADS_500, {})
})
check('queue', queueP95, 1)

// 2. The idle-start decision.
const startP95 = measure('decideAutoLabelStart', 0.01, () => {
  decideAutoLabelStart({
    enabled: true,
    pending: 4,
    running: false,
    idle: true,
    governor: GOVERNOR,
  })
  decideAutoLabelStart({ enabled: true, pending: 4, running: true, idle: true, governor: GOVERNOR })
})
check('idle-start', startP95, 0.01)

// 3. The provenance apply table over 500 threads.
const applyP95 = measure('applyAutoLabels (500 threads)', 1, () => {
  applyAutoLabels(
    THREADS_500,
    THREADS_500[0]!.id,
    {
      title: { value: 'Generated title', engine: 'ai' },
      summary: { value: 'Generated summary.', engine: 'ai' },
      tags: { value: ['postgres', 'planner'], engine: 'ai' },
    },
    { now: NOW }
  )
})
check('apply', applyP95, 1)

// 4. One thread's full heuristic label.
const oneP95 = measure('heuristic label (1 thread)', 0.5, () => {
  const turns = THREADS_200[0]!.turns
  heuristicThreadTitle(turns)
  heuristicThreadSummary(turns)
  heuristicThreadTags(turns)
})
check('heuristic-one', oneP95, 0.5)

// 5. A whole heuristic batch over 200 threads (the offline idle slice).
const batchSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = performance.now()
  for (const t of THREADS_200) {
    heuristicThreadTitle(t.turns)
    heuristicThreadSummary(t.turns)
    heuristicThreadTags(t.turns)
  }
  batchSamples.push(performance.now() - t0)
}
const batchP95 = percentile(batchSamples, 95)
console.log(
  `heuristic batch (200 threads): p95 ${batchP95.toFixed(1)} ms (budget 120 ms) — ${batchP95 <= 120 ? 'ok' : 'OVER BUDGET'}`
)
check('heuristic-batch', batchP95, 120)

// 6. The quality eval replay.
const evalP95 = measure('runAutoLabelEval (12 cases)', 2, () => {
  runAutoLabelEval(EVAL_CASES, { threshold: 0.85 })
})
check('eval', evalP95, 2)

// The text flatten seam stays bounded (the prompt economy cap).
const text = autoLabelThreadText(THREADS_200[0]!.turns)
console.log(
  `autoLabelThreadText clamp: ${text.length <= 6000 ? 'ok' : 'OVER CAP'} (${text.length} chars)`
)

if (failures > 0) {
  console.error(`${failures} budget failure(s)`)
  process.exit(1)
}
console.log('autolabel bench: all budgets ok')
