/**
 * M188 (milestones/M188.md) — the signed selector hot-patch channel
 * (extension side), driven headless over memory ports.
 *
 * Scope lines pinned here (quoted verbatim): "Ed25519 signature
 * verification; opt-in channel; fall back to bundled tables." and
 * "Rollback and kill switch."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Tampered updates rejected." ← the drill below signs a patch with
 *     webcrypto, then feeds the manager a one-byte-tampered variant: the
 *     verdict is `bad-signature`, the overrides are NOT installed and the
 *     adapter keeps resolving through the bundled table.
 *   - "Bundled fallback always works." ← disabled gate, empty feed,
 *     fetch failure, bad signature, rollback — the overrides stay absent
 *     (`resolveAiModeAnchors()` IS the bundled table).
 *   - "Selector update reaches users within 6 h of canary alert in a
 *     drill." ← the opt-in → fetch → verify → apply → seam-install path
 *     below IS that drill at the unit layer (the poll bound is pinned in
 *     the core suite); the dashboard reports the active revision and the
 *     bounded next-check delay.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { canonicalDriftPatchBytes, type DriftPatchV1 } from '@vexel/core'
import { memoryAreaPort, memoryLockRunner } from '../../src/storage/store.ts'
import {
  createDriftChannelStore,
  createDriftUpdatesManager,
  DRIFT_PATCH_POLL_INTERVAL_MS,
  type DriftUpdatesPorts,
} from '../../src/adapters/drift-updates.ts'
import {
  resolveAiModeAnchors,
  setCurrentAiModeAnchorOverrides,
  BUNDLED_ANCHOR_REVISION,
  AI_MODE_ANCHORS,
} from '../../src/adapters/google-ai-mode/selectors.ts'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')

function makePatch(overrides: Partial<DriftPatchV1> = {}): DriftPatchV1 {
  return {
    v: 1,
    adapterId: 'google-ai-mode',
    revision: BUNDLED_ANCHOR_REVISION + 1,
    issuedAt: '2026-12-10T09:00:00.000Z',
    expiresAt: '2026-12-24T09:00:00.000Z',
    anchors: [
      { slot: 'turnRoot', selector: '[data-scope-id="turn-patched"]', provenance: 'M188 drill' },
    ],
    ...overrides,
  }
}

async function makePorts(
  opts: {
    enabled?: boolean
    feedUrl?: string
    patch?: DriftPatchV1
    keyId?: string
    tamper?: boolean
  } = {}
): Promise<DriftUpdatesPorts & { fetches: string[] }> {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])
  const keyId = opts.keyId ?? 'drill-key'
  const patch = opts.patch ?? makePatch()
  const signature = Buffer.from(
    await globalThis.crypto.subtle.sign(
      { name: 'Ed25519' },
      pair.privateKey,
      canonicalDriftPatchBytes(patch) as BufferSource
    )
  ).toString('base64')
  if (opts.tamper) {
    // One byte flipped in the patch AFTER signing — the tamper class the
    // acceptance names: the envelope carries a selector the signature
    // never covered.
    patch.anchors = [
      {
        ...patch.anchors[0]!,
        selector: patch.anchors[0]!.selector.replace('turn-patched', 'turn-tampered'),
      },
    ]
  }
  const envelope = { patch, signature, keyId }
  const fetches: string[] = []
  return {
    fetches,
    getGate: async () => ({
      enabled: opts.enabled ?? true,
      feedUrl: opts.feedUrl ?? 'https://feed.example/patch.json',
    }),
    fetchText: async (url: string) => {
      fetches.push(url)
      return JSON.stringify(envelope)
    },
    verify: async (verifyBytes: Uint8Array, sig: string, id: string): Promise<boolean> => {
      if (id !== keyId) return false
      try {
        return await globalThis.crypto.subtle.verify(
          { name: 'Ed25519' },
          pair.publicKey,
          Buffer.from(sig, 'base64') as BufferSource,
          verifyBytes as BufferSource
        )
      } catch {
        return false
      }
    },
    store: createDriftChannelStore(memoryAreaPort(), memoryLockRunner(), () => NOW),
    now: () => NOW,
    onApply: (overrides) => void setCurrentAiModeAnchorOverrides(overrides),
    onRollback: () => void setCurrentAiModeAnchorOverrides(null),
  }
}

afterEach(() => setCurrentAiModeAnchorOverrides(null))

describe('M188 — the channel is opt-in (the kill switch)', () => {
  it('a disabled gate records the verdict and fetches nothing', async () => {
    const ports = await makePorts({ enabled: false })
    const manager = createDriftUpdatesManager(ports)
    const verdict = await manager.sync()
    expect(verdict.reason).toBe('disabled')
    expect(ports.fetches).toEqual([])
    const dashboard = await manager.dashboard()
    expect(dashboard.enabled).toBe(false)
    expect(dashboard.lastVerdict?.reason).toBe('disabled')
  })

  it('an opted-in gate without a feed URL fetches nothing', async () => {
    const ports = await makePorts({ feedUrl: '' })
    const verdict = await createDriftUpdatesManager(ports).sync()
    expect(verdict.reason).toBe('no-feed')
    expect(ports.fetches).toEqual([])
  })
})

describe('M188 — the drill: fetch → verify → apply → the adapter resolves the patch', () => {
  it('a signed fresh patch installs its overrides and the dashboard reports the revision', async () => {
    const ports = await makePorts()
    const manager = createDriftUpdatesManager(ports)
    const verdict = await manager.sync()
    expect(verdict.ok).toBe(true)
    expect(verdict.reason).toBe('fetched')
    expect(ports.fetches).toEqual(['https://feed.example/patch.json'])
    // The seam is live: the effective anchor table carries the patched slot.
    expect(resolveAiModeAnchors().turnRoot).toBe('[data-scope-id="turn-patched"]')
    // Untouched slots keep the bundled selectors (patch applies ON TOP).
    expect(resolveAiModeAnchors().composerPlate).toBe(AI_MODE_ANCHORS.composerPlate)
    const dashboard = await manager.dashboard()
    expect(dashboard.activeRevision).toBe(BUNDLED_ANCHOR_REVISION + 1)
    expect(dashboard.nextCheckInMs).toBe(DRIFT_PATCH_POLL_INTERVAL_MS)
    expect(dashboard.lastVerdict?.ok).toBe(true)
  })

  it('a tampered patch is rejected and the bundled table keeps resolving', async () => {
    const ports = await makePorts({ tamper: true })
    const manager = createDriftUpdatesManager(ports)
    const verdict = await manager.sync()
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('bad-signature')
    expect(resolveAiModeAnchors()).toBe(AI_MODE_ANCHORS)
    const dashboard = await manager.dashboard()
    expect(dashboard.activeRevision).toBe(null)
    expect(dashboard.lastVerdict?.reason).toBe('bad-signature')
  })

  it('a revision downgrade (replay) is rejected', async () => {
    const ports = await makePorts({ patch: makePatch({ revision: BUNDLED_ANCHOR_REVISION }) })
    const verdict = await createDriftUpdatesManager(ports).sync()
    expect(verdict.reason).toBe('revision-not-newer')
    expect(resolveAiModeAnchors()).toBe(AI_MODE_ANCHORS)
  })

  it('an unreachable feed degrades into a typed verdict, bundled selectors active', async () => {
    const ports = await makePorts()
    ports.fetchText = async () => {
      throw new Error('network down')
    }
    const verdict = await createDriftUpdatesManager(ports).sync()
    expect(verdict.reason).toBe('fetch-failed')
    expect(resolveAiModeAnchors()).toBe(AI_MODE_ANCHORS)
  })
})

describe('M188 — rollback restores the bundled table', () => {
  it('rollback clears the applied record and the seam overrides', async () => {
    const ports = await makePorts()
    const manager = createDriftUpdatesManager(ports)
    await manager.sync()
    expect(resolveAiModeAnchors().turnRoot).toBe('[data-scope-id="turn-patched"]')
    const verdict = await manager.rollback()
    expect(verdict.ok).toBe(true)
    expect(resolveAiModeAnchors()).toBe(AI_MODE_ANCHORS)
    const dashboard = await manager.dashboard()
    expect(dashboard.activeRevision).toBe(null)
  })
})
