/**
 * M181 (milestones/M181.md) bench — the motion-spec audit path.
 *
 * The checklist audit runs wherever the interaction inventory is reviewed
 * (docs build, future settings surface, tests), and its cost must stay
 * noise so the spec can be consulted freely instead of rationed. M181.md
 * acceptance criterion pinned here (quoted verbatim):
 *   "All interactions meet spec in a checklist audit." — the audit over
 *   the shipped 14-interaction registry IS that checklist audit; its p95
 *   is budgeted so a registry growth spurt shows up as a gate failure,
 *   not a slow review.
 *
 * Budgets carry measured-run headroom (perf-budgets.json bumpPolicy):
 * audit over the shipped registry <= 0.10 ms p95, checklist build
 * <= 0.10 ms p95, the reduced-motion table <= 0.02 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  MOTION_INTERACTIONS,
  auditMotionInteractions,
  motionAuditChecklist,
  reducedMotionFallback,
} from '../src/index.ts'
import { MOTION_PRESET_NAMES } from '../src/motion.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

let ok = true

// Warmup: JIT + module init before sampling (the cold first call is
// setup cost, not the steady-state path the budget pins).
for (let i = 0; i < 200; i++) {
  auditMotionInteractions(MOTION_INTERACTIONS)
  motionAuditChecklist(MOTION_INTERACTIONS)
}

// Sanity: the shipped registry audits clean — the bench doubles as the
// AC's checklist-audit smoke over the real inventory.
const clean = auditMotionInteractions(MOTION_INTERACTIONS)
if (clean.length > 0) {
  console.error('FAIL: shipped MOTION_INTERACTIONS audit is not clean: ' + JSON.stringify(clean))
  ok = false
}

// 1. The full audit over the shipped registry.
const auditSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  const violations = auditMotionInteractions(MOTION_INTERACTIONS)
  auditSamples.push(performance.now() - t0)
  if (violations.length !== 0) throw new Error('audit sanity failed')
}
const auditP95 = percentile(
  auditSamples.slice().sort((a, b) => a - b),
  95
)
console.log(
  `motion-spec audit (${MOTION_INTERACTIONS.length} interactions): p95 ${auditP95.toFixed(4)} ms (budget 0.10)`
)
if (auditP95 > 0.1) {
  console.error('FAIL: motion-spec audit over budget')
  ok = false
}

// 2. The checklist build (audit + per-surface rows) — the docs artifact path.
const checklistSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  const rows = motionAuditChecklist(MOTION_INTERACTIONS)
  checklistSamples.push(performance.now() - t0)
  if (rows.length !== MOTION_INTERACTIONS.length) throw new Error('checklist sanity failed')
}
const checklistP95 = percentile(
  checklistSamples.slice().sort((a, b) => a - b),
  95
)
console.log(
  `motion-spec checklist (${MOTION_INTERACTIONS.length} rows): p95 ${checklistP95.toFixed(4)} ms (budget 0.10)`
)
if (checklistP95 > 0.1) {
  console.error('FAIL: motion-spec checklist over budget')
  ok = false
}

// 3. The reduced-motion fallback table over the preset set.
const fallbackSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  for (const name of MOTION_PRESET_NAMES) {
    const fb = reducedMotionFallback(name)
    if (fb.kind !== 'instant') throw new Error('fallback sanity failed')
  }
  fallbackSamples.push(performance.now() - t0)
}
const fallbackP95 = percentile(
  fallbackSamples.slice().sort((a, b) => a - b),
  95
)
console.log(
  `motion-spec fallback table (6 presets): p95 ${fallbackP95.toFixed(4)} ms (budget 0.02)`
)
if (fallbackP95 > 0.02) {
  console.error('FAIL: motion-spec fallback table over budget')
  ok = false
}

if (!ok) process.exit(1)
console.log('motion-spec bench OK')
