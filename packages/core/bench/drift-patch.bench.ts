/**
 * M188 bench — the drift patch decision path.
 *
 * The channel check runs on a bounded poll (≤ 6 h cadence); each check
 * parses the envelope, serializes the canonical bytes and walks the
 * decision table. The budget pins that path far below any transport cost:
 * canonical bytes ≤ 0.02 ms p95, the full parse+decision (verify mocked
 * to a resolved boolean — the crypto rides WebCrypto) ≤ 0.1 ms p95, the
 * poll plan ≤ 0.01 ms p95.
 */
import {
  canonicalDriftPatchBytes,
  parseDriftPatchEnvelope,
  planDriftPatchApply,
  planDriftPatchPoll,
  type DriftPatchV1,
} from '../src/drift-patch.ts'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const BUDGET_BYTES_MS = 0.02
const BUDGET_DECISION_MS = 0.1
const BUDGET_POLL_MS = 0.01

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const patch: DriftPatchV1 = {
  v: 1,
  adapterId: 'google-ai-mode',
  revision: 42,
  issuedAt: '2026-12-10T09:00:00.000Z',
  expiresAt: '2026-12-24T09:00:00.000Z',
  anchors: [
    { slot: 'turnRoot', selector: '[data-scope-id="turn"]', provenance: 'bench' },
    { slot: 'answerBody', selector: '[data-scope-id="answer"]', provenance: 'bench' },
    { slot: 'composerPlate', selector: '[data-scope-id="composer"]', provenance: 'bench' },
    { slot: 'followingResponse', selector: '[data-scope-id="next"]', provenance: 'bench' },
  ],
}

let ok = true

// canonical bytes (what the signature covers)
const byteSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  canonicalDriftPatchBytes(patch)
  byteSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const bytesP95 = percentile95(byteSamples)
console.log('  canonicalDriftPatchBytes (4 slots) p95: ' + bytesP95.toFixed(4) + ' ms')
if (bytesP95 > BUDGET_BYTES_MS) ok = false

// the full decision path with a resolved verify port
const envelope = { patch, signature: 'AAECAw', keyId: 'bench' }
const verify = async (): Promise<boolean> => true
const decisionSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  await planDriftPatchApply({
    enabled: true,
    adapterId: 'google-ai-mode',
    bundledRevision: 1,
    appliedRevision: null,
    slots: ['turnRoot', 'answerBody', 'composerPlate', 'followingResponse'],
    envelope,
    verify,
    now: NOW,
  })
  decisionSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const decisionP95 = percentile95(decisionSamples)
console.log(
  '  planDriftPatchApply (parse+table, mocked verify) p95: ' + decisionP95.toFixed(4) + ' ms'
)
if (decisionP95 > BUDGET_DECISION_MS) ok = false

// envelope parse alone (fail-closed shape walk)
const text = JSON.stringify(envelope)
const parseSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  parseDriftPatchEnvelope(text)
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const parseP95 = percentile95(parseSamples)
console.log('  parseDriftPatchEnvelope p95: ' + parseP95.toFixed(4) + ' ms')
if (parseP95 > BUDGET_BYTES_MS) ok = false

// the poll plan (the drill bound)
const pollSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  planDriftPatchPoll({ now: NOW, lastCheckAt: NOW - 1000, intervalMs: 3600_000 })
  pollSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const pollP95 = percentile95(pollSamples)
console.log('  planDriftPatchPoll p95: ' + pollP95.toFixed(4) + ' ms')
if (pollP95 > BUDGET_POLL_MS) ok = false

if (ok) {
  console.log('BUDGET OK: M188 drift patch decision path within budget')
} else {
  console.error('BUDGET EXCEEDED: M188 drift patch decision path over budget')
  process.exitCode = 1
}
