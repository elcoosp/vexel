/**
 * M100 budget bench (milestones/M100.md).
 *
 * The live-context planners ride every watcher batch (the M70 debounce
 * cadence) and every nudge decision, and the delta engine runs per
 * re-attach: the registry detection is the per-batch hot path, the delta
 * compute/apply pair is the per-file cost, and the composed attachment
 * rides the M18 scan.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. planLiveNudges over a 32-path batch against a subscribed thread,
 * 2. computeLineDelta over a 200-line edit,
 * 3. applyLineDelta over the same delta,
 * 4. composeLiveDeltaAttachment (fence + M18 scan + tokens).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/live-context.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  applyLineDelta,
  composeLiveDeltaAttachment,
  computeLineDelta,
  emptyLiveRegistry,
  planLiveNudges,
  recordAttachedVersion,
  subscribeLive,
} from '../src/live-context.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

function measure(label: string, run: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    run()
    samples.push(performance.now() - started)
  }
  console.log(label.padEnd(56) + ' p95 ' + percentile(samples, 95).toFixed(4).padStart(8) + ' ms')
}

let registry = emptyLiveRegistry()
registry = subscribeLive(
  registry,
  't',
  Array.from({ length: 32 }, (_, i) => 'src/f' + String(i) + '.ts'),
  ['pack'],
  0
)
registry = recordAttachedVersion(registry, 't', 'src/f0.ts', 'h0', 1)
const batch = Array.from({ length: 32 }, (_, i) => ({
  relPath: 'src/f' + String(i) + '.ts',
  kind: 'changed' as const,
  hash: 'h' + String(i),
}))
const IGNORE = { matches: (relPath: string): boolean => relPath.startsWith('dist/') }

measure('planLiveNudges (32-path batch, 1 ignored class)', () => {
  const nudges = planLiveNudges(registry, 't', batch, { ignore: IGNORE, nowMs: 0 })
  if (nudges.length !== 31) throw new Error('detection failed')
})

const oldLines = Array.from(
  { length: 200 },
  (_, i) => 'line ' + String(i) + ' — ' + 'x'.repeat(i % 9)
)
const newLines = [...oldLines]
newLines.splice(40, 1)
newLines.splice(90, 0, 'inserted at 90')
newLines[120] = 'mutated 120'
const oldText = oldLines.join('\n')
const newText = newLines.join('\n')
const delta = computeLineDelta(oldText, newText)
if (!delta.ok) throw new Error('delta compute failed')

measure('computeLineDelta (200-line file, 3 edits)', () => {
  const d = computeLineDelta(oldText, newText)
  if (!d.ok) throw new Error('compute failed')
})

measure('applyLineDelta (200-line reconstruction)', () => {
  const applied = applyLineDelta(oldText, delta.delta)
  if (!applied.ok || applied.text !== newText) throw new Error('apply failed')
})

measure('composeLiveDeltaAttachment (fence + M18 scan)', () => {
  const composed = composeLiveDeltaAttachment({
    relPath: 'src/a.ts',
    fromVersion: 'h0',
    toVersion: 'h1',
    deltaText: delta.delta,
  })
  if (composed.action === 'blocked') throw new Error('compose failed')
})

console.log('\nBudgets: detection stays under the watcher cadence; the delta pair stays')
console.log('under the interactive seam; the NUDGE_DEADLINE_MS budget is 2000 ms.')
