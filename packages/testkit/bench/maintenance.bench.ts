/**
 * M196 bench — the maintenance engine's pure path.
 *
 * The support verdict runs per release-line query, the deprecation
 * validator runs per registry entry (and per renovate/changeset review
 * in the docs-match contract), the drill-freshness check runs per
 * digest build, and the rotation simulation runs per drill. Budgets
 * keep the whole maintenance digest inside one invocation — the
 * policy tooling must never be the reason a drill is skipped.
 */
import {
  BUS_FACTOR_TABLE,
  DEPRECATIONS,
  RENDER_BUS_FACTOR_TABLE,
  renderDeprecationTable,
  renderSupportPolicy,
  supportStatus,
  validateDeprecation,
} from '../src/maintenance/lts.ts'
import {
  RUNBOOKS,
  checkDrillFreshness,
  renderMaintenanceDigest,
  simulateRotation,
  validateRotationProcedure,
  ROTATION_PROCEDURES,
} from '../src/maintenance/runbooks.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// support verdict is date arithmetic, the deprecation validator is a
// handful of comparisons, the freshness check is a linear walk, and the
// rotation simulation is 5 step dispatches — the budgets pin that
// scale with headroom.
const BUDGET_SUPPORT_MS = 0.02
const BUDGET_DEPRECATION_MS = 0.05
const BUDGET_FRESHNESS_MS = 0.05
const BUDGET_ROTATION_MS = 0.1
const BUDGET_DIGEST_MS = 1

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

const T0 = Date.UTC(2029, 6, 1)

// 1. the support verdict (per release-line query)
const supportSamples: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = process.hrtime.bigint()
  const status = supportStatus(T0, i % 2 === 0 ? 'stable' : 'lts', T0 + (i % 400) * 86_400_000)
  if (status.supportedUntil <= T0) throw new Error('support regression')
  supportSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('supportStatus (window math)', percentile95(supportSamples), BUDGET_SUPPORT_MS)

// 2. the deprecation validator over the registry
const deprecationSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const record = DEPRECATIONS[i % DEPRECATIONS.length]!
  const t0 = process.hrtime.bigint()
  const verdict = validateDeprecation(record)
  if (!verdict.ok) throw new Error('deprecation regression: ' + record.id)
  deprecationSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check(
  'validateDeprecation (registry entries)',
  percentile95(deprecationSamples),
  BUDGET_DEPRECATION_MS
)

// 3. the drill-freshness check over the runbook registry
const freshnessSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = checkDrillFreshness({ now: T0 + 20 * 86_400_000 })
  if (!verdict.ok) throw new Error('freshness regression')
  freshnessSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check(
  'checkDrillFreshness over ' + String(RUNBOOKS.length) + ' runbooks',
  percentile95(freshnessSamples),
  BUDGET_FRESHNESS_MS
)

// 4. the rotation simulation (per drill)
const procedure = ROTATION_PROCEDURES.find((entry) => entry.id === 'drift-patch-signing-key')!
if (procedure === undefined) throw new Error('rotation procedure missing')
const rotationSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const accepted = new Set<string>(['stale-key'])
  const ledger = simulateRotation(procedure, {
    generateKeyPair: (keyId) => ({ keyId, algorithm: 'Ed25519' as const }),
    verify: (keyId, payload) => accepted.has(keyId) && payload.length > 0,
    store: (keyId) => {
      accepted.add(keyId)
      return keyId
    },
    retire: (keyId) => accepted.delete(keyId),
  })
  if (!ledger.completed) throw new Error('rotation regression')
  rotationSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check(
  'simulateRotation (5 steps over injected ports)',
  percentile95(rotationSamples),
  BUDGET_ROTATION_MS
)
if (validateRotationProcedure(procedure).ok !== true) throw new Error('procedure shape regression')

// 5. the full digest render
const digestSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const digest = renderMaintenanceDigest({ now: T0 + 20 * 86_400_000 })
  if (!digest.includes('# Vexel maintenance digest')) throw new Error('digest regression')
  digestSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderMaintenanceDigest (full dashboard)', percentile95(digestSamples), BUDGET_DIGEST_MS)

// the renders stay deterministic and complete
if (renderSupportPolicy() !== renderSupportPolicy()) throw new Error('support render regression')
if (renderDeprecationTable() !== renderDeprecationTable())
  throw new Error('deprecation render regression')
if (RENDER_BUS_FACTOR_TABLE() !== RENDER_BUS_FACTOR_TABLE())
  throw new Error('bus-factor render regression')
if (BUS_FACTOR_TABLE.length === 0) throw new Error('bus-factor regression')

console.log(ok ? 'M196 maintenance bench: all budgets ok' : 'M196 maintenance bench: BUDGET FAIL')
if (!ok) process.exit(1)
