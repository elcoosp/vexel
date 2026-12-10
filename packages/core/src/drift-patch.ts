/**
 * M188 (milestones/M188.md) — DOM drift defense: signed declarative
 * selector hot-patches.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Schema for declarative selector tables with provenance and expiry."
 *   "Ed25519 signature verification; opt-in channel; fall back to bundled
 *    tables."
 *   "Rollback and kill switch."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Tampered updates rejected."
 *   - "Bundled fallback always works."
 *   - "Selector update reaches users within 6 h of canary alert in a
 *     drill."
 *
 * The patch format is strictly declarative — selector STRINGS for named
 * adapter slots with per-slot provenance and a mandatory expiry, no
 * expressions, no code (the store-compliance posture: data only, no
 * execution). Every decision lives in ONE table
 * (`planDriftPatchApply`): the opt-in gate (the kill switch IS the
 * opt-in, default off), fail-closed envelope validation, Ed25519
 * verification over canonical bytes (the crypto itself rides an injected
 * port — `@vexel/core` stays zero-dependency), revision monotonicity (a
 * downgrade or replay is a rejection), expiry, the adapter's slot
 * vocabulary and a selector sanity grammar. Every rejection answers with
 * `overrides: null` so the caller keeps the bundled table — the fallback
 * is the absence of an override, never a degraded half-state.
 *
 * The drill bound is mechanical: `DRIFT_PATCH_MAX_POLL_MS` caps how long
 * an opted-in client may go between channel checks (6 h). A canary alert
 * → maintainer publishes a signed patch → the next bounded poll applies
 * it with no store review, which is exactly the "within 6 h" the plan
 * pins; the operational drill records the wall-clock numbers in the
 * drift dashboard state.
 */
export const DRIFT_PATCH_MAX_POLL_MS = 6 * 60 * 60 * 1000
/** The minimum honest poll cadence (a channel check is not a busy loop). */
export const DRIFT_PATCH_MIN_POLL_MS = 60 * 1000

export interface DriftPatchAnchor {
  /** The adapter's slot id (e.g. `turnRoot`) — vocabulary-checked. */
  slot: string
  /** The replacement selector, declarative CSS only. */
  selector: string
  /** Where this selector came from (canary capture, corpus, …). */
  provenance: string
}

export interface DriftPatchV1 {
  v: 1
  adapterId: string
  /** Monotonic per adapter; a downgrade or replay is a rejection. */
  revision: number
  issuedAt: string
  /** Mandatory: a patch older than its expiry is refused. */
  expiresAt: string
  anchors: readonly DriftPatchAnchor[]
}

export interface DriftPatchEnvelope {
  patch: DriftPatchV1
  /** Base64 Ed25519 signature over `canonicalDriftPatchBytes(patch)`. */
  signature: string
  keyId: string
}

export type DriftPatchRejection =
  | 'disabled'
  | 'invalid-envelope'
  | 'adapter-unknown'
  | 'bad-signature'
  | 'revision-not-newer'
  | 'expired'
  | 'unknown-slot'
  | 'invalid-selector'

export type DriftPatchDecision =
  | {
      action: 'apply'
      patch: DriftPatchV1
      overrides: Readonly<Record<string, string>>
      detail: string
    }
  | { action: 'reject'; reason: DriftPatchRejection; detail: string; overrides: null }

/** The Ed25519 verification seam — WebCrypto in the extension, test doubles in the suite. */
export type DriftPatchVerifyPort = (
  bytes: Uint8Array,
  signature: string,
  keyId: string
) => Promise<boolean>

/**
 * The exact bytes a signature covers: stable field order, anchors sorted
 * by slot, no whitespace ambiguity — two JSON texts of the same patch
 * canonically agree, so re-serialization never breaks a signature.
 */
export function canonicalDriftPatchBytes(patch: DriftPatchV1): Uint8Array {
  const canonical = {
    adapterId: patch.adapterId,
    anchors: [...patch.anchors]
      .sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0))
      .map((a) => ({ provenance: a.provenance, selector: a.selector, slot: a.slot })),
    expiresAt: patch.expiresAt,
    issuedAt: patch.issuedAt,
    revision: patch.revision,
    v: patch.v,
  }
  return new TextEncoder().encode(JSON.stringify(canonical))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse an envelope fail-closed: every field shape-checked, nothing
 * coerced, no unknown-version tolerance.
 */
export function parseDriftPatchEnvelope(
  text: string
): { ok: true; envelope: DriftPatchEnvelope } | { ok: false; reason: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid JSON' }
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: 'not an object' }
  const patchRaw = parsed['patch']
  if (!isPlainObject(patchRaw)) return { ok: false, reason: 'patch missing' }
  if (patchRaw['v'] !== 1) return { ok: false, reason: 'unsupported patch version' }
  if (typeof patchRaw['adapterId'] !== 'string' || patchRaw['adapterId'].length === 0)
    return { ok: false, reason: 'adapterId missing' }
  if (!Number.isInteger(patchRaw['revision']) || (patchRaw['revision'] as number) < 1)
    return { ok: false, reason: 'revision must be a positive integer' }
  for (const field of ['issuedAt', 'expiresAt'] as const) {
    if (typeof patchRaw[field] !== 'string' || Number.isNaN(Date.parse(patchRaw[field] as string)))
      return { ok: false, reason: field + ' must be an ISO date' }
  }
  if (!Array.isArray(patchRaw['anchors']) || patchRaw['anchors'].length === 0)
    return { ok: false, reason: 'anchors must be a non-empty array' }
  for (const anchor of patchRaw['anchors'] as unknown[]) {
    if (!isPlainObject(anchor)) return { ok: false, reason: 'anchor not an object' }
    for (const field of ['slot', 'selector', 'provenance'] as const) {
      if (typeof anchor[field] !== 'string' || (anchor[field] as string).length === 0)
        return { ok: false, reason: 'anchor ' + field + ' missing' }
    }
  }
  if (typeof parsed['signature'] !== 'string' || parsed['signature'].length === 0)
    return { ok: false, reason: 'signature missing' }
  if (typeof parsed['keyId'] !== 'string' || parsed['keyId'].length === 0)
    return { ok: false, reason: 'keyId missing' }
  return {
    ok: true,
    envelope: {
      patch: {
        v: 1,
        adapterId: patchRaw['adapterId'] as string,
        revision: patchRaw['revision'] as number,
        issuedAt: patchRaw['issuedAt'] as string,
        expiresAt: patchRaw['expiresAt'] as string,
        anchors: (
          patchRaw['anchors'] as { slot: string; selector: string; provenance: string }[]
        ).map((a) => ({
          slot: a.slot,
          selector: a.selector,
          provenance: a.provenance,
        })),
      },
      signature: parsed['signature'] as string,
      keyId: parsed['keyId'] as string,
    },
  }
}

/** Declarative CSS selector grammar — no markup, no code, bounded size. */
const SELECTOR_GRAMMAR = /^[A-Za-z0-9\s.,#::[\]()="'^$*|~+>_>-]+$/

function selectorIsDeclarative(selector: string): boolean {
  if (selector.length === 0 || selector.length > 512) return false
  if (/[<>`]/.test(selector)) return false
  return SELECTOR_GRAMMAR.test(selector)
}

export interface DriftPatchApplyInput {
  /** The opt-in gate — the kill switch IS the opt-in (default off). */
  enabled: boolean
  /** The adapter the caller would apply the patch to. */
  adapterId: string
  /** The bundled table's revision (the floor a patch must exceed). */
  bundledRevision: number
  /** The currently applied patch revision (null = none). */
  appliedRevision: number | null
  /** The adapter's slot vocabulary (its own anchor table keys). */
  slots: readonly string[]
  /** The untrusted envelope straight off the channel. */
  envelope: unknown
  verify: DriftPatchVerifyPort
  now: number
}

/**
 * The ONE decision table. Never throws: a throwing verify port degrades
 * into `bad-signature`, a malformed envelope into `invalid-envelope` —
 * and every rejection carries `overrides: null`, so the bundled table
 * keeps resolving (the "bundled fallback always works" acceptance).
 */
export async function planDriftPatchApply(
  input: DriftPatchApplyInput
): Promise<DriftPatchDecision> {
  if (!input.enabled) {
    return {
      action: 'reject',
      reason: 'disabled',
      detail: 'the drift channel is the opt-in and it is off',
      overrides: null,
    }
  }
  if (!isPlainObject(input.envelope)) {
    return {
      action: 'reject',
      reason: 'invalid-envelope',
      detail: 'envelope not an object',
      overrides: null,
    }
  }
  const parsed = parseDriftPatchEnvelope(JSON.stringify(input.envelope))
  if (!parsed.ok) {
    return { action: 'reject', reason: 'invalid-envelope', detail: parsed.reason, overrides: null }
  }
  const { patch, signature, keyId } = parsed.envelope
  if (patch.adapterId !== input.adapterId) {
    return {
      action: 'reject',
      reason: 'adapter-unknown',
      detail: 'patch targets ' + patch.adapterId + ', the active adapter is ' + input.adapterId,
      overrides: null,
    }
  }
  let verified: boolean
  try {
    verified = await input.verify(canonicalDriftPatchBytes(patch), signature, keyId)
  } catch {
    verified = false
  }
  if (!verified) {
    return {
      action: 'reject',
      reason: 'bad-signature',
      detail: 'Ed25519 verification refused the patch',
      overrides: null,
    }
  }
  const floor = Math.max(input.bundledRevision, input.appliedRevision ?? 0)
  if (patch.revision <= floor) {
    return {
      action: 'reject',
      reason: 'revision-not-newer',
      detail: 'revision ' + patch.revision + ' ≤ applied floor ' + floor + ' (downgrade or replay)',
      overrides: null,
    }
  }
  if (Date.parse(patch.expiresAt) <= input.now) {
    return {
      action: 'reject',
      reason: 'expired',
      detail: 'expired at ' + patch.expiresAt,
      overrides: null,
    }
  }
  const slotSet = new Set(input.slots)
  for (const anchor of patch.anchors) {
    if (!slotSet.has(anchor.slot)) {
      return {
        action: 'reject',
        reason: 'unknown-slot',
        detail: 'slot not in the adapter vocabulary: ' + anchor.slot,
        overrides: null,
      }
    }
  }
  for (const anchor of patch.anchors) {
    if (!selectorIsDeclarative(anchor.selector)) {
      return {
        action: 'reject',
        reason: 'invalid-selector',
        detail: 'selector outside the declarative grammar: ' + anchor.selector.slice(0, 64),
        overrides: null,
      }
    }
  }
  const overrides: Record<string, string> = {}
  for (const anchor of patch.anchors) overrides[anchor.slot] = anchor.selector
  return {
    action: 'apply',
    patch,
    overrides,
    detail:
      'revision ' + patch.revision + ' (' + patch.anchors.length + ' slots) from key ' + keyId,
  }
}

export interface DriftPatchPollInput {
  now: number
  /** Last channel check (epoch ms); 0 = never checked. */
  lastCheckAt: number
  /** The configured cadence; clamped into [1 min, 6 h]. */
  intervalMs: number
}

export interface DriftPatchPollPlan {
  check: boolean
  /** When not checking: the bounded delay until the next check. */
  delayMs: number
}

/**
 * The bounded poll cadence: a configured interval is clamped so a client
 * can never go longer than `DRIFT_PATCH_MAX_POLL_MS` (6 h) between
 * checks — the mechanical half of the "within 6 h of a canary alert"
 * acceptance (the other half is that a data-only patch needs no store
 * review).
 */
export function planDriftPatchPoll(input: DriftPatchPollInput): DriftPatchPollPlan {
  const interval = Math.min(
    DRIFT_PATCH_MAX_POLL_MS,
    Math.max(DRIFT_PATCH_MIN_POLL_MS, input.intervalMs)
  )
  const due = input.lastCheckAt + interval
  if (input.now >= due) return { check: true, delayMs: 0 }
  return { check: false, delayMs: due - input.now }
}
