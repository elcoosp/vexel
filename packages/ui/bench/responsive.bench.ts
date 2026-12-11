/**
 * M154 bench — the responsive + touch pure path.
 *
 * The plan resolves on every viewport publication (resize stream, pointer
 * flips), the audit runs per mounted surface inspection, the gesture
 * tables decide per touch event (60–120 Hz streams), and the keyboard
 * inset applies per visualViewport resize. Budgets keep the decision
 * layer out of the interaction path — a gesture decision that cost more
 * than the scroll it gates would be a regression.
 */
import {
  COMPACT_MAX_WIDTH,
  TOUCH_TARGET_MIN_PX,
  auditTouchTargets,
  paletteTriggerAt,
  planKeyboardInset,
  planRailGesture,
  resolveViewportPlan,
  type TouchTargetSnapshot,
} from '../src/responsive.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// plan is a handful of comparisons, the audit a linear walk, the gesture
// decisions a few subtractions, the inset one clamp + one hysteresis.
const BUDGET_PLAN_MS = 0.01
const BUDGET_AUDIT_MS = 1
const BUDGET_GESTURE_MS = 0.01
const BUDGET_INSET_MS = 0.01

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log('  ' + label + ': ' + value.toFixed(4) + ' ms p95 (budget ' + budget + ' ms)')
}

// 1. the plan (360 px floor → compact, and the wide/pointer plan)
const planSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const plan = resolveViewportPlan({ width: 360, coarse: true })
  if (plan.tier !== 'compact' || plan.touchTargetMin !== TOUCH_TARGET_MIN_PX) {
    throw new Error('plan regression')
  }
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('resolveViewportPlan (360px coarse)', percentile95(planSamples), BUDGET_PLAN_MS)

const wideSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const plan = resolveViewportPlan({ width: COMPACT_MAX_WIDTH + 1, coarse: false })
  if (plan.tier === 'compact') throw new Error('tier boundary regression')
  wideSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('resolveViewportPlan (regular/pointer)', percentile95(wideSamples), BUDGET_PLAN_MS)

// 2. the audit over 50 declared targets (the surface-inspection shape)
const targets: TouchTargetSnapshot[] = []
for (let i = 0; i < 50; i++) {
  targets.push({ id: 'el-' + i, interactive: i % 2 === 0, width: 44, height: 44 })
}
const auditSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const violations = auditTouchTargets(targets)
  if (violations.length !== 0) throw new Error('audit regression')
  auditSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('auditTouchTargets (50 elements)', percentile95(auditSamples), BUDGET_AUDIT_MS)

// 3. the gesture decisions (per-event costs on a 120 Hz stream)
const COMPACT = resolveViewportPlan({ width: 360, coarse: true })
const railSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const decision = planRailGesture(
    { x: 12, y: 400, t: 0 },
    { x: 12 + 58, y: 396, t: 180 },
    COMPACT,
    false
  )
  if (decision !== 'open-rail') throw new Error('gesture regression')
  railSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('planRailGesture (open)', percentile95(railSamples), BUDGET_GESTURE_MS)

const paletteSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = paletteTriggerAt({ x: 180, y: 600, t: 0 }, { x: 186, y: 606, t: 600 }, COMPACT)
  if (verdict !== 'ready') throw new Error('palette regression')
  paletteSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('paletteTriggerAt (ready)', percentile95(paletteSamples), BUDGET_GESTURE_MS)

// 4. the keyboard inset (per resize event)
const insetSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const inset = planKeyboardInset(0, { viewportHeight: 800, keyboardHeight: 300 })
  if (inset !== 300) throw new Error('inset regression')
  insetSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('planKeyboardInset (open)', percentile95(insetSamples), BUDGET_INSET_MS)

console.log(ok ? 'M154 responsive bench: all budgets ok' : 'M154 responsive bench: BUDGET FAIL')
if (!ok) process.exit(1)
