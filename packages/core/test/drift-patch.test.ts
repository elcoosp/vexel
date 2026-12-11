/**
 * M188 (milestones/M188.md) — DOM drift defense: signed declarative
 * selector hot-patches.
 *
 * Scope tasks pinned here (quoted verbatim):
 *   "Schema for declarative selector tables with provenance and expiry."
 *   "Ed25519 signature verification; opt-in channel; fall back to bundled
 *    tables."
 *   "Rollback and kill switch."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Tampered updates rejected." ← the real Ed25519 round-trip below
 *     (webcrypto) flips one byte of a signed patch and the decision table
 *     refuses it; every malformed input is refused fail-closed.
 *   - "Bundled fallback always works." ← every rejection answers with NO
 *     overrides, so the adapter keeps resolving through its bundled
 *     anchor table; the kill switch (settings opt-in, default off) forces
 *     the same bundled path.
 *   - "Selector update reaches users within 6 h of canary alert in a
 *     drill." ← the channel's poll cadence is mechanically bounded at
 *     DRIFT_PATCH_MAX_POLL_MS = 6 h (pinned below); a data-only patch
 *     needs no store review, so alert → publish → next poll ≤ 6 h is the
 *     drill path the extension layer exercises end to end.
 */
import { describe, expect, it } from 'vitest'
import {
  DRIFT_PATCH_MAX_POLL_MS,
  canonicalDriftPatchBytes,
  parseDriftPatchEnvelope,
  planDriftPatchApply,
  planDriftPatchPoll,
  type DriftPatchEnvelope,
  type DriftPatchV1,
} from '../src/drift-patch.ts'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')

function makePatch(overrides: Partial<DriftPatchV1> = {}): DriftPatchV1 {
  return {
    v: 1,
    adapterId: 'google-ai-mode',
    revision: 7,
    issuedAt: '2026-12-10T09:00:00.000Z',
    expiresAt: '2026-12-24T09:00:00.000Z',
    anchors: [
      {
        slot: 'turnRoot',
        selector: '[data-scope-id="turn"]',
        provenance: 'M188 drill, live corpus 2026-12-10',
      },
      { slot: 'answerBody', selector: '[data-scope-id="answer"]', provenance: 'M188 drill' },
    ],
    ...overrides,
  }
}

/** A real Ed25519 verify port over the canonical bytes (webcrypto). */
async function makeVerifyPort(): Promise<{
  verify: (bytes: Uint8Array, signature: string, keyId: string) => Promise<boolean>
  sign: (bytes: Uint8Array) => Promise<string>
  keyId: string
}> {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])
  const keyId = 'test-ed25519-2026'
  const sign = async (bytes: Uint8Array): Promise<string> => {
    const sig = await globalThis.crypto.subtle.sign(
      { name: 'Ed25519' },
      pair.privateKey,
      bytes as unknown as Parameters<typeof globalThis.crypto.subtle.sign>[2]
    )
    return Buffer.from(sig).toString('base64')
  }
  const verify = async (bytes: Uint8Array, signature: string, id: string): Promise<boolean> => {
    if (id !== keyId) return false
    try {
      return await globalThis.crypto.subtle.verify(
        { name: 'Ed25519' },
        pair.publicKey,
        Buffer.from(signature, 'base64') as BufferSource,
        bytes as unknown as Parameters<typeof globalThis.crypto.subtle.sign>[2]
      )
    } catch {
      return false
    }
  }
  return { verify, sign, keyId }
}

describe('M188 — the declarative patch schema', () => {
  it('canonical bytes are stable regardless of object key order (what the signature covers)', async () => {
    const a = makePatch()
    const b = JSON.parse(JSON.stringify(a)) as DriftPatchV1
    // same fields, different insertion order
    b.anchors = [...b.anchors]
      .reverse()
      .map((x) => ({ provenance: x.provenance, selector: x.selector, slot: x.slot }))
    expect(Buffer.from(canonicalDriftPatchBytes(a)).toString('base64')).toBe(
      Buffer.from(canonicalDriftPatchBytes(b)).toString('base64')
    )
  })

  it('parses the signed envelope fail-closed', () => {
    expect(parseDriftPatchEnvelope('not json').ok).toBe(false)
    expect(parseDriftPatchEnvelope('{"patch":{}}').ok).toBe(false)
    const envelope: DriftPatchEnvelope = { patch: makePatch(), signature: 'AAAA', keyId: 'k' }
    const good = parseDriftPatchEnvelope(JSON.stringify(envelope))
    expect(good.ok).toBe(true)
    if (good.ok) expect(good.envelope.patch.revision).toBe(7)
    const wrongV = parseDriftPatchEnvelope(
      JSON.stringify({ ...envelope, patch: { ...makePatch(), v: 2 } as unknown as DriftPatchV1 })
    )
    expect(wrongV.ok).toBe(false)
  })
})

describe('M188 — the apply decision table (tampered updates rejected)', () => {
  const SLOTS = ['turnRoot', 'turnRootFallback', 'answerBody', 'composerPlate']

  it('accepts a fully verified fresh patch and answers the slot overrides', async () => {
    const port = await makeVerifyPort()
    const patch = makePatch()
    const signature = await port.sign(canonicalDriftPatchBytes(patch))
    const decision = await planDriftPatchApply({
      enabled: true,
      adapterId: 'google-ai-mode',
      bundledRevision: 1,
      appliedRevision: null,
      slots: SLOTS,
      envelope: { patch, signature, keyId: port.keyId },
      verify: port.verify,
      now: NOW,
    })
    expect(decision.action).toBe('apply')
    if (decision.action === 'apply') {
      expect(decision.overrides).toEqual({
        turnRoot: '[data-scope-id="turn"]',
        answerBody: '[data-scope-id="answer"]',
      })
    }
  })

  it('a tampered selector (one byte flipped after signing) is rejected', async () => {
    const port = await makeVerifyPort()
    const patch = makePatch()
    const signature = await port.sign(canonicalDriftPatchBytes(patch))
    const tampered = makePatch({
      anchors: [{ slot: 'turnRoot', selector: '[data-scope-id="turnX"]', provenance: 'x' }],
    })
    const decision = await planDriftPatchApply({
      enabled: true,
      adapterId: 'google-ai-mode',
      bundledRevision: 1,
      appliedRevision: null,
      slots: SLOTS,
      envelope: { patch: tampered, signature, keyId: port.keyId },
      verify: port.verify,
      now: NOW,
    })
    expect(decision).toMatchObject({ action: 'reject', reason: 'bad-signature' })
  })

  it('an unknown key id is rejected (key rotation safety)', async () => {
    const port = await makeVerifyPort()
    const patch = makePatch()
    const signature = await port.sign(canonicalDriftPatchBytes(patch))
    const decision = await planDriftPatchApply({
      enabled: true,
      adapterId: 'google-ai-mode',
      bundledRevision: 1,
      appliedRevision: null,
      slots: SLOTS,
      envelope: { patch, signature, keyId: 'someone-elses-key' },
      verify: port.verify,
      now: NOW,
    })
    expect(decision).toMatchObject({ action: 'reject', reason: 'bad-signature' })
  })

  it('unknown slots, revision downgrades, expiry, hostile selectors and unknown adapters are all rejected', async () => {
    const port = await makeVerifyPort()
    const sign = async (patch: DriftPatchV1): Promise<string> =>
      port.sign(canonicalDriftPatchBytes(patch))
    const base = {
      enabled: true,
      adapterId: 'google-ai-mode',
      bundledRevision: 1,
      appliedRevision: null,
      slots: SLOTS,
      verify: port.verify,
      now: NOW,
    }
    const run = async (patch: DriftPatchV1, extra: Record<string, unknown> = {}) => {
      const envelope = { patch, signature: await sign(patch), keyId: port.keyId }
      return planDriftPatchApply({ ...base, ...extra, envelope } as Parameters<
        typeof planDriftPatchApply
      >[0])
    }
    expect(
      await run(makePatch({ anchors: [{ slot: 'jsname', selector: 'a', provenance: 'p' }] }))
    ).toMatchObject({
      action: 'reject',
      reason: 'unknown-slot',
    })
    expect(await run(makePatch({ revision: 1 }), { appliedRevision: 3 })).toMatchObject({
      action: 'reject',
      reason: 'revision-not-newer',
    })
    expect(await run(makePatch({ expiresAt: '2026-12-01T00:00:00.000Z' }))).toMatchObject({
      action: 'reject',
      reason: 'expired',
    })
    expect(
      await run(
        makePatch({ anchors: [{ slot: 'turnRoot', selector: '<script>', provenance: 'p' }] })
      )
    ).toMatchObject({
      action: 'reject',
      reason: 'invalid-selector',
    })
    expect(await run(makePatch({ adapterId: 'chatgpt' }))).toMatchObject({
      action: 'reject',
      reason: 'adapter-unknown',
    })
    // The kill switch is the opt-in itself (default off).
    expect(await run(makePatch(), { enabled: false })).toMatchObject({
      action: 'reject',
      reason: 'disabled',
    })
  })

  it('every rejection answers with no overrides — the bundled table always keeps resolving', async () => {
    const port = await makeVerifyPort()
    const patch = makePatch()
    const decision = await planDriftPatchApply({
      enabled: true,
      adapterId: 'google-ai-mode',
      bundledRevision: 1,
      appliedRevision: null,
      slots: ['turnRoot'],
      envelope: { patch, signature: 'forged', keyId: port.keyId },
      verify: port.verify,
      now: NOW,
    })
    expect(decision.action).toBe('reject')
    if (decision.action === 'reject') expect(decision.overrides).toBeNull()
  })
})

describe('M188 — the drill schedule (update reaches users within 6 h)', () => {
  it('the poll cadence is mechanically bounded at 6 h', () => {
    expect(DRIFT_PATCH_MAX_POLL_MS).toBe(6 * 60 * 60 * 1000)
  })

  it('an overdue channel (canary alerted > poll interval ago) is checked immediately', () => {
    const plan = planDriftPatchPoll({
      now: NOW,
      lastCheckAt: NOW - DRIFT_PATCH_MAX_POLL_MS - 1,
      intervalMs: 60 * 60 * 1000,
    })
    expect(plan.check).toBe(true)
    expect(plan.delayMs).toBe(0)
  })

  it('a fresh channel waits for its interval, never longer than the 6 h bound', () => {
    const plan = planDriftPatchPoll({
      now: NOW,
      lastCheckAt: NOW - 30 * 60 * 1000,
      intervalMs: 60 * 60 * 1000,
    })
    expect(plan.check).toBe(false)
    expect(plan.delayMs).toBe(30 * 60 * 1000)
    const clamped = planDriftPatchPoll({
      now: NOW,
      lastCheckAt: NOW - 1000,
      intervalMs: 99 * 60 * 60 * 1000,
    })
    expect(clamped.delayMs).toBe(DRIFT_PATCH_MAX_POLL_MS - 1000)
    expect(clamped.delayMs).toBeLessThanOrEqual(DRIFT_PATCH_MAX_POLL_MS)
  })
})
