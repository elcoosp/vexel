/**
 * M60 bench — the thread model and navigation rail seams.
 *
 * Budgets (milestones/M60.md): "Rail reflects the live thread within one
 * frame of mutations" and "100% of turns navigable regardless of
 * virtualization" are the delivery contract — the pure seams this bench
 * pins are the ones that make them affordable on every observer delivery:
 * the outline build over a full thread (live + detached sources, scope
 * task 1), the rail search the scope's "search within rail" rides, and
 * the keyboard navigation decision table (scope task 4). A 310-turn
 * thread (the M59 detach-last-resort shape) must outline in ≤ 2 ms p95,
 * search in ≤ 1 ms p95 and resolve 310 nav commands in ≤ 0.5 ms p95 —
 * all far under one frame.
 */
import {
  buildThreadOutline,
  resolveRailNavigation,
  searchRail,
  type ThreadTurnSource,
} from '../src/features/thread-model.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_OUTLINE_MS = 2
const BUDGET_SEARCH_MS = 1
const BUDGET_NAV_MS = 0.5

let ok = true

/** A 310-turn thread: the first 302 detached (index-backed), 8 recent live. */
function threadSources(): ThreadTurnSource[] {
  const turns: ThreadTurnSource[] = []
  for (let i = 0; i < 310; i++) {
    const detached = i < 302
    turns.push({
      ordinal: i,
      detached,
      prompt: detached ? null : 'question ' + i + ' about the vite config and its plugins',
      blocks: detached
        ? [
            {
              kind: 'text',
              text: 'detached turn ' + i + ' about the vite build and the chunk strategy',
            },
          ]
        : i % 3 === 0
          ? [
              { kind: 'heading', text: 'Section ' + i, level: 2 },
              { kind: 'code', text: '// scripts/build-' + i + '.ts\nexport {}', language: 'ts' },
            ]
          : [{ kind: 'text', text: 'plain answer ' + i }],
    })
  }
  return turns
}

const sources = threadSources()

// 1. the outline build over the full 310-turn thread (one warmup so the
//    JIT compiled path is what p95 measures).
buildThreadOutline(sources)
const outlineSamples: number[] = []
let outline = buildThreadOutline([])
for (let i = 0; i < 40; i++) {
  const t0 = process.hrtime.bigint()
  outline = buildThreadOutline(sources)
  outlineSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const outlineP95 = percentile95(outlineSamples)
console.log('M60 thread rail bench: 310-turn thread (302 detached)')
console.log(
  '  outline build p95: ' +
    outlineP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_OUTLINE_MS) +
    ' ms, entries ' +
    String(outline.entries.length) +
    ', code blocks ' +
    String(outline.codeBlockCount) +
    ')'
)
if (outlineP95 > BUDGET_OUTLINE_MS) ok = false
// The 100%-navigable contract: every turn ordinal carries an entry.
const covered = new Set(outline.entries.map((entry) => entry.turnOrdinal))
if (covered.size !== 310) throw new Error('outline regression: uncovered turns')

// 2. the rail search over the full outline.
const searchSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const hits = searchRail(outline, 'chunk strategy')
  if (hits.length === 0) throw new Error('search regression')
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const searchP95 = percentile95(searchSamples)
console.log(
  '  rail search p95: ' + searchP95.toFixed(3) + ' ms (budget ' + String(BUDGET_SEARCH_MS) + ' ms)'
)
if (searchP95 > BUDGET_SEARCH_MS) ok = false

// 3. the keyboard navigation decision table: 310 commands.
const navSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  let current: string | null = null
  for (let step = 0; step < 310; step++) {
    const next =
      resolveRailNavigation(outline, current, step % 2 === 0 ? 'next' : 'next-code') ??
      resolveRailNavigation(outline, current, 'next-prompt')
    if (!next) break
    current = next.id
  }
  navSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const navP95 = percentile95(navSamples)
console.log(
  '  310 nav commands p95: ' + navP95.toFixed(3) + ' ms (budget ' + String(BUDGET_NAV_MS) + ' ms)'
)
if (navP95 > BUDGET_NAV_MS) ok = false

if (!ok) {
  console.error('thread rail bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('thread rail bench: ok')
