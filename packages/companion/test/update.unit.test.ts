/**
 * M69 — the companion updater executor (companion half of the auto-update
 * milestone; the decision tables live in core/update-plan.ts).
 *
 * milestones/M69.md scope, quoted verbatim:
 *   - "Atomic binary swap and restart handoff."
 *   - "Update opt-out and pinning for enterprises."
 *
 * The acceptance criterion pinned here (quoted where the test enforces
 * it):
 *   - "Failed update rolls back automatically." — a failing health check
 *     after the swap restores the previous binary from the backup, reruns
 *     the restart handoff and quarantines the failed version, so the next
 *     channel check skips it.
 *   - "Update downloads verified against signature." — a tampered
 *     manifest or a digest-mismatched payload never touches the running
 *     binary.
 *
 * Every fixture lives in a mkdtemp dir (the shared helpers discipline);
 * the happy path signs the manifest with a REAL ed25519 keypair through
 * the same node:crypto port the daemon wires.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createPrivateKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalUpdateManifestBytes,
  type CompanionUpdateManifestV1,
  type UpdateVerifyPort,
} from '@vexel/core'
import { createCompanionUpdater, ed25519UpdateVerifyPort } from '../src/update.ts'
import type { CompanionUpdater } from '../src/update.ts'
import { createServiceHost } from '../src/services/index.ts'
import { tempDir } from './helpers.ts'

const OLD_BINARY = '#!/bin/sh\necho vexel-companion 1.2.0\n'
const NEW_BINARY = '#!/bin/sh\necho vexel-companion 1.3.0\n'

interface Fixture {
  dir: string
  binaryPath: string
  statePath: string
  privateKey: ReturnType<typeof createPrivateKey>
  verify: UpdateVerifyPort
  restarts: () => number
  restart: () => Promise<void>
  health: { answer: boolean }
  payload: Uint8Array
  envelopeText: () => string
}

function signManifest(
  privateKey: ReturnType<typeof createPrivateKey>,
  manifest: CompanionUpdateManifestV1
): string {
  // The signature covers the CANONICAL bytes (core/update-plan.ts), not
  // the channel's serialization order — re-serialization never breaks it.
  const bytes = canonicalUpdateManifestBytes(manifest)
  return cryptoSign(null, bytes, privateKey).toString('base64')
}

function makeFixture(opts?: { channel?: 'stable' | 'beta' }): Fixture {
  const dir = tempDir('vexel-companion-update-')
  const binaryPath = path.join(dir, 'vexel-companion.bin')
  fs.writeFileSync(binaryPath, OLD_BINARY, { mode: 0o755 })
  const statePath = path.join(dir, 'update-state.json')
  const pair = generateKeyPairSync('ed25519')
  const payload = new TextEncoder().encode(NEW_BINARY)
  const manifest: import('../../core/src/update-plan.ts').CompanionUpdateManifestV1 = {
    v: 1,
    channel: opts?.channel ?? 'stable',
    version: { major: 1, minor: 3, patch: 0 },
    releasedAt: '2027-04-01T09:00:00.000Z',
    sha256: createHash('sha256').update(payload).digest('hex'),
    sizeBytes: payload.byteLength,
  }
  const signature = signManifest(pair.privateKey, manifest)
  const envelopeText = (): string =>
    JSON.stringify({ manifest, signature, keyId: 'vexel-test-2027' })
  let restartCount = 0
  return {
    dir,
    binaryPath,
    statePath,
    privateKey: pair.privateKey,
    verify: ed25519UpdateVerifyPort({
      'vexel-test-2027': pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    }),
    restarts: () => restartCount,
    restart: async (): Promise<void> => {
      restartCount += 1
    },
    health: { answer: true },
    payload,
    envelopeText,
  }
}
function makeUpdater(fx: Fixture, overrides?: { healthCheck?: () => Promise<boolean> }) {
  return createCompanionUpdater({
    currentVersion: '1.2.0',
    policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
    trustedKeyIds: ['vexel-test-2027'],
    verify: fx.verify,
    fetchEnvelope: async () => fx.envelopeText(),
    fetchPayload: async () => fx.payload,
    binaryPath: fx.binaryPath,
    statePath: fx.statePath,
    healthCheck: overrides?.healthCheck ?? (async () => fx.health.answer),
    restart: fx.restart,
    now: () => Date.parse('2027-04-02T12:00:00.000Z'),
  })
}

afterEach(() => {
  // fixtures are mkdtemp dirs; leave them for the OS tmp cleaner
})

describe('companion updater — apply', () => {
  it('swaps the binary atomically and records the new state on a passing health check', async () => {
    const fx = makeFixture()
    const updater = makeUpdater(fx)
    const result = await updater.apply()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.version).toBe('1.3.0')
    expect(result.rolledBack).toBe(false)
    expect(fs.readFileSync(fx.binaryPath, 'utf8')).toBe(NEW_BINARY)
    // The restart handoff ran exactly once; the backup holds the old binary.
    expect(fx.restarts()).toBe(1)
    expect(fs.existsSync(fx.binaryPath + '.previous')).toBe(true)
    const state = JSON.parse(fs.readFileSync(fx.statePath, 'utf8')) as {
      appliedVersion: string | null
      previousVersion: string | null
      quarantined: string[]
    }
    expect(state.appliedVersion).toBe('1.3.0')
    expect(state.previousVersion).toBe('1.2.0')
    expect(state.quarantined).toEqual([])
  })

  it('rolls back AUTOMATICALLY when the health check fails (M69 acceptance)', async () => {
    const fx = makeFixture()
    const updater = makeUpdater(fx, { healthCheck: async () => false })
    const result = await updater.apply()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.rolledBack).toBe(true)
    expect(result.error).toContain('health check')
    // The running binary is the OLD one again; the failed version is
    // quarantined so the channel never offers it again.
    expect(fs.readFileSync(fx.binaryPath, 'utf8')).toBe(OLD_BINARY)
    const state = JSON.parse(fs.readFileSync(fx.statePath, 'utf8')) as {
      quarantined: string[]
      appliedVersion: string | null
    }
    expect(state.quarantined).toEqual(['1.3.0'])
    expect(state.appliedVersion).toBeNull()
  })

  it('never swaps when the manifest signature does not verify', async () => {
    const fx = makeFixture()
    const other = generateKeyPairSync('ed25519')
    const manifest = JSON.parse(fx.envelopeText()) as {
      manifest: import('../../core/src/update-plan.ts').CompanionUpdateManifestV1
    }
    const badEnvelope = JSON.stringify({
      manifest: manifest.manifest,
      signature: signManifest(other.privateKey, manifest.manifest),
      keyId: 'vexel-test-2027',
    })
    const updater = createCompanionUpdater({
      currentVersion: '1.2.0',
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => badEnvelope,
      fetchPayload: async () => fx.payload,
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const result = await updater.apply()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('signature')
    expect(fs.readFileSync(fx.binaryPath, 'utf8')).toBe(OLD_BINARY)
    expect(fx.restarts()).toBe(0)
  })

  it('never swaps when the payload digest disagrees with the signed manifest', async () => {
    const fx = makeFixture()
    const updater = createCompanionUpdater({
      currentVersion: '1.2.0',
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => fx.envelopeText(),
      fetchPayload: async () => new TextEncoder().encode('tampered payload bytes'),
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const result = await updater.apply()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('digest')
    expect(fs.readFileSync(fx.binaryPath, 'utf8')).toBe(OLD_BINARY)
    expect(fx.restarts()).toBe(0)
  })

  it('honors the enterprise opt-out without touching the channel', async () => {
    const fx = makeFixture()
    let fetched = 0
    const updater = createCompanionUpdater({
      currentVersion: '1.2.0',
      policy: { disabled: true, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => {
        fetched += 1
        return fx.envelopeText()
      },
      fetchPayload: async () => fx.payload,
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const result = await updater.apply()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('disabled')
    expect(fetched).toBe(0)
    expect(fs.readFileSync(fx.binaryPath, 'utf8')).toBe(OLD_BINARY)
  })

  it('skips an already-current channel answer instead of re-swapping', async () => {
    const fx = makeFixture()
    // The fixture offers 1.3.0 while the binary already IS 1.3.0.
    fs.writeFileSync(fx.binaryPath, NEW_BINARY, { mode: 0o755 })
    const updater = createCompanionUpdater({
      currentVersion: '1.3.0',
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => fx.envelopeText(),
      fetchPayload: async () => fx.payload,
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const result = await updater.apply()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('1.3.0')
    expect(fx.restarts()).toBe(0)
  })
})

describe('companion updater — check', () => {
  it('decides without downloading (no payload fetch on check)', async () => {
    const fx = makeFixture()
    let payloadFetches = 0
    const updater = createCompanionUpdater({
      currentVersion: '1.2.0',
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => fx.envelopeText(),
      fetchPayload: async () => {
        payloadFetches += 1
        return fx.payload
      },
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const decision = await updater.check()
    expect(decision.action).toBe('install')
    if (decision.action === 'install') expect(decision.stage).toBe('download')
    expect(payloadFetches).toBe(0)
    const status = await updater.status()
    expect(status.lastError).toBeNull()
    expect(status.lastCheckAt).not.toBeNull()
  })

  it('records a skip reason on the status', async () => {
    const fx = makeFixture()
    const updater = createCompanionUpdater({
      currentVersion: '1.4.0',
      policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
      trustedKeyIds: ['vexel-test-2027'],
      verify: fx.verify,
      fetchEnvelope: async () => fx.envelopeText(),
      fetchPayload: async () => fx.payload,
      binaryPath: fx.binaryPath,
      statePath: fx.statePath,
      healthCheck: async () => true,
      restart: async () => undefined,
    })
    const decision = await updater.check()
    expect(decision).toMatchObject({ action: 'skip', reason: 'not-newer' })
    const status = await updater.status()
    expect(status.lastError).toContain('not-newer')
  })
})

describe('companion updater — state', () => {
  it('reports the status surface the update.status wire method renders', async () => {
    const fx = makeFixture()
    const updater = makeUpdater(fx)
    const before = await updater.status()
    expect(before.currentVersion).toBe('1.2.0')
    expect(before.appliedVersion).toBeNull()
    expect(before.quarantined).toEqual([])
    await updater.apply()
    const after = await updater.status()
    expect(after.appliedVersion).toBe('1.3.0')
    expect(after.previousVersion).toBe('1.2.0')
    expect(after.lastCheckAt).not.toBeNull()
    expect(after.lastError).toBeNull()
  })

  it('persists the quarantine across restarts of the updater object', async () => {
    const fx = makeFixture()
    const failing = makeUpdater(fx, { healthCheck: async () => false })
    await failing.apply()
    // A NEW updater over the same state file sees the quarantine.
    const fresh = makeUpdater(fx)
    const decision = await fresh.check()
    expect(decision).toMatchObject({ action: 'skip', reason: 'quarantined-version' })
  })

  it('verifies real ed25519 signatures through the node:crypto port', async () => {
    const fx = makeFixture()
    const manifest = (
      JSON.parse(fx.envelopeText()) as {
        manifest: Parameters<typeof canonicalUpdateManifestBytes>[0]
      }
    ).manifest
    const bytes = canonicalUpdateManifestBytes(manifest)
    const signature = signManifest(fx.privateKey, manifest)
    expect(await fx.verify(bytes, signature, 'vexel-test-2027')).toBe(true)
    expect(await fx.verify(bytes, signature, 'other-key')).toBe(false)
    expect(
      await fx.verify(new TextEncoder().encode('tampered'), signature, 'vexel-test-2027')
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// M69 wire surface — update.{status,check,apply} over the service host
// ---------------------------------------------------------------------------

/** A stub updater: the executor is covered above; here only the wire matters. */
function stubUpdater(overrides?: Partial<CompanionUpdater>): CompanionUpdater {
  return {
    check: async () => ({
      action: 'install',
      stage: 'download',
      version: { major: 1, minor: 3, patch: 0 },
      channel: 'stable',
      detail: 'newer release',
    }),
    apply: async () => ({ ok: true, version: '1.3.0', rolledBack: false, detail: 'kept' }),
    status: async () => ({
      currentVersion: '1.2.0',
      channel: 'stable',
      lastCheckAt: null,
      appliedVersion: null,
      previousVersion: null,
      quarantined: [],
      lastError: null,
    }),
    ...overrides,
  }
}

function wireHost(updater?: CompanionUpdater) {
  const host = createServiceHost({
    workspaces: [{ id: 'ws-wire', name: 'wire', path: tempDir('vexel-companion-wire-') }],
    ...(updater !== undefined ? { updater } : {}),
  })
  return (method: string, params?: unknown, caps: string[] = ['exec']): Promise<unknown> =>
    host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

describe('update.* wire methods (M69)', () => {
  it('answers "updater not mounted" honestly when the daemon mounts none', async () => {
    const call = wireHost()
    await expect(call('update.status')).rejects.toMatchObject({ code: 'E_INVALID' })
    await expect(call('update.check')).rejects.toMatchObject({ code: 'E_INVALID' })
  })

  it('renders the status and the check decision over the wire', async () => {
    const call = wireHost(stubUpdater())
    const status = (await call('update.status')) as { ok: boolean; currentVersion: string }
    expect(status).toMatchObject({ ok: true, currentVersion: '1.2.0' })
    const check = (await call('update.check')) as { ok: boolean; action: string }
    expect(check).toMatchObject({ ok: true, action: 'install', stage: 'download' })
  })

  it('gates check/apply on the exec capability and leaves status public', async () => {
    const call = wireHost(stubUpdater())
    await expect(call('update.check', {}, [])).rejects.toMatchObject({ code: 'CAPABILITY' })
    await expect(call('update.apply', { confirm: true }, [])).rejects.toMatchObject({
      code: 'CAPABILITY',
    })
    const status = (await call('update.status', {}, [])) as { ok: boolean }
    expect(status.ok).toBe(true)
  })

  it('refuses an unconfirmed apply (the human-in-the-loop rule)', async () => {
    const call = wireHost(stubUpdater())
    await expect(call('update.apply', {})).rejects.toMatchObject({
      code: 'E_INVALID',
      message: expect.stringContaining('confirm'),
    })
  })

  it('answers the apply with version + rolledBack flags', async () => {
    const call = wireHost(
      stubUpdater({
        apply: async () => ({
          ok: false,
          version: '1.3.0',
          rolledBack: true,
          detail: 'rolled back',
          error: '1.3.0 failed the health check — restore 1.2.0 and quarantine 1.3.0',
        }),
      })
    )
    const result = (await call('update.apply', { confirm: true })) as {
      ok: boolean
      rolledBack: boolean
      error: string
    }
    expect(result).toMatchObject({ ok: false, rolledBack: true })
    expect(result.error).toContain('quarantine')
  })
})
