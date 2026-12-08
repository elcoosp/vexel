/**
 * M94 budget bench (milestones/M94.md): "Search < 50 ms over 10k prompts."
 *
 * The search runs over the decrypted in-memory index (one open-time unseal;
 * the store holds ONE sealed envelope), so the acceptance number is a pure
 * search budget. Also pinned: the capture decision table (it rides every
 * composer send), the retention sweep and the between-versions diff the
 * panel renders.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. searchHistory over 10k entries with a selective query,
 * 2. planCapture (dedupe-bump path) over 10k entries,
 * 3. applyRetention over 10k entries,
 * 4. diffPromptVersions over two 200-line versions.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/prompt-history.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  PROMPT_HISTORY_MAX_ENTRIES,
  applyRetention,
  diffPromptVersions,
  planCapture,
  searchHistory,
  type PromptHistoryEntry,
} from '../src/features/prompt-history.ts'

const ITERATIONS = 300
const TEN_K = 10_000

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const NOW = 1_700_000_000_000

const corpus: PromptHistoryEntry[] = Array.from({ length: TEN_K }, (_, i) => ({
  id: 'p' + i,
  versions: [
    { text: 'Prompt number ' + i + ' about testing the ' + (i % 7) + 'th subsystem', at: NOW + i },
  ],
  attachments: [],
  favorite: i % 100 === 0,
  useCount: (i % 5) + 1,
  createdAt: NOW + i,
  lastUsedAt: NOW + i,
}))

// Warm-up.
for (let i = 0; i < 30; i++) {
  searchHistory(corpus, 'testing the 3th subsystem', 'all', 50, NOW + TEN_K * 1000)
  planCapture(corpus, { text: 'Prompt number 4242 about testing the 3th subsystem', now: NOW })
  applyRetention(corpus, NOW + TEN_K * 1000, {
    retentionDays: 30,
    maxEntries: PROMPT_HISTORY_MAX_ENTRIES,
  })
  diffPromptVersions('a\nb\nc'.repeat(67), 'a\nb\nd\ne'.repeat(50))
}

// 1. The acceptance search.
const searchSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = searchHistory(corpus, 'testing the 3th subsystem', 'all', 50, NOW + TEN_K * 1000)
  searchSamples.push(performance.now() - t0)
  if (res.length === 0) throw new Error('bench search unexpectedly empty')
}

// 2. Capture (dedupe-bump over 10k entries).
const captureSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  planCapture(corpus, { text: 'Prompt number 4242 about testing the 3th subsystem', now: NOW })
  captureSamples.push(performance.now() - t0)
}

// 3. Retention sweep.
const retentionSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const kept = applyRetention(corpus, NOW + TEN_K * 1000, {
    retentionDays: 30,
    maxEntries: PROMPT_HISTORY_MAX_ENTRIES,
  })
  retentionSamples.push(performance.now() - t0)
  if (kept.length !== PROMPT_HISTORY_MAX_ENTRIES) throw new Error('bench retention cap mismatch')
}

// 4. Version diff (200 lines vs 200 lines).
const oldText = Array.from({ length: 200 }, (_, i) => 'line ' + i + ' unchanged prose').join('\n')
const newText = Array.from({ length: 200 }, (_, i) =>
  i % 10 === 5 ? 'line ' + i + ' EDITED prose' : 'line ' + i + ' unchanged prose'
).join('\n')
const diffSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const lines = diffPromptVersions(oldText, newText)
  diffSamples.push(performance.now() - t0)
  if (lines.length === 0) throw new Error('bench diff unexpectedly empty')
}

const p95Search = percentile(searchSamples, 95)
const p95Capture = percentile(captureSamples, 95)
const p95Retention = percentile(retentionSamples, 95)
const p95Diff = percentile(diffSamples, 95)

console.log('prompt history bench (M94):')
console.log('  search 10k entries p95           :', p95Search.toFixed(3), 'ms')
console.log('  capture dedupe-bump over 10k p95 :', p95Capture.toFixed(3), 'ms')
console.log('  retention sweep over 10k p95     :', p95Retention.toFixed(3), 'ms')
console.log('  version diff 200-line p95        :', p95Diff.toFixed(3), 'ms')
console.log('  M94 budget: search over 10k < 50 ms p95')
if (p95Search >= 50) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
