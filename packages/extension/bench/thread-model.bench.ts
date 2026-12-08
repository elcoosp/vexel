/**
 * M60 bench — the thread model and the navigation rail seams.
 *
 * Test plan (milestones/M60.md): "Browser: 200-turn thread navigation" is
 * the browser scenario; the pure seams this bench pins are the ones that
 * make it possible — building the outline (scope task 1, "Thread model via
 * ResponseModel with stable IDs per turn/block"), the rail search (scope
 * task 2), and the keyboard walk across the 310-turn-style thread
 * (acceptance: "100% of turns navigable regardless of virtualization").
 * A 200-turn thread must build in ≤ 5 ms p95, a rail search in ≤ 1 ms p95,
 * and a 200-step prompt walk in ≤ 1 ms p95 — all far under one frame.
 */
import {
  buildThreadModel,
  nextPrompt,
  prevPrompt,
  searchThreadItems,
  type ThreadTurnInput,
} from '../src/features/thread-model.ts'
import type { ResponseBlock } from '../src/adapters/response-model.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_BUILD_MS = 5
const BUDGET_SEARCH_MS = 1
const BUDGET_NAV_MS = 1

let ok = true

function turnInput(i: number): ThreadTurnInput {
  const blocks: ResponseBlock[] =
    i % 5 === 0
      ? [
          { kind: 'heading', provenance: 'reconstructed', text: 'Setup ' + String(i), level: 2 },
          {
            kind: 'code',
            provenance: 'authoritative',
            text: '// vite.config.ts\nexport default {}',
            language: 'ts',
          },
        ]
      : []
  return { ordinal: i, label: 'question ' + String(i), blocks, detached: false }
}

const turns = Array.from({ length: 200 }, (_, i) => turnInput(i))

// 1. outline build over a 200-turn thread (one warmup build so the JIT
//    compiled paths are what p95 measures).
buildThreadModel(turns)
const buildSamples: number[] = []
let model = buildThreadModel([])
for (let i = 0; i < 40; i++) {
  const t0 = process.hrtime.bigint()
  model = buildThreadModel(turns)
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const buildP95 = percentile95(buildSamples)
console.log('M60 thread-model bench: 200-turn thread')
console.log(
  '  outline build p95: ' +
    buildP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_BUILD_MS) +
    ' ms, ' +
    String(model.items.length) +
    ' rail items)'
)
if (buildP95 > BUDGET_BUILD_MS) ok = false
if (model.turnCount !== 200) throw new Error('model regression')

// 2. the rail search ("search within rail").
const searchSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const hits = searchThreadItems(model, 'question 1', 30)
  if (hits.length !== 30) throw new Error('search regression')
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const searchP95 = percentile95(searchSamples)
console.log(
  '  rail search p95: ' + searchP95.toFixed(3) + ' ms (budget ' + String(BUDGET_SEARCH_MS) + ' ms)'
)
if (searchP95 > BUDGET_SEARCH_MS) ok = false

// 3. the keyboard walk: a full next→prev pass across all 200 prompts
//    (acceptance: "100% of turns navigable regardless of virtualization").
const navSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  let at: string | undefined = 'turn:0'
  let steps = 0
  while (at !== undefined && steps < 220) {
    const next = nextPrompt(model, at)
    if (next === undefined) break
    at = next
    steps++
  }
  if (steps !== 199 || at !== 'turn:199') throw new Error('nav regression')
  let back = 0
  while (at !== undefined && back < 220) {
    const prev = prevPrompt(model, at)
    if (prev === undefined) break
    at = prev
    back++
  }
  if (back !== 199) throw new Error('nav regression')
  navSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const navP95 = percentile95(navSamples)
console.log(
  '  398-step keyboard walk p95: ' +
    navP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_NAV_MS) +
    ' ms)'
)
if (navP95 > BUDGET_NAV_MS) ok = false

if (!ok) {
  console.error('thread-model bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('thread-model bench: ok')
