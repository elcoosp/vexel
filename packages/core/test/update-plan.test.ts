/**
 * M69 — Auto-update and protocol compatibility negotiation (core half:
 * the signed update manifest, the channel/pin/opt-out policy, the
 * two-stage install decision, the automatic rollback table and the
 * version-mismatch messages the extension renders).
 *
 * milestones/M69.md scope, quoted verbatim:
 *   - "Signed update manifest (ed25519), staged rollout channels
 *     (stable/beta), rollback on failed health check."
 *   - "Atomic binary swap and restart handoff."
 *   - "Handshake returns {protocol, capabilities, minExtension};
 *     extension shows actionable messages."
 *   - "Delta/grace policy: supports N-1 minor versions."
 *   - "Update opt-out and pinning for enterprises."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Failed update rolls back automatically." — the rollback table
 *     restores the previous binary and quarantines the failed version so
 *     the channel never offers it again.
 *   - "Mismatched versions show a specific fix, never a generic error."
 *     — every message names the concrete versions (or capability), the
 *     side to update and the exact command when one applies.
 *   - "Update downloads verified against signature." — an untrusted key,
 *     a tampered manifest, a digest mismatch or a size mismatch all
 *     refuse the install; nothing swaps without signature + digest.
 */
import { describe, expect, it } from 'vitest'
import {
  UPDATE_MAX_POLL_MS,
  UPDATE_MIN_POLL_MS,
  canonicalUpdateManifestBytes,
  describeVersionMismatch,
  formatUpdateSemVer,
  parseUpdateEnvelope,
  parseUpdateSemVer,
  planCompanionUpdate,
  planUpdatePoll,
  planUpdateRollback,
  resolveUpdatePolicy,
  type CompanionUpdateEnvelope,
} from '../src/update-plan.ts'

const NOW = Date.parse('2027-04-02T12:00:00.000Z')

const OK_MANIFEST: CompanionUpdateEnvelope['manifest'] = {
  v: 1,
  channel: 'stable',
  version: { major: 1, minor: 3, patch: 0 },
  releasedAt: '2027-04-01T09:00:00.000Z',
  sha256: 'a'.repeat(64),
  sizeBytes: 12_345,
}

/** A self-consistent envelope text the signature port accepts. */
function envelopeText(manifest = OK_MANIFEST): string {
  return JSON.stringify({ manifest, signature: 'sig', keyId: 'vexel-2027' })
}

const alwaysVerify = async (): Promise<boolean> => true
const neverVerify = async (): Promise<boolean> => false

const baseInput = {
  policy: resolveUpdatePolicy(null),
  currentVersion: { major: 1, minor: 2, patch: 0 },
  envelopeText: envelopeText(),
  verify: alwaysVerify,
  downloadSha256: null,
  downloadSizeBytes: null,
  quarantined: [],
  trustedKeyIds: ['vexel-2027'],
  now: NOW,
}

describe('parseUpdateSemVer', () => {
  it('parses strict three-part versions and refuses everything else', () => {
    expect(parseUpdateSemVer('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
    expect(parseUpdateSemVer('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
    expect(parseUpdateSemVer('1.2')).toBeNull()
    expect(parseUpdateSemVer('1.2.3-beta')).toBeNull()
    expect(parseUpdateSemVer('01.2.3')).toBeNull()
    expect(parseUpdateSemVer(42)).toBeNull()
  })

  it('formats back to the exact wire string', () => {
    expect(formatUpdateSemVer({ major: 1, minor: 10, patch: 2 })).toBe('1.10.2')
  })
})

describe('parseUpdateEnvelope — fail closed', () => {
  it('accepts a well-formed v1 envelope', () => {
    const parsed = parseUpdateEnvelope(envelopeText())
    expect(parsed.ok).toBe(true)
    if (parsed.ok)
      expect(parsed.envelope.manifest.version).toEqual({ major: 1, minor: 3, patch: 0 })
  })

  it('refuses invalid JSON, non-objects and wrong versions', () => {
    expect(parseUpdateEnvelope('not json').ok).toBe(false)
    expect(parseUpdateEnvelope('[1]').ok).toBe(false)
    expect(parseUpdateEnvelope('{"manifest":{"v":2}}').ok).toBe(false)
  })

  it('refuses a manifest with a malformed sha256, size or channel', () => {
    expect(parseUpdateEnvelope(envelopeText({ ...OK_MANIFEST, sha256: 'zz' })).ok).toBe(false)
    expect(parseUpdateEnvelope(envelopeText({ ...OK_MANIFEST, sizeBytes: -1 })).ok).toBe(false)
    expect(
      parseUpdateEnvelope(
        envelopeText({ ...OK_MANIFEST, channel: 'nightly' as unknown as 'stable' })
      ).ok
    ).toBe(false)
    expect(parseUpdateEnvelope(envelopeText({ ...OK_MANIFEST, releasedAt: 'yesterday' })).ok).toBe(
      false
    )
  })

  it('refuses envelopes without a signature or a key id', () => {
    expect(parseUpdateEnvelope(JSON.stringify({ manifest: OK_MANIFEST })).ok).toBe(false)
    expect(parseUpdateEnvelope(JSON.stringify({ manifest: OK_MANIFEST, signature: 's' })).ok).toBe(
      false
    )
  })
})

describe('canonicalUpdateManifestBytes', () => {
  it('is deterministic across key reordering and covers the manifest only', () => {
    const a = canonicalUpdateManifestBytes(OK_MANIFEST)
    const b = canonicalUpdateManifestBytes({
      v: 1,
      sizeBytes: 12_345,
      sha256: 'a'.repeat(64),
      releasedAt: '2027-04-01T09:00:00.000Z',
      version: { major: 1, minor: 3, patch: 0 },
      channel: 'stable',
    })
    expect([...a]).toEqual([...b])
    expect(new TextDecoder().decode(a)).not.toContain('signature')
  })
})

describe('resolveUpdatePolicy — opt-out and pinning', () => {
  it('defaults to enabled, stable, unpinned', () => {
    expect(resolveUpdatePolicy(null)).toEqual({
      disabled: false,
      pinnedVersion: null,
      channel: 'stable',
    })
  })

  it('honors the enterprise opt-out and an exact version pin', () => {
    expect(resolveUpdatePolicy({ disabled: true })).toMatchObject({ disabled: true })
    expect(resolveUpdatePolicy({ pinnedVersion: '1.2.0' })).toMatchObject({
      pinnedVersion: '1.2.0',
    })
  })

  it('fails closed on malformed fields (never enables from garbage)', () => {
    expect(resolveUpdatePolicy({ disabled: 'no' })).toMatchObject({ disabled: false })
    expect(resolveUpdatePolicy({ pinnedVersion: 'latest' })).toMatchObject({ pinnedVersion: null })
    expect(resolveUpdatePolicy({ channel: 'nightly' })).toMatchObject({ channel: 'stable' })
  })
})

describe('planCompanionUpdate — "Update downloads verified against signature."', () => {
  it('stage download first, then swap once the payload digest verifies', async () => {
    const first = await planCompanionUpdate(baseInput)
    expect(first).toMatchObject({ action: 'install', stage: 'download', channel: 'stable' })

    const second = await planCompanionUpdate({
      ...baseInput,
      downloadSha256: 'a'.repeat(64),
      downloadSizeBytes: 12_345,
    })
    expect(second).toMatchObject({ action: 'install', stage: 'swap' })
  })

  it('rejects a tampered manifest (the verify port says no)', async () => {
    const decision = await planCompanionUpdate({ ...baseInput, verify: neverVerify })
    expect(decision).toMatchObject({ action: 'reject', reason: 'bad-signature' })
  })

  it('rejects a manifest signed by an untrusted key id', async () => {
    const decision = await planCompanionUpdate({
      ...baseInput,
      envelopeText: envelopeText().replace('vexel-2027', 'attacker-key'),
    })
    expect(decision).toMatchObject({ action: 'reject', reason: 'untrusted-key-id' })
  })

  it('rejects a payload whose digest or size disagrees with the signed manifest', async () => {
    const digest = await planCompanionUpdate({
      ...baseInput,
      downloadSha256: 'b'.repeat(64),
      downloadSizeBytes: 12_345,
    })
    expect(digest).toMatchObject({ action: 'reject', reason: 'digest-mismatch' })

    const size = await planCompanionUpdate({
      ...baseInput,
      downloadSha256: 'a'.repeat(64),
      downloadSizeBytes: 1,
    })
    expect(size).toMatchObject({ action: 'reject', reason: 'size-mismatch' })
  })

  it('skips the offer when the channel, freshness or policy says so', async () => {
    expect(
      await planCompanionUpdate({
        ...baseInput,
        policy: { disabled: true, pinnedVersion: null, channel: 'stable' },
      })
    ).toMatchObject({ action: 'skip', reason: 'policy-disabled' })

    expect(
      await planCompanionUpdate({
        ...baseInput,
        envelopeText: envelopeText({ ...OK_MANIFEST, channel: 'beta' }),
        policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      })
    ).toMatchObject({ action: 'skip', reason: 'channel-mismatch' })

    expect(await planCompanionUpdate(baseInput)).toMatchObject({ action: 'install' })
    expect(
      await planCompanionUpdate({
        ...baseInput,
        currentVersion: { major: 1, minor: 3, patch: 0 },
      })
    ).toMatchObject({ action: 'skip', reason: 'already-current' })
    expect(
      await planCompanionUpdate({
        ...baseInput,
        currentVersion: { major: 1, minor: 4, patch: 0 },
      })
    ).toMatchObject({ action: 'skip', reason: 'not-newer' })
  })

  it('installs only the exact enterprise pin and refuses downgrades to it', async () => {
    const pinned = { disabled: false, pinnedVersion: '1.3.0', channel: 'stable' } as const
    expect(await planCompanionUpdate({ ...baseInput, policy: pinned })).toMatchObject({
      action: 'install',
    })
    const mismatch = { ...pinned, pinnedVersion: '1.9.0' } as const
    expect(await planCompanionUpdate({ ...baseInput, policy: mismatch })).toMatchObject({
      action: 'skip',
      reason: 'pinned-version',
    })
  })

  it('never offers a quarantined version again', async () => {
    const decision = await planCompanionUpdate({ ...baseInput, quarantined: ['1.3.0'] })
    expect(decision).toMatchObject({ action: 'skip', reason: 'quarantined-version' })
  })
})

describe('planUpdateRollback — "Failed update rolls back automatically."', () => {
  it('rolls back to the previous binary and quarantines the failed version', () => {
    const decision = planUpdateRollback({
      previousVersion: { major: 1, minor: 2, patch: 0 },
      appliedVersion: { major: 1, minor: 3, patch: 0 },
      healthCheckPassed: false,
    })
    expect(decision).toMatchObject({
      action: 'rollback',
      restoreVersion: { major: 1, minor: 2, patch: 0 },
      quarantine: '1.3.0',
    })
  })

  it('keeps the new binary when the health check passes', () => {
    const decision = planUpdateRollback({
      previousVersion: { major: 1, minor: 2, patch: 0 },
      appliedVersion: { major: 1, minor: 3, patch: 0 },
      healthCheckPassed: true,
    })
    expect(decision).toMatchObject({ action: 'keep' })
  })

  it('quarantines even when no previous binary exists (nothing to restore)', () => {
    const decision = planUpdateRollback({
      previousVersion: null,
      appliedVersion: { major: 1, minor: 3, patch: 0 },
      healthCheckPassed: false,
    })
    expect(decision).toMatchObject({ action: 'quarantine-only', quarantine: '1.3.0' })
  })
})

describe('describeVersionMismatch — "Mismatched versions show a specific fix, never a generic error."', () => {
  it('names the daemon side and the exact command when the daemon is older', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 1 },
      peer: { major: 1, minor: 0 },
    })
    expect(msg.code).toBe('daemon-older')
    expect(msg.summary).toContain('v1.0')
    expect(msg.summary).toContain('v1.1')
    expect(msg.fix).toMatch(/companion/i)
    expect(msg.command).toBe('vexel-companion update')
  })

  it('points at the extension store when the extension is the older side', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 0 },
      peer: { major: 1, minor: 1 },
    })
    expect(msg.code).toBe('extension-older')
    expect(msg.fix).toMatch(/extension/i)
    expect(msg.command).toBeNull()
  })

  it('refuses to guess on a major gap and names both majors', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 1 },
      peer: { major: 2, minor: 0 },
    })
    expect(msg.code).toBe('major-gap')
    expect(msg.summary).toContain('v2.0')
    expect(msg.fix).not.toBe('')
  })

  it('uses the advertised minExtension floor to demand an extension update', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 0 },
      peer: { major: 1, minor: 1 },
      minExtension: 1,
    })
    expect(msg.code).toBe('extension-below-min')
    expect(msg.fix).toContain('v1.1')
  })

  it('names the missing capability as the fix target', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 1 },
      peer: { major: 1, minor: 1 },
      missingCapability: 'search',
    })
    expect(msg.code).toBe('capability-missing')
    expect(msg.fix).toContain('search')
  })

  it('degrades silently within the N-1 grace: equal minors are not a mismatch', () => {
    const msg = describeVersionMismatch({
      local: { major: 1, minor: 1 },
      peer: { major: 1, minor: 1 },
    })
    expect(msg.code).toBe('none')
    expect(msg.fix).toBe('')
  })
})

describe('planUpdatePoll — bounded channel cadence', () => {
  it('checks immediately the first time and never sooner than the floor', () => {
    expect(planUpdatePoll({ now: NOW, lastCheckAt: null, failedChecks: 0 })).toMatchObject({
      checkNow: true,
    })
    const recent = planUpdatePoll({ now: NOW, lastCheckAt: NOW - 1000, failedChecks: 0 })
    expect(recent.checkNow).toBe(false)
    expect(recent.nextCheckInMs).toBeGreaterThan(0)
    expect(recent.nextCheckInMs).toBeLessThanOrEqual(UPDATE_MIN_POLL_MS)
  })

  it('backs off after failures but stays inside the hard ceiling', () => {
    const backed = planUpdatePoll({ now: NOW, lastCheckAt: NOW, failedChecks: 10 })
    expect(backed.nextCheckInMs).toBe(UPDATE_MAX_POLL_MS)
  })
})
