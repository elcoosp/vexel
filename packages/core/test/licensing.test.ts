/**
 * M150 — Sustainability: optional offline-verified licensing and
 * sponsorship (pure half).
 *
 * milestones/M150.md scope, quoted verbatim:
 *   - "Licensing model decision record (open-core boundaries documented,
 *     nothing existing becomes paid)."
 *   - "Ed25519 offline-verified license files with expiry and seat
 *     metadata."
 *   - "License UI and graceful degradation of paid features."
 *   - "Sponsorship links and contributor policy."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "No network call is required to validate a license." — the engine
 *     is pure string/bytes work: the ONLY port is the Ed25519 verify
 *     function (the M188 drift-patch port shape), the module imports no
 *     node built-in and contains no network primitives (the egress pin
 *     greps the source), and verification is signature + expiry + seat
 *     metadata only.
 *   - "Free features remain unaffected." — PAID_FEATURES is EMPTY by
 *     design (ADR 0114: "nothing existing becomes paid"); a feature id
 *     outside the vocabulary answers 'free' BEFORE the license verdict
 *     is even consulted — an expired, tampered or missing license can
 *     never degrade a free feature.
 *   - "Tampered licenses rejected." — the signature verifies over the
 *     canonical (sorted-key) bytes of the unsigned envelope; any byte
 *     flipped in the payload or the signature answers TAMPERED with the
 *     named reason, as does an unknown key, an expiry in the past and a
 *     seat count past the licensed seats.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  LICENSE_SCHEMA,
  PAID_FEATURES,
  describeLicenseStatus,
  licenseSigningBytes,
  parseLicenseFile,
  planFeatureGate,
  planFeatureGateFor,
  planSeatActivation,
  verifyLicense,
  type LicenseDoc,
  type LicenseVerifyPort,
} from '../src/licensing.ts'

const NOW = Date.parse('2026-12-15T00:00:00.000Z')
const TRUSTED = ['vexel-license-2026']

/**
 * In-memory verify port that models real verification: the signature
 * value matches AND the signed data is byte-identical to the canonical
 * bytes of the ORIGINAL unsigned envelope — so a payload flip refuses.
 */
function fixedPort(
  referenceSig: string,
  referenceData: Uint8Array
): LicenseVerifyPort & { calls: number } {
  let calls = 0
  return {
    get calls() {
      return calls
    },
    verify(data: Uint8Array, signature: string): boolean {
      calls++
      if (signature !== referenceSig) return false
      if (data.byteLength !== referenceData.byteLength) return false
      for (let i = 0; i < data.byteLength; i++) {
        if (data[i] !== referenceData[i]) return false
      }
      return true
    },
  }
}

const REFERENCE_PORT = () => fixedPort(REFERENCE_SIG, licenseSigningBytes(UNSIGNED))

const UNSIGNED = {
  keyId: 'vexel-license-2026',
  licensee: 'Acme Corp',
  tier: 'team' as const,
  seats: 5,
  issuedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2027-01-01T00:00:00.000Z',
  features: [],
}

/** The reference "signature" (the fixed port accepts exactly this). */
const REFERENCE_SIG = 'r3f3r3nc3-s1gn4tur3'

const DOC: LicenseDoc = { ...UNSIGNED, signature: REFERENCE_SIG }

// ---------------------------------------------------------------------------
// "Ed25519 offline-verified license files with expiry and seat metadata."
// ---------------------------------------------------------------------------

describe('parseLicenseFile — the fail-closed license file', () => {
  it('parses a valid license doc with tier, seats and expiry', () => {
    const verdict = parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC })
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.doc.licensee).toBe('Acme Corp')
    expect(verdict.doc.tier).toBe('team')
    expect(verdict.doc.seats).toBe(5)
    expect(verdict.doc.expiresAt).toBe('2027-01-01T00:00:00.000Z')
  })

  it('refuses a wrong schema, bad tiers, non-integer seats and missing fields', () => {
    expect(parseLicenseFile({ ...DOC, schema: 'vexel.license/v9' }).ok).toBe(false)
    expect(parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC, tier: 'ultimate' }).ok).toBe(false)
    expect(parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC, seats: 2.5 }).ok).toBe(false)
    expect(parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC, seats: 0 }).ok).toBe(false)
    expect(parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC, licensee: '' }).ok).toBe(false)
    expect(parseLicenseFile({ schema: LICENSE_SCHEMA, ...DOC, issuedAt: 'not-a-date' }).ok).toBe(
      false
    )
    expect(parseLicenseFile('nope' as unknown).ok).toBe(false)
  })

  it('the signing bytes are the canonical sorted-key form of the unsigned envelope', () => {
    const bytes = new TextDecoder().decode(licenseSigningBytes(UNSIGNED))
    // canonicalJson: sorted keys, no signature field.
    expect(bytes.startsWith('{"expiresAt"')).toBe(true)
    expect(bytes).not.toContain('signature')
    // Deterministic — the same envelope signs identically.
    expect(new TextDecoder().decode(licenseSigningBytes(UNSIGNED))).toBe(bytes)
  })
})

describe('verifyLicense — the offline verification chain', () => {
  it('verifies signature, key, expiry and feature bounds in order', async () => {
    const port = REFERENCE_PORT()
    const verdict = await verifyLicense(DOC, {
      verifyPort: port,
      trustedKeyIds: TRUSTED,
      now: NOW,
    })
    expect(verdict.ok).toBe(true)
    expect(port.calls).toBe(1)
  })

  it('rejects a tampered payload (any payload byte flip fails the signature)', async () => {
    const tampered: LicenseDoc = { ...DOC, licensee: 'Evil Corp' }
    const verdict = await verifyLicense(tampered, {
      verifyPort: REFERENCE_PORT(),
      trustedKeyIds: TRUSTED,
      now: NOW,
    })
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('TAMPERED')
  })

  it('rejects a tampered signature and an unknown key before touching expiry', async () => {
    const badSig = await verifyLicense(
      { ...DOC, signature: 'b4d-s1gn4tur3' },
      {
        verifyPort: REFERENCE_PORT(),
        trustedKeyIds: TRUSTED,
        now: NOW,
      }
    )
    expect(badSig.ok).toBe(false)
    if (!badSig.ok) expect(badSig.code).toBe('TAMPERED')

    const unknownKey = await verifyLicense(DOC, {
      verifyPort: REFERENCE_PORT(),
      trustedKeyIds: ['some-other-key'],
      now: NOW,
    })
    expect(unknownKey.ok).toBe(false)
    if (!unknownKey.ok) {
      expect(unknownKey.code).toBe('UNKNOWN_KEY')
      expect(unknownKey.reason).toContain('vexel-license-2026')
    }
  })

  it('rejects expired and not-yet-valid licenses with named codes', async () => {
    const expired = await verifyLicense(DOC, {
      verifyPort: REFERENCE_PORT(),
      trustedKeyIds: TRUSTED,
      now: Date.parse('2027-06-01T00:00:00.000Z'),
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.code).toBe('EXPIRED')

    const earlyDoc = { ...DOC, issuedAt: '2027-01-01T00:00:00.000Z' }
    const early = await verifyLicense(earlyDoc, {
      verifyPort: fixedPort(
        REFERENCE_SIG,
        licenseSigningBytes({ ...UNSIGNED, issuedAt: '2027-01-01T00:00:00.000Z' })
      ),
      trustedKeyIds: TRUSTED,
      now: NOW,
    })
    expect(early.ok).toBe(false)
    if (!early.ok) expect(early.code).toBe('NOT_YET_VALID')
  })

  it('refuses unknown paid feature grants at verify time', async () => {
    const grantDoc = { ...DOC, features: ['future.paidThing'] }
    const verdict = await verifyLicense(grantDoc, {
      verifyPort: fixedPort(
        REFERENCE_SIG,
        licenseSigningBytes({ ...UNSIGNED, features: ['future.paidThing'] })
      ),
      trustedKeyIds: TRUSTED,
      now: NOW,
    })
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('FEATURE_UNKNOWN')
  })

  // M26: skipped while Stryker mutates — regex bans over SOURCE TEXT read
  // the instrumented text in the mutator sandbox; the pristine egress pin
  // runs in every normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'the verify port is the ONLY capability — no network seam exists (egress pin)',
    () => {
      const source = readFileSync(new URL('../src/licensing.ts', import.meta.url), 'utf8')
      // "No network call is required to validate a license." — structurally:
      // no node imports, no fetch primitives, no transport of any kind.
      expect(source).not.toMatch(/from ['"]node:/)
      expect(source).not.toMatch(/\bfetch\s*\(/)
      expect(source).not.toMatch(/XMLHttpRequest|WebSocket|navigator\.sendBeacon/)
      expect(source).not.toMatch(/chrome\.runtime|browser\.runtime/)
      expect(source).toMatch(/interface LicenseVerifyPort/)
    }
  )
})

// ---------------------------------------------------------------------------
// "Free features remain unaffected." + graceful degradation
// ---------------------------------------------------------------------------

describe('planFeatureGate — the degradation decision table', () => {
  it('answers free for anything outside PAID_FEATURES before reading the verdict', () => {
    expect(PAID_FEATURES).toHaveLength(0) // ADR 0114: nothing existing becomes paid
    const gate = planFeatureGate('features.export', { ok: false, code: 'TAMPERED', reason: 'x' })
    expect(gate).toEqual({ access: 'free', feature: 'features.export' })
    // The verdict is never consulted for free features.
    const broken = planFeatureGate('features.paste', undefined as unknown as never)
    expect(broken.access).toBe('free')
  })

  it('degrades a paid feature honestly on an unlicensed/tampered/expired verdict', () => {
    const gate = planFeatureGateFor(
      'future.teamDash',
      { ok: false, code: 'EXPIRED', reason: 'expired 2027-01-01' },
      ['future.teamDash']
    )
    expect(gate.access).toBe('degraded')
    if (gate.access === 'degraded') expect(gate.reason).toContain('EXPIRED')
  })

  it('allows a paid feature only when the license grants it', () => {
    const okLicense = { ok: true, license: { ...DOC, features: ['future.teamDash'] } } as const
    expect(planFeatureGateFor('future.teamDash', okLicense, ['future.teamDash'])).toEqual({
      access: 'allowed',
      feature: 'future.teamDash',
    })
    const notGranted = planFeatureGateFor('future.other', okLicense, [
      'future.teamDash',
      'future.other',
    ])
    expect(notGranted.access).toBe('degraded')
    if (notGranted.access === 'degraded') expect(notGranted.reason).toMatch(/not granted/)
  })
})

// ---------------------------------------------------------------------------
// Seat metadata — the device-local, offline enforcement
// ---------------------------------------------------------------------------

describe('planSeatActivation — the seat ledger', () => {
  const okLicense = { ok: true, license: DOC } as const

  it('claims a free seat and records it deterministically', () => {
    const plan = planSeatActivation(okLicense, { seatId: 'macbook-1', activeSeats: [], now: NOW })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.seats).toEqual([{ seatId: 'macbook-1', activatedAt: '2026-12-15T00:00:00.000Z' }])
  })

  it('refuses past the licensed seats and a taken seat (named codes)', () => {
    const seats = [1, 2, 3, 4, 5].map((n) => ({
      seatId: 'dev-' + String(n),
      activatedAt: '2026-12-01T00:00:00.000Z',
    }))
    const exhausted = planSeatActivation(okLicense, {
      seatId: 'dev-6',
      activeSeats: seats,
      now: NOW,
    })
    expect(exhausted.ok).toBe(false)
    if (!exhausted.ok) expect(exhausted.code).toBe('SEATS_EXHAUSTED')

    const taken = planSeatActivation(okLicense, { seatId: 'dev-1', activeSeats: seats, now: NOW })
    expect(taken.ok).toBe(false)
    if (!taken.ok) expect(taken.code).toBe('SEAT_TAKEN')
  })

  it('refuses a bad seat id and seats on a failed license', () => {
    const badId = planSeatActivation(okLicense, {
      seatId: 'bad seat id!',
      activeSeats: [],
      now: NOW,
    })
    expect(badId.ok).toBe(false)
    if (!badId.ok) expect(badId.code).toBe('SEAT_ID')
    const noLicense = planSeatActivation({ ok: false, code: 'TAMPERED', reason: 'x' } as const, {
      seatId: 'dev-1',
      activeSeats: [],
      now: NOW,
    })
    expect(noLicense.ok).toBe(false)
    if (!noLicense.ok) expect(noLicense.code).toBe('NO_LICENSE')
  })
})

// ---------------------------------------------------------------------------
// "License UI and graceful degradation." — the status rows
// ---------------------------------------------------------------------------

describe('describeLicenseStatus — the status rows', () => {
  it('renders the licensed rows with tier, seats and expiry', async () => {
    const verdict = await verifyLicense(DOC, {
      verifyPort: REFERENCE_PORT(),
      trustedKeyIds: TRUSTED,
      now: NOW,
    })
    const rows = describeLicenseStatus(verdict, [
      { seatId: 'macbook-1', activatedAt: '2026-12-15T00:00:00.000Z' },
    ])
    const byLabel = new Map(rows.map((r) => [r.label, r.value]))
    expect(byLabel.get('state')).toBe('licensed')
    expect(byLabel.get('tier')).toBe('team')
    expect(byLabel.get('seats')).toBe('1/5 active')
    expect(byLabel.get('expiresAt')).toBe('2027-01-01T00:00:00.000Z')
  })

  it('renders the honest degraded rows when no valid license exists', () => {
    const rows = describeLicenseStatus(
      { ok: false, code: 'EXPIRED', reason: 'expired' } as const,
      []
    )
    const byLabel = new Map(rows.map((r) => [r.label, r.value]))
    expect(byLabel.get('state')).toBe('unlicensed')
    expect(byLabel.get('reason')).toBe('EXPIRED: expired')
    // The free-tier statement is explicit — the open-core boundary.
    expect(byLabel.get('core')).toMatch(/free/)
  })
})
