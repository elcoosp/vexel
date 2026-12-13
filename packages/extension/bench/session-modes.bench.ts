/**
 * M93 budget bench (milestones/M93.md).
 *
 * The session-mode work rides the composer send path (compose) and the
 * export path (strip), so both are pinned as budgets; the per-thread
 * memory resolve runs on every bar render and dialog open.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. composeModePrompt over a 400-instruction mode and a 4 kB draft
 *    (the first-message refusal path is the zero-work baseline),
 * 2. stripModePreface over a 100-turn export where every prompt carries
 *    the preface (the guard's worst case),
 * 3. resolveThreadMode over a 500-thread memory,
 * 4. collectSessionModes over 60 installed skill documents (the picker
 *    build on mount).
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/session-modes.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  collectSessionModes,
  composeModePrompt,
  rememberThreadMode,
  resolveThreadMode,
  stripModePreface,
  type ModeSkillDoc,
  type ThreadModeMemory,
} from '../src/features/session-modes.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

function modeDoc(name: string, instructions: string): ModeSkillDoc {
  return {
    raw: [
      '---',
      'name: ' + name,
      'description: A bench mode.',
      'x-label: ' + name,
      'mode: true',
      '---',
      '',
      instructions,
    ].join('\n'),
  }
}

const INSTRUCTIONS_400 = Array.from({ length: 80 }, (_, i) => `${i + 1}. Rule line ${i}.`).join(
  '\n'
)
const DRAFT_4K = 'Draft line with context.\n'.repeat(140)
const MODE = { id: 'architect-mode', instructions: INSTRUCTIONS_400 }

const composed = composeModePrompt(MODE, 'every-message', 0, DRAFT_4K)
if (!composed.prefixed || composed.text.length < 4000) {
  throw new Error('bench corpus unexpectedly small')
}

// Warm-up.
for (let i = 0; i < 30; i++) {
  composeModePrompt(MODE, 'every-message', i, DRAFT_4K)
  composeModePrompt(MODE, 'first-message', 1, DRAFT_4K)
  stripModePreface(composed.text)
  resolveThreadMode(
    { 'example.com/t': { modeId: 'm', placement: 'every-message', appliedTurns: 2 } },
    'example.com/t'
  )
}

// 1. The compose path (rides the Apply click).
const composeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const out = composeModePrompt(MODE, 'every-message', i, DRAFT_4K)
  composeSamples.push(performance.now() - t0)
  if (!out.prefixed) throw new Error('bench compose unexpectedly unprefixed')
}

// The first-message refusal must stay the zero-work baseline.
const refusalSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const out = composeModePrompt(MODE, 'first-message', 1, DRAFT_4K)
  refusalSamples.push(performance.now() - t0)
  if (out.prefixed) throw new Error('refusal path unexpectedly prefixed')
}

// 2. The export guard over 100 preface-carrying prompts.
const EXPORT_PROMPTS = Array.from(
  { length: 100 },
  (_, i) => composeModePrompt(MODE, 'every-message', i, 'Turn prompt ' + i + '.').text
)
const stripSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (const prompt of EXPORT_PROMPTS) {
    const stripped = stripModePreface(prompt)
    if (stripped.includes('[[vexel-mode:')) throw new Error('bench strip left a preface')
  }
  stripSamples.push(performance.now() - t0)
}

// 3. Memory resolve over 500 threads.
let memory: ThreadModeMemory = {}
for (let i = 0; i < 500; i++) {
  memory = rememberThreadMode(memory, 'example.com/chat/' + i, 'architect-mode', 'every-message', i)
}
const resolveSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (let k = 0; k < 500; k++) {
    if (resolveThreadMode(memory, 'example.com/chat/' + k) === null) {
      throw new Error('bench memory lost an entry')
    }
  }
  resolveSamples.push(performance.now() - t0)
}

// 4. The picker build over 60 installed skills (half are modes).
const DOCS: ModeSkillDoc[] = []
for (let i = 0; i < 30; i++) DOCS.push(modeDoc('mode-' + i, INSTRUCTIONS_400))
for (let i = 0; i < 30; i++) {
  DOCS.push({
    raw: '---\nname: plain-' + i + '\ndescription: An ordinary skill.\n---\n\nBody.',
  })
}
const collectSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const modes = collectSessionModes(DOCS)
  collectSamples.push(performance.now() - t0)
  if (modes.length !== 30) throw new Error('bench collect lost modes')
}

const p95Compose = percentile(composeSamples, 95)
const p95Refusal = percentile(refusalSamples, 95)
const p95Strip = percentile(stripSamples, 95)
const p95Resolve = percentile(resolveSamples, 95)
const p95Collect = percentile(collectSamples, 95)

console.log('M93 session-modes bench:')
console.log('  compose (400 rules + 4 kB draft)  p95:', p95Compose.toFixed(4), 'ms')
console.log('  first-message refusal (baseline)  p95:', p95Refusal.toFixed(4), 'ms')
console.log('  export strip (100 prompts)        p95:', p95Strip.toFixed(4), 'ms')
console.log('  memory resolve (500 threads)      p95:', p95Resolve.toFixed(4), 'ms')
console.log('  picker collect (60 skills)        p95:', p95Collect.toFixed(4), 'ms')

if (p95Compose > 1) throw new Error('compose budget exceeded (1 ms p95): ' + p95Compose)
if (p95Strip > 10) throw new Error('strip budget exceeded (10 ms p95 / 100 prompts): ' + p95Strip)
if (p95Resolve > 2)
  throw new Error('resolve budget exceeded (2 ms p95 / 500 threads): ' + p95Resolve)
if (p95Collect > 10)
  throw new Error('collect budget exceeded (10 ms p95 / 60 skills): ' + p95Collect)
console.log('M93 session-modes bench: budgets hold.')
