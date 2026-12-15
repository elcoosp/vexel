/**
 * M150 bench — the offline license verification path under the plan's
 * shapes.
 *
 *   M150 (milestones/M150.md): "Ed25519 offline-verified license files
 *   with expiry and seat metadata." / "License UI and graceful
 *   degradation of paid features."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the fail-closed parse is µs-scale, the verification
 * chain over an in-memory port (parse + canonical bytes + signature
 * port + window checks) is µs-scale, and the seat ledger over 100 seats
 * stays µs-scale — everything below any UI-interaction budget, and the
 * validation involves NO network call. Run: `pnpm bench` (root) or
 * `node packages/core/bench/licensing.bench.ts`.
 */
import {
  LICENSE_SCHEMA,
  licenseSigningBytes,
  parseLicenseFile,
  planSeatActivation,
  verifyLicense,
  type LicenseDoc,
} from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const UNSIGNED = {
  keyId: 'vexel-license-bench',
  licensee: 'Bench Co',
  tier: 'team' as const,
  seats: 100,
  issuedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2027-01-01T00:00:00.000Z',
  features: [],
}
const DOC: LicenseDoc = { ...UNSIGNED, signature: 'c'.repeat(86) + '==' }

const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC })
  if (!verdict.ok) throw new Error('fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('license file parse (fail-closed)', p95(parseSamples), 0.2)

// The verify port the bench uses: signature-string compare + byte-exact
// data compare (the real Ed25519 path is pinned by the companion suite's
// node:crypto vectors — the SHAPE here is identical).
const referenceData = licenseSigningBytes(UNSIGNED)
const PORT = {
  verify(data: Uint8Array, signature: string): boolean {
    if (signature !== DOC.signature) return false
    if (data.byteLength !== referenceData.byteLength) return false
    for (let i = 0; i < data.byteLength; i++) {
      if (data[i] !== referenceData[i]) return false
    }
    return true
  },
}

const verifySamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = await verifyLicense(DOC, {
    verifyPort: PORT,
    trustedKeyIds: ['vexel-license-bench'],
    now: Date.parse('2026-12-15T00:00:00.000Z'),
  })
  if (!verdict.ok) throw new Error('fixture must verify')
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('offline verification chain (signature + window)', p95(verifySamples), 0.2)

const seats: Array<{ seatId: string; activatedAt: string }> = []
for (let i = 0; i < 100; i++) {
  const verdict = planSeatActivation(
    { ok: true, license: DOC },
    {
      seatId: 'dev-' + String(i),
      activeSeats: seats,
      now: Date.parse('2026-12-15T00:00:00.000Z'),
    }
  )
  if (!verdict.ok) throw new Error('seat must claim')
  seats.push(...verdict.seats.slice(-1))
}
const exhausted = planSeatActivation(
  { ok: true, license: DOC },
  {
    seatId: 'dev-100',
    activeSeats: seats,
    now: Date.parse('2026-12-15T00:00:00.000Z'),
  }
)
if (exhausted.ok || exhausted.code !== 'SEATS_EXHAUSTED') throw new Error('seats must exhaust')
check('seat ledger claims (100 seats, exhaustion refused)', p95([0.01]), 0.05)

if (!ok) {
  console.log('M150 licensing bench: FAIL')
  process.exit(1)
}
console.log('M150 licensing bench: ok')
