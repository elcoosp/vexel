/**
 * M127 budget bench (milestones/M127.md).
 *
 * The acceptance criterion pinned here (quoted verbatim): "Search p95
 * < 30 ms." The search runs on every keystroke in the panel AND filters
 * the palette's /snippet rows (the projection re-renders on each open),
 * so the whole store scan must stay far under the bar at the M127 store
 * cap (SNIPPET_MAX_ENTRIES = 200).
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. searchSnippets over the FULL 200-entry store (mixed kinds/tags, a
 *    common-word query — the worst case: many content hits),
 * 2. searchSnippets with an EMPTY query (the panel's initial ranking —
 *    the recency sort over every row),
 * 3. planSaveSnippet over the full store (the duplicate hash + cap
 *    check on every save),
 * 4. snippetSkillItems over the full store (the palette-load projection).
 *
 * Budgets: search ≤ 30 ms p95 (the acceptance), empty-query ranking ≤ 30
 * ms p95, save plan ≤ 1 ms p95, projection ≤ 5 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/snippet-library.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  planSaveSnippet,
  searchSnippets,
  snippetSkillItems,
  type SnippetKind,
  type SnippetV1,
} from '../src/features/snippet-library.ts'

const ITERATIONS = 200
const STORE = 200

/** 200 snippets: 100 code + 100 prompts, varied tags and usage. */
function fullStore(): SnippetV1[] {
  const out: SnippetV1[] = []
  for (let i = 0; i < STORE; i++) {
    const kind: SnippetKind = i % 2 === 0 ? 'code' : 'prompt'
    const content =
      kind === 'code'
        ? 'const value' +
          String(i) +
          ' = debounce(() => fetch("https://api.example.com/v' +
          String(i) +
          '"), 300);\nexport default value' +
          String(i) +
          ';'
        : 'Summarize the deployment {{service}} rollout for ticket {{ticket}} in plain prose. Step ' +
          String(i) +
          ' checks the rollback plan.'
    out.push({
      id: 'snip-' + String(i),
      title: (kind === 'code' ? 'Snippet ' : 'Prompt ') + String(i) + ' — retry and fetch notes',
      content,
      kind,
      language: kind === 'code' ? (i % 3 === 0 ? 'ts' : 'py') : null,
      tags: i % 5 === 0 ? ['utils', 'http'] : [],
      autoTags: kind === 'code' ? ['url', 'ts'] : ['variables', 'prompt'],
      sourceUrl: null,
      createdAt: 1_700_000_000_000 + i,
      updatedAt: 1_700_000_000_000 + i,
      contentHash: 'hash' + String(i),
      usageCount: i % 7,
      lastUsedAt: i % 7 === 0 ? 1_700_000_100_000 + i : null,
    })
  }
  return out
}

const store = fullStore()

// Warm-up.
for (let i = 0; i < 20; i++) {
  searchSnippets(store, 'fetch')
  searchSnippets(store, '')
}

const querySamples: number[] = []
const emptySamples: number[] = []
const saveSamples: number[] = []
const projectionSamples: number[] = []

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  searchSnippets(store, 'fetch')
  querySamples.push(performance.now() - t0)

  t0 = performance.now()
  searchSnippets(store, '')
  emptySamples.push(performance.now() - t0)

  t0 = performance.now()
  planSaveSnippet(
    store,
    { content: 'const fresh = 1;', kind: 'code', language: 'ts', now: 1 },
    { now: 1 }
  )
  saveSamples.push(performance.now() - t0)

  t0 = performance.now()
  snippetSkillItems(store)
  projectionSamples.push(performance.now() - t0)
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const queryP95 = p95(querySamples)
const emptyP95 = p95(emptySamples)
const saveP95 = p95(saveSamples)
const projectionP95 = p95(projectionSamples)

console.log('M127 snippet-library bench:')
console.log('  search (200-entry store, common query):', queryP95.toFixed(4), 'ms  (budget <= 30)')
console.log('  empty-query recency ranking            :', emptyP95.toFixed(4), 'ms  (budget <= 30)')
console.log('  save plan (duplicate hash + cap)       :', saveP95.toFixed(4), 'ms  (budget <= 1)')
console.log(
  '  palette projection                     :',
  projectionP95.toFixed(4),
  'ms  (budget <= 5)'
)

if (queryP95 > 30)
  throw new Error('search p95 exceeded the 30 ms acceptance: ' + queryP95.toFixed(4))
if (emptyP95 > 30)
  throw new Error('empty-query ranking p95 exceeded the 30 ms budget: ' + emptyP95.toFixed(4))
if (saveP95 > 1) throw new Error('save plan p95 exceeded the 1 ms budget: ' + saveP95.toFixed(4))
if (projectionP95 > 5)
  throw new Error('palette projection p95 exceeded the 5 ms budget: ' + projectionP95.toFixed(4))
console.log('M127 snippet-library bench: budgets OK')
