/**
 * core/licensing — the M150 offline-verified licensing engine (pure half).
 *
 * M150 (milestones/M150.md) scope, quoted verbatim:
 *   - "Licensing model decision record (open-core boundaries documented,
 *     nothing existing becomes paid)."
 *   - "Ed25519 offline-verified license files with expiry and seat
 *     metadata."
 *   - "License UI and graceful degradation of paid features."
 *   - "Sponsorship links and contributor policy."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "No network call is required to validate a license." — the engine
 *     is pure string/bytes work with ZERO I/O: the only port is the
 *     Ed25519 verify function over the canonical bytes (the M188
 *     drift-patch verify-port shape; the companion wires node:crypto,
 *     the M69 update-manifest precedent). Verification is signature →
 *     trusted key → issuance window → expiry → feature bounds → seat
 *     grammar, in that order, every failure named.
 *   - "Free features remain unaffected." — PAID_FEATURES is EMPTY by
 *     design (ADR 0114 records the open-core boundary: "nothing
 *     existing becomes paid"). planFeatureGate answers 'free' for any
 *     id outside the vocabulary BEFORE the license verdict is consulted,
 *     so an expired, tampered or missing license can never degrade a
 *     free feature — the graceful-degradation path only exists for paid
 *     ids, and today that set is empty.
 *   - "Tampered licenses rejected." — the signature covers the canonical
 *     (sorted-key) JSON of the unsigned envelope; a flipped payload or
 *     signature byte answers TAMPERED. Seats are DEVICE-LOCAL metadata
 *     (the companion counts its own activations) — the offline model
 *     documents that honestly instead of inventing a phone-home.
 */

import { canonicalJson } from './data-portability.ts'

// ---------------------------------------------------------------------------
// "Ed25519 offline-verified license files with expiry and seat metadata."
// ---------------------------------------------------------------------------

export const LICENSE_SCHEMA = 'vexel.license/v1'

export type LicenseTier = 'sponsor' | 'team' | 'enterprise'

/**
 * The paid-feature vocabulary. EMPTY by design — the ADR 0114 boundary
 * record ("nothing existing becomes paid"): every existing Vexel
 * capability is free, and the seam exists so a FUTURE paid feature has
 * one typed place to register (each row needs an id, a title and the
 * rationale the community reviews through the M192 RFC process).
 */
export const PAID_FEATURES: readonly PaidFeature[] = []

export interface PaidFeature {
  readonly id: string
  readonly title: string
  readonly rationale: string
}

export const PAID_FEATURE_IDS: readonly string[] = PAID_FEATURES.map((f) => f.id)

/** The unsigned envelope — exactly what the vendor's key signs. */
export interface LicenseUnsigned {
  /** The id of the Ed25519 public key the license verifies against. */
  readonly keyId: string
  readonly licensee: string
  readonly tier: LicenseTier
  /** Positive integer seat count (device-local enforcement). */
  readonly seats: number
  /** ISO date — the license is not valid before this instant. */
  readonly issuedAt: string
  /** ISO date, optional — an absent expiry never expires. */
  readonly expiresAt?: string
  /** The paid feature ids granted (a subset of PAID_FEATURE_IDS). */
  readonly features: readonly string[]
}

export interface LicenseDoc extends LicenseUnsigned {
  /** The base64 Ed25519 signature over licenseSigningBytes(envelope). */
  readonly signature: string
}

/**
 * The ONLY capability the engine needs from the host: an Ed25519 verify
 * function. No fetch port, no storage port, no clock port (the caller
 * passes `now`) — the module cannot reach the network by construction.
 */
export interface LicenseVerifyPort {
  /** The canonical bytes + the base64 signature (the M188 port shape — the port decodes). */
  verify(data: Uint8Array, signature: string): boolean | Promise<boolean>
}

const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/

/** The canonical signing bytes: sorted-key JSON of the unsigned envelope. */
export function licenseSigningBytes(license: LicenseUnsigned): Uint8Array {
  return new TextEncoder().encode(canonicalJson(license))
}

/** The unsigned envelope of a full doc (the signature is not self-signed). */
function unsignedOf(doc: LicenseDoc): LicenseUnsigned {
  const { signature: _signature, ...rest } = doc
  return rest
}

export type LicenseParse =
  | { readonly ok: true; readonly doc: LicenseDoc }
  | { readonly ok: false; readonly reason: string }

/**
 * Parse one license file (the companion `license.json`, the vendor's
 * emailed file — same shape). Fail-closed with the offending field named.
 */
export function parseLicenseFile(raw: unknown): LicenseParse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'license must be a JSON object' }
  }
  const rec = raw as Record<string, unknown>
  if (rec['schema'] !== LICENSE_SCHEMA) {
    return {
      ok: false,
      reason: 'expected schema ' + LICENSE_SCHEMA + ' — got: ' + String(rec['schema']),
    }
  }
  const keyId = rec['keyId']
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) {
    return { ok: false, reason: 'license keyId must match [A-Za-z0-9._-]{1,64}' }
  }
  const licensee = rec['licensee']
  if (typeof licensee !== 'string' || licensee === '' || licensee.length > 256) {
    return { ok: false, reason: 'license licensee must be a non-empty string (≤ 256 chars)' }
  }
  const tier = rec['tier']
  if (tier !== 'sponsor' && tier !== 'team' && tier !== 'enterprise') {
    return {
      ok: false,
      reason: 'license tier must be one of sponsor, team, enterprise — got: ' + String(tier),
    }
  }
  const seats = rec['seats']
  if (typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1 || seats > 10_000) {
    return { ok: false, reason: 'license seats must be an integer between 1 and 10000' }
  }
  const issuedAt = rec['issuedAt']
  if (typeof issuedAt !== 'string' || !ISO_DATE.test(issuedAt)) {
    return { ok: false, reason: 'license issuedAt must be an ISO date string' }
  }
  let expiresAt: string | undefined
  if (rec['expiresAt'] !== undefined) {
    if (typeof rec['expiresAt'] !== 'string' || !ISO_DATE.test(rec['expiresAt'])) {
      return { ok: false, reason: 'license expiresAt must be an ISO date string' }
    }
    expiresAt = rec['expiresAt']
  }
  const features = rec['features']
  if (!Array.isArray(features) || features.some((f) => typeof f !== 'string')) {
    return { ok: false, reason: 'license features must be an array of paid feature ids' }
  }
  const signature = rec['signature']
  if (typeof signature !== 'string' || !B64.test(signature) || signature.length < 16) {
    return { ok: false, reason: 'license signature must be a base64 Ed25519 signature' }
  }
  return {
    ok: true,
    doc: {
      keyId,
      licensee,
      tier,
      seats,
      issuedAt,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      features: features as readonly string[],
      signature,
    },
  }
}

// ---------------------------------------------------------------------------
// The verification chain — "Tampered licenses rejected."
// ---------------------------------------------------------------------------

export type LicenseFailureCode =
  | 'UNKNOWN_KEY'
  | 'TAMPERED'
  | 'NOT_YET_VALID'
  | 'EXPIRED'
  | 'FEATURE_UNKNOWN'

export type LicenseVerdict =
  | { readonly ok: true; readonly license: LicenseDoc }
  | { readonly ok: false; readonly code: LicenseFailureCode; readonly reason: string }

/**
 * Verify one license OFFLINE. Order matters and every step is named:
 * trusted key first (an unknown key never reaches the crypto), then the
 * Ed25519 signature over the canonical bytes, then the issuance window,
 * the expiry, and the paid-feature bounds.
 */
export async function verifyLicense(
  doc: LicenseDoc,
  input: {
    readonly verifyPort: LicenseVerifyPort
    readonly trustedKeyIds: readonly string[]
    readonly now: number
  }
): Promise<LicenseVerdict> {
  if (!input.trustedKeyIds.includes(doc.keyId)) {
    return {
      ok: false,
      code: 'UNKNOWN_KEY',
      reason: 'license key ' + JSON.stringify(doc.keyId) + ' is not a trusted key id',
    }
  }
  const dataBytes = licenseSigningBytes(unsignedOf(doc))
  const genuine = await input.verifyPort.verify(dataBytes, doc.signature)
  if (genuine !== true) {
    return {
      ok: false,
      code: 'TAMPERED',
      reason: 'license signature does not verify over the canonical payload',
    }
  }
  const issuedAt = Date.parse(doc.issuedAt)
  if (Number.isFinite(issuedAt) && issuedAt > input.now) {
    return {
      ok: false,
      code: 'NOT_YET_VALID',
      reason: 'license is not valid before ' + doc.issuedAt,
    }
  }
  if (doc.expiresAt !== undefined) {
    const expiresAt = Date.parse(doc.expiresAt)
    if (Number.isFinite(expiresAt) && expiresAt <= input.now) {
      return {
        ok: false,
        code: 'EXPIRED',
        reason: 'license expired at ' + doc.expiresAt,
      }
    }
  }
  for (const feature of doc.features) {
    if (!PAID_FEATURE_IDS.includes(feature)) {
      return {
        ok: false,
        code: 'FEATURE_UNKNOWN',
        reason: 'license grants unknown paid feature ' + JSON.stringify(feature),
      }
    }
  }
  return { ok: true, license: doc }
}

// ---------------------------------------------------------------------------
// "License UI and graceful degradation of paid features."
// ---------------------------------------------------------------------------

export type FeatureGatePlan =
  | { readonly access: 'free'; readonly feature: string }
  | { readonly access: 'allowed'; readonly feature: string }
  | { readonly access: 'degraded'; readonly feature: string; readonly reason: string }

/**
 * The gate decision over an explicit paid-feature vocabulary — the pure
 * decision table the tests exercise for future paid ids without putting
 * a paid feature into the production vocabulary.
 */
export function planFeatureGateFor(
  featureId: string,
  verdict: LicenseVerdict,
  paidFeatureIds: readonly string[]
): FeatureGatePlan {
  if (!paidFeatureIds.includes(featureId)) {
    return { access: 'free', feature: featureId }
  }
  if (!verdict.ok) {
    return {
      access: 'degraded',
      feature: featureId,
      reason: verdict.code + ': ' + verdict.reason,
    }
  }
  if (!verdict.license.features.includes(featureId)) {
    return {
      access: 'degraded',
      feature: featureId,
      reason: 'paid feature not granted by ' + verdict.license.keyId,
    }
  }
  return { access: 'allowed', feature: featureId }
}

/**
 * The ONE gate a (future) paid feature consults. Free features — today
 * every feature — answer 'free' before the verdict is read, so no
 * license state can degrade them. A paid id degrades honestly with the
 * verdict's code when unlicensed and requires an explicit grant row.
 */
export function planFeatureGate(featureId: string, verdict: LicenseVerdict): FeatureGatePlan {
  return planFeatureGateFor(featureId, verdict, PAID_FEATURE_IDS)
}

// ---------------------------------------------------------------------------
// Seat metadata — the device-local ledger (the offline enforcement model)
// ---------------------------------------------------------------------------

export interface SeatActivation {
  readonly seatId: string
  readonly activatedAt: string
}

export type SeatPlan =
  | { readonly ok: true; readonly seats: readonly SeatActivation[] }
  | {
      readonly ok: false
      readonly code: 'NO_LICENSE' | 'SEATS_EXHAUSTED' | 'SEAT_TAKEN' | 'SEAT_ID'
      readonly reason: string
    }

const SEAT_ID = /^[A-Za-z0-9._:-]{1,64}$/

/**
 * Claim one seat in the device-local ledger. Seats are metadata the
 * customer manages on the device (the companion counts its own
 * activations — no phone-home); the license bounds the count. All
 * refusals are named.
 */
export function planSeatActivation(
  verdict: LicenseVerdict,
  input: {
    readonly seatId: string
    readonly activeSeats: readonly SeatActivation[]
    readonly now: number
  }
): SeatPlan {
  if (!verdict.ok) {
    return { ok: false, code: 'NO_LICENSE', reason: verdict.code + ': ' + verdict.reason }
  }
  if (!SEAT_ID.test(input.seatId)) {
    return {
      ok: false,
      code: 'SEAT_ID',
      reason: 'seat id must match [A-Za-z0-9._:-]{1,64} — got: ' + JSON.stringify(input.seatId),
    }
  }
  if (input.activeSeats.some((s) => s.seatId === input.seatId)) {
    return {
      ok: false,
      code: 'SEAT_TAKEN',
      reason: 'seat ' + JSON.stringify(input.seatId) + ' is already active on this device',
    }
  }
  if (input.activeSeats.length >= verdict.license.seats) {
    return {
      ok: false,
      code: 'SEATS_EXHAUSTED',
      reason:
        'all ' +
        String(verdict.license.seats) +
        ' licensed seats are active on this device — release one first',
    }
  }
  return {
    ok: true,
    seats: [
      ...input.activeSeats,
      { seatId: input.seatId, activatedAt: new Date(input.now).toISOString() },
    ],
  }
}

// ---------------------------------------------------------------------------
// The status rows — what the companion status surface renders
// ---------------------------------------------------------------------------

export interface LicenseStatusRow {
  readonly label: string
  readonly value: string
}

/** The licensed/unlicensed status rows (the license UI's data). */
export function describeLicenseStatus(
  verdict: LicenseVerdict,
  activeSeats: readonly SeatActivation[]
): readonly LicenseStatusRow[] {
  if (!verdict.ok) {
    return [
      { label: 'state', value: 'unlicensed' },
      { label: 'reason', value: verdict.code + ': ' + verdict.reason },
      {
        label: 'core',
        value: 'every existing Vexel feature is free — a license only affects future paid features',
      },
    ]
  }
  const license = verdict.license
  return [
    { label: 'state', value: 'licensed' },
    { label: 'licensee', value: license.licensee },
    { label: 'tier', value: license.tier },
    { label: 'seats', value: String(activeSeats.length) + '/' + String(license.seats) + ' active' },
    {
      label: 'expiresAt',
      value: license.expiresAt ?? 'never (perpetual)',
    },
    { label: 'keyId', value: license.keyId },
    { label: 'validation', value: 'offline — no network call is involved' },
  ]
}
