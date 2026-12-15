/**
 * M150 walkthrough — the offline-verified license engine.
 *
 *   M150 (milestones/M150.md): "Ed25519 offline-verified license files
 *   with expiry and seat metadata." / "License UI and graceful
 *   degradation of paid features." / "Sponsorship links and contributor
 *   policy."
 *
 * Run: node examples/licensing.mts
 */
import {
  LICENSE_SCHEMA,
  PAID_FEATURES,
  describeLicenseStatus,
  licenseSigningBytes,
  planFeatureGate,
  planSeatActivation,
  verifyLicense,
} from '../packages/core/src/index.ts'

// 1. The open-core boundary: the paid vocabulary is EMPTY by design —
//    "nothing existing becomes paid" (ADR 0114).
console.log('paid features today:', PAID_FEATURES.length)

// 2. The license envelope: the signature covers the canonical
//    (sorted-key) bytes of the unsigned shape.
const unsigned = {
  keyId: 'vexel-license-2026',
  licensee: 'Acme Corp',
  tier: 'team',
  seats: 5,
  issuedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2027-01-01T00:00:00.000Z',
  features: [],
}
const doc = {
  schema: LICENSE_SCHEMA,
  ...unsigned,
  signature: 'c'.repeat(86) + '==',
}
console.log(
  'signing bytes:',
  new TextDecoder().decode(licenseSigningBytes(unsigned)).slice(0, 44) + '…'
)

// 3. Offline verification — the port is Ed25519-verify only; the
//    companion wires node:crypto, the suite wires doubles. No network.
const verdict = await verifyLicense(doc, {
  verifyPort: { verify: (_data, signature) => signature === doc.signature },
  trustedKeyIds: ['vexel-license-2026'],
  now: Date.parse('2026-12-15T00:00:00.000Z'),
})
console.log('verified:', verdict.ok)

// 4. Graceful degradation: a free feature never consults the verdict;
//    a (future) paid id degrades honestly.
const freeGate = planFeatureGate('features.export', { ok: false, code: 'EXPIRED', reason: 'x' })
console.log('free gate:', freeGate.access, '(verdict never consulted)')

// 5. Seat metadata: device-local ledger, exhaustion refused honestly.
const seatPlan = planSeatActivation(verdict, {
  seatId: 'macbook-1',
  activeSeats: [],
  now: Date.parse('2026-12-15T00:00:00.000Z'),
})
console.log(
  'seat claim:',
  seatPlan.ok ? seatPlan.seats.map((s) => s.seatId).join(', ') : seatPlan.reason
)

// 6. The status rows (the license UI's data).
const status = describeLicenseStatus(verdict, seatPlan.ok ? seatPlan.seats : [])
for (const row of status.slice(0, 4)) console.log('  ' + row.label + ': ' + row.value)

console.log('\nM150 example complete.')
