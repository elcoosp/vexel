/**
 * M69 bench — the companion auto-update decision path.
 *
 * The channel check runs on a bounded poll (30 min → 24 h cadence); each
 * check parses the envelope, serializes the canonical bytes and walks the
 * decision table (verify mocked to a resolved boolean — the crypto rides
 * node:crypto in the companion). The rollback verdict and the mismatch
 * message are table lookups. Budgets pin each path far below any
 * transport cost: parse+verify ≤ 0.05 ms p95, the download-stage decision
 * ≤ 0.1 ms p95, the swap-stage decision ≤ 0.1 ms p95, the rollback
 * verdict ≤ 0.005 ms p95, the mismatch message ≤ 0.005 ms p95.
 */
import {
  canonicalUpdateManifestBytes,
  describeVersionMismatch,
  parseUpdateEnvelope,
  planCompanionUpdate,
  planUpdateRollback,
  type CompanionUpdateEnvelope,
} from '../src/update-plan.ts'

const BUDGET_PARSE_MS = 0.05
const BUDGET_DECISION_MS = 0.1
const BUDGET_ROLLBACK_MS = 0.005
const BUDGET_MISMATCH_MS = 0.005

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const envelope: CompanionUpdateEnvelope = {
  manifest: {
    v: 1,
    channel: 'stable',
    version: { major: 1, minor: 3, patch: 0 },
    releasedAt: '2027-04-01T09:00:00.000Z',
    sha256: 'a'.repeat(64),
    sizeBytes: 12_345,
  },
  signature: 'sig',
  keyId: 'vexel-2027',
}
const envelopeText = JSON.stringify(envelope)
const verify = async (): Promise<boolean> => true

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

// 1. parse + canonical bytes (what the signature covers)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const parsed = parseUpdateEnvelope(envelopeText)
    if (!parsed.ok) throw new Error('parse failed')
    canonicalUpdateManifestBytes(parsed.envelope.manifest)
    samples.push(performance.now() - t0)
  }
  check('parse+canonical', percentile95(samples), BUDGET_PARSE_MS)
}

// 2. the download-stage decision (signature verify mocked)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const decision = await planCompanionUpdate({
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      currentVersion: { major: 1, minor: 2, patch: 0 },
      envelopeText,
      verify,
      downloadSha256: null,
      downloadSizeBytes: null,
      quarantined: [],
      trustedKeyIds: ['vexel-2027'],
      now: Date.parse('2027-04-02T12:00:00.000Z'),
    })
    if (decision.action !== 'install') throw new Error('decision changed')
    samples.push(performance.now() - t0)
  }
  check('decision/download-stage', percentile95(samples), BUDGET_DECISION_MS)
}

// 3. the swap-stage decision (digest + size match)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const decision = await planCompanionUpdate({
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      currentVersion: { major: 1, minor: 2, patch: 0 },
      envelopeText,
      verify,
      downloadSha256: 'a'.repeat(64),
      downloadSizeBytes: 12_345,
      quarantined: [],
      trustedKeyIds: ['vexel-2027'],
      now: Date.parse('2027-04-02T12:00:00.000Z'),
    })
    if (decision.action !== 'install' || decision.stage !== 'swap') {
      throw new Error('decision changed')
    }
    samples.push(performance.now() - t0)
  }
  check('decision/swap-stage', percentile95(samples), BUDGET_DECISION_MS)
}

// 4. the rollback verdict
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const verdict = planUpdateRollback({
      previousVersion: { major: 1, minor: 2, patch: 0 },
      appliedVersion: { major: 1, minor: 3, patch: 0 },
      healthCheckPassed: false,
    })
    if (verdict.action !== 'rollback') throw new Error('verdict changed')
    samples.push(performance.now() - t0)
  }
  check('rollback-verdict', percentile95(samples), BUDGET_ROLLBACK_MS)
}

// 5. the mismatch message (the extension renders it per handshake failure)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 1 },
      peer: { major: 1, minor: 0 },
    })
    if (msg.code !== 'daemon-older') throw new Error('message changed')
    samples.push(performance.now() - t0)
  }
  check('mismatch-message', percentile95(samples), BUDGET_MISMATCH_MS)
}

if (!ok) {
  console.error('M69 update-plan bench: budget exceeded')
  process.exit(1)
}
console.log('M69 update-plan bench: all budgets met')
