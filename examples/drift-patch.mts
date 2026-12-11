/**
 * M188 example — the signed selector hot-patch channel end to end,
 * without the extension: key generation, patch construction, signing,
 * the canonical-bytes round trip, the decision table (accept, tamper,
 * downgrade, expiry), the bounded drill schedule and the rollback — all
 * over webcrypto and in-memory ports, no fetch, no chrome.*.
 *
 * Run: node examples/drift-patch.mts
 */

import {
  DRIFT_PATCH_MAX_POLL_MS,
  canonicalDriftPatchBytes,
  planDriftPatchApply,
  planDriftPatchPoll,
  type DriftPatchV1,
} from '../packages/core/src/drift-patch.ts'

// ---------------------------------------------------------------------------
// 1. The maintainer's keypair (the pinned public key half in production).
const pair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
  'sign',
  'verify',
])
const keyId = 'drill-ed25519'
const sign = async (bytes: Uint8Array): Promise<string> =>
  Buffer.from(
    await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, bytes as BufferSource)
  ).toString('base64')
const verify = async (bytes: Uint8Array, signature: string, id: string): Promise<boolean> => {
  if (id !== keyId) return false
  try {
    return await globalThis.crypto.subtle.verify(
      { name: 'Ed25519' },
      pair.publicKey,
      Buffer.from(signature, 'base64') as BufferSource,
      bytes as BufferSource
    )
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// 2. The declarative patch: selector strings only, provenance, expiry.
const patch: DriftPatchV1 = {
  v: 1,
  adapterId: 'google-ai-mode',
  revision: 7,
  issuedAt: '2026-12-10T09:00:00.000Z',
  expiresAt: '2026-12-24T09:00:00.000Z',
  anchors: [
    {
      slot: 'turnRoot',
      selector: '[data-scope-id="turn"]',
      provenance: 'live corpus 2026-12-10 (M188 drill)',
    },
    {
      slot: 'answerBody',
      selector: '[data-scope-id="answer"]',
      provenance: 'live corpus 2026-12-10',
    },
  ],
}
const signature = await sign(canonicalDriftPatchBytes(patch))
console.log(
  '1. patch rev ' +
    patch.revision +
    ' signed over ' +
    canonicalDriftPatchBytes(patch).length +
    ' canonical bytes'
)

// ---------------------------------------------------------------------------
// 3. The decision table — the ONE place the channel policy lives.
const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const SLOTS = ['turnRoot', 'turnRootFallback', 'answerBody', 'composerPlate']
const applied = await planDriftPatchApply({
  enabled: true,
  adapterId: 'google-ai-mode',
  bundledRevision: 1,
  appliedRevision: null,
  slots: SLOTS,
  envelope: { patch, signature, keyId },
  verify,
  now: NOW,
})
console.log(
  '2. verified patch →',
  applied.action,
  applied.action === 'apply' ? JSON.stringify(applied.overrides) : applied.detail
)

// A tampered selector (one byte changed after signing) is refused.
const tampered: DriftPatchV1 = {
  ...patch,
  anchors: [{ ...patch.anchors[0]!, selector: '[data-scope-id="turnX"]' }],
}
const tamperedVerdict = await planDriftPatchApply({
  enabled: true,
  adapterId: 'google-ai-mode',
  bundledRevision: 1,
  appliedRevision: null,
  slots: SLOTS,
  envelope: { patch: tampered, signature, keyId },
  verify,
  now: NOW,
})
console.log(
  '3. tampered patch →',
  tamperedVerdict.action,
  tamperedVerdict.action === 'reject' ? tamperedVerdict.reason : ''
)

// A downgrade (a replayed older revision) is refused.
const downgrade = await planDriftPatchApply({
  enabled: true,
  adapterId: 'google-ai-mode',
  bundledRevision: 1,
  appliedRevision: 9,
  slots: SLOTS,
  envelope: { patch, signature, keyId },
  verify,
  now: NOW,
})
console.log(
  '4. replayed revision →',
  downgrade.action,
  downgrade.action === 'reject' ? downgrade.reason : ''
)

// The kill switch IS the opt-in (default off).
const gated = await planDriftPatchApply({
  enabled: false,
  adapterId: 'google-ai-mode',
  bundledRevision: 1,
  appliedRevision: null,
  slots: SLOTS,
  envelope: { patch, signature, keyId },
  verify,
  now: NOW,
})
console.log('5. channel off →', gated.action, gated.action === 'reject' ? gated.reason : '')

// ---------------------------------------------------------------------------
// 4. The bounded drill schedule — never longer than 6 h between checks.
const overdue = planDriftPatchPoll({
  now: NOW,
  lastCheckAt: NOW - DRIFT_PATCH_MAX_POLL_MS - 1,
  intervalMs: 3600_000,
})
const fresh = planDriftPatchPoll({ now: NOW, lastCheckAt: NOW - 60_000, intervalMs: 3600_000 })
console.log(
  '5. drill schedule: overdue channel checks ' +
    (overdue.check ? 'immediately' : 'later') +
    '; fresh channel waits ' +
    Math.round(fresh.delayMs / 60000) +
    ' min (bound ' +
    DRIFT_PATCH_MAX_POLL_MS / 3600000 +
    ' h)'
)

console.log(
  '\nM188 drift channel walked through — the extension side rides the same decision table over the driftPatch.* wire.'
)
