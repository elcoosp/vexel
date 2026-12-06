/**
 * M32 bench — the motion preset token path.
 *
 * The preset resolution runs on every `animate(el, keyframes, { preset })`
 * call (taps during streaming included), and `motionPresetCssVars()` runs
 * once per tokens.css regeneration. Both are tiny; the budgets pin them
 * there so the token layer can never become a hot-path regression.
 */
import {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
  motionPresetCssVars,
  presetDurationMs,
  springProgress,
  springSettleSeconds,
  type MotionPresetName,
} from '../src/index.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_RESOLVE_MS = 0.05
const BUDGET_SPRING_MS = 0.25
const BUDGET_VARS_MS = 0.5

let ok = true

// 1. preset lookup + duration resolution (the animate() hot path)
const resolveSamples: number[] = []
const names = [...MOTION_PRESET_NAMES]
for (let i = 0; i < 400; i++) {
  const name = names[i % names.length] as MotionPresetName
  const t0 = process.hrtime.bigint()
  const preset = MOTION_PRESETS[name]
  presetDurationMs(preset)
  resolveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const resolveP95 = percentile95(resolveSamples)
console.log(
  '  preset resolve p95: ' +
    resolveP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_RESOLVE_MS) +
    ' ms)'
)
if (resolveP95 > BUDGET_RESOLVE_MS) ok = false

// 2. spring solver (settle scan, 240 Hz steps)
const springSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  springSettleSeconds(550, 28, 1)
  springProgress(0.2, 520, 34, 0.7)
  springSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const springP95 = percentile95(springSamples)
console.log(
  '  spring solve p95: ' + springP95.toFixed(4) + ' ms (budget ' + String(BUDGET_SPRING_MS) + ' ms)'
)
if (springP95 > BUDGET_SPRING_MS) ok = false

// 3. the full --vx-motion-* var block (once per build)
const varsSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  motionPresetCssVars()
  varsSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const varsP95 = percentile95(varsSamples)
console.log(
  '  motion vars p95: ' + varsP95.toFixed(4) + ' ms (budget ' + String(BUDGET_VARS_MS) + ' ms)'
)
if (varsP95 > BUDGET_VARS_MS) ok = false

if (!ok) {
  console.error('M32 motion bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M32 motion bench done.')
