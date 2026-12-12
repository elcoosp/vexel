/**
 * M86 bench — the keychain decision path.
 *
 * The reference grammar runs at every wire boundary, the canary scan
 * over every candidate payload and the rotation/removal plans on every
 * options-page render — all must sit far below the Native Messaging
 * round trip they precede. Budgets: ref parse ≤ 0.005 ms p95, the
 * backend plan ≤ 0.005 ms p95, the 10-value canary over a 1 KiB payload
 * ≤ 0.05 ms p95, the rotation plan ≤ 0.01 ms p95, the removal plan
 * ≤ 0.01 ms p95.
 */
import {
  assertNoSecretValue,
  parseSecretRef,
  planKeychainBackend,
  planRotationReminder,
  planSecretRemoval,
} from '../src/secret-refs.ts'

const BUDGET_PARSE_MS = 0.005
const BUDGET_BACKEND_MS = 0.005
const BUDGET_CANARY_MS = 0.05
const BUDGET_ROTATION_MS = 0.01
const BUDGET_REMOVAL_MS = 0.01

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? 'PASS' : 'FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ' +
      budget +
      ')'
  )
}

// 1. the reference grammar
{
  const samples: number[] = []
  for (let i = 0; i < 4000; i++) {
    const t0 = performance.now()
    const parsed = parseSecretRef('secret://github/default')
    if (!parsed.ok) throw new Error('parse changed')
    samples.push(performance.now() - t0)
  }
  check('ref-parse', percentile95(samples), BUDGET_PARSE_MS)
}

// 2. the backend plan
{
  const samples: number[] = []
  for (let i = 0; i < 4000; i++) {
    const t0 = performance.now()
    const plan = planKeychainBackend('linux', { hasSecretTool: false })
    if (plan.backend !== 'encrypted-file') throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('backend-plan', percentile95(samples), BUDGET_BACKEND_MS)
}

// 3. the canary over a realistic payload
{
  const payload =
    JSON.stringify({
      action: 'secret.set',
      ref: 'secret://github/default',
      reason: 'stored for the issue target and the git workflow',
    }) + 'x'.repeat(1000)
  const values = Array.from({ length: 10 }, (_, i) => 'ghp_token' + String(i))
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const scan = assertNoSecretValue(payload, values)
    if (!scan.ok) throw new Error('scan changed')
    samples.push(performance.now() - t0)
  }
  check('canary-10-values-1kib', percentile95(samples), BUDGET_CANARY_MS)
}

// 4. the rotation plan
{
  const samples: number[] = []
  for (let i = 0; i < 4000; i++) {
    const t0 = performance.now()
    const plan = planRotationReminder({
      lastRotatedAt: '2028-04-12T00:00:00.000Z',
      now: '2028-07-01T00:00:00.000Z',
    })
    if (plan.action !== 'remind') throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('rotation-plan', percentile95(samples), BUDGET_ROTATION_MS)
}

// 5. the removal plan
{
  const dependents = ['task-capture.issue', 'git-workflow.pr', 'skills.registry']
  const samples: number[] = []
  for (let i = 0; i < 4000; i++) {
    const t0 = performance.now()
    const plan = planSecretRemoval('secret://github/default', dependents)
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('removal-plan-3-dependents', percentile95(samples), BUDGET_REMOVAL_MS)
}

if (!ok) {
  console.error('M86 secret-refs bench: budget exceeded')
  process.exit(1)
}
console.log('M86 secret-refs bench: all budgets met')
