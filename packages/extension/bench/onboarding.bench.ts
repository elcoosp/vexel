/**
 * M38 bench — the onboarding v2 pure seams.
 *
 * The sandbox skill verifier runs on EVERY keystroke inside the tour's
 * sandbox composer, the tips controller runs on every completed turn, and
 * the doctor engine runs on demand from the options page. All three are
 * tiny pure functions — the budgets pin them far below any perceptible
 * cost so the tour can never become an input-latency regression.
 */
import { createSkillVerifier } from '../src/features/sandbox-skill.ts'
import { createTipController } from '../src/features/tips.ts'
import { runDoctorChecks, type DoctorPorts } from '../src/doctor/doctor.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_VERIFY_MS = 0.02
const BUDGET_TIP_MS = 0.02
const BUDGET_DOCTOR_MS = 0.5

let ok = true

// 1. the sandbox verifier (per-keystroke hot path) — bound to the real
// builtin names the same way the extension binds it.
const verify = createSkillVerifier([
  'review-pr',
  'debug-root-cause',
  'architect',
  'refactor-clean',
  'test-suite',
  'sql-perf',
])
const verifySamples: number[] = []
for (let i = 0; i < 400; i++) {
  const text = i % 2 === 0 ? '/review-pr check the retry loop' : '/made-up-skill nope'
  const t0 = process.hrtime.bigint()
  verify(text)
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const verifyP95 = percentile95(verifySamples)
console.log(
  '  sandbox skill verify p95: ' +
    verifyP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_VERIFY_MS) +
    ' ms)'
)
if (verifyP95 > BUDGET_VERIFY_MS) ok = false

// 2. the tips controller decision (per completed turn).
const tipSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const tips = createTipController({ isStreaming: () => i % 3 === 0 })
  const t0 = process.hrtime.bigint()
  tips.maybeTip('save-code')
  tipSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const tipP95 = percentile95(tipSamples)
console.log(
  '  tips maybeTip p95: ' + tipP95.toFixed(4) + ' ms (budget ' + String(BUDGET_TIP_MS) + ' ms)'
)
if (tipP95 > BUDGET_TIP_MS) ok = false

// 3. the doctor engine over resolved port values (async bookkeeping only —
// the real probe latencies belong to the network, not to this budget).
const doctorPorts: DoctorPorts = {
  probeBridge: async () => ({ reachable: true, endpoint: 'v1' }),
  loadPairing: async () => ({ paired: true, expired: false }),
  folderStatus: async () => ({ connected: true, permission: 'ok' }),
  storageUsage: async () => ({ ok: true, ratio: 0.2 }),
  browserSupport: () => ({ supported: true }),
  degradedFeatures: () => [],
}
const doctorSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  await runDoctorChecks(doctorPorts)
  doctorSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const doctorP95 = percentile95(doctorSamples)
console.log(
  '  doctor engine run p95: ' +
    doctorP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_DOCTOR_MS) +
    ' ms)'
)
if (doctorP95 > BUDGET_DOCTOR_MS) ok = false

if (!ok) {
  console.error('M38 onboarding bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M38 onboarding bench done.')
