/**
 * M96 budget bench (milestones/M96.md).
 *
 * The automation gate rides the hot path in front of every automated
 * host-page action (send planning and mutation planning), so the deny
 * table and the sliding-window bookkeeping are pinned as budgets. The
 * gesture ledger grows only through explicit notes; the send window
 * prune is the per-call work.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. planSend with a fresh gesture and an empty window (the allow path),
 * 2. planSend under a full rate window (the deny path incl. pruning),
 * 3. planMutation on a fresh gesture,
 * 4. the note/note/plan cycle the boot capture drives.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/automation-guardrails.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  AUTOMATION_MAX_SENDS_PER_MINUTE,
  AUTOMATION_RATE_WINDOW_MS,
  createAutomationGuardrails,
} from '../src/automation-guardrails.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

function measure(label: string, run: (i: number) => void): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    run(i)
    samples.push(performance.now() - started)
  }
  console.log(label.padEnd(58) + ' p95 ' + percentile(samples, 95).toFixed(4).padStart(8) + ' ms')
}

// 1. The allow path: fresh gesture, empty window.
const allow = createAutomationGuardrails()
allow.noteGesture(0)
measure('planSend — fresh gesture, empty window', () => {
  const decision = allow.planSend(1)
  if (!decision.ok) throw new Error('allow path denied')
})

// 2. The deny path: the window full (pruning runs per call).
const rate = createAutomationGuardrails()
rate.noteGesture(0)
for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE; i++) rate.noteSend(1_000 + i)
measure('planSend — full rate window (deny + prune)', () => {
  const decision = rate.planSend(2_000)
  if (decision.ok) throw new Error('deny path allowed')
})

// 3. The mutation path: gesture-only, no rate work.
const mutation = createAutomationGuardrails()
mutation.noteGesture(0)
measure('planMutation — fresh gesture', () => {
  const decision = mutation.planMutation(1)
  if (!decision.ok) throw new Error('mutation path denied')
})

// 4. The capture cycle the boot listener drives, at a pace that keeps the
// rate window drained (each step is a minute apart — the sliding prune
// runs every call, which is the per-call bookkeeping worth pinning).
const capture = createAutomationGuardrails()
measure('noteGesture + noteSend + planSend cycle (drained window)', (i) => {
  const now = i * (AUTOMATION_RATE_WINDOW_MS + 1_000)
  capture.noteGesture(now)
  const decision = capture.planSend(now)
  if (!decision.ok) throw new Error('capture cycle denied')
  capture.noteSend(now)
})

console.log('M96 automation-guardrails bench done (' + String(ITERATIONS) + ' iterations each)')
