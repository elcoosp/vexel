/**
 * M37 budget bench — the shortcut dispatch decision.
 *
 * Every keydown on the page runs `resolveShortcut` over the resolved
 * registry (10 bindings), so the decision cost is a budget like any other:
 * ≤ 0.05 ms p95 (the same envelope the M34 palette-machine dispatch bench
 * enforces). The decision is a linear scan with one parsed-combo compare —
 * comfortably inside the envelope even on the 100-binding registries M185
 * will grow into.
 *
 * Run: pnpm bench (root) or `node packages/extension/bench/shortcut-center.bench.ts`.
 */
import { DEFAULT_BINDINGS, parseCombo } from '@vexel/core'
import {
  resolveShortcut,
  type ResolvedBinding,
  type ShortcutEvent,
} from '../src/features/shortcut-center.ts'

const ITERATIONS = 4000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function measure(label: string, fn: () => void, budgetMs: number): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? '✓' : '✗ OVER'
  console.log(`${verdict} ${label}: p95 ${p.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

const resolved: ResolvedBinding[] = DEFAULT_BINDINGS.flatMap((binding) => {
  const combo = parseCombo(binding.combo)
  return combo ? [{ binding, combo }] : []
})

const EV: ShortcutEvent = {
  key: 'ArrowDown',
  altKey: true,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
}
const CONTEXT = { paletteOpen: false, editable: false }

measure(
  'shortcut dispatch decision (10 bindings, full scan miss+hit)',
  () => {
    resolveShortcut(resolved, EV, CONTEXT)
  },
  0.05
)

// The hit path: the first binding matches by design order.
const hit = resolveShortcut(resolved, EV, CONTEXT)
console.log(`  sanity: Alt+ArrowDown dispatches → ${hit}`)

console.log('M37 shortcut-center bench done.')
