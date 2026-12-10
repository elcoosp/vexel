/**
 * M188 (milestones/M188.md) — the signed selector hot-patch channel.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Ed25519 signature verification; opt-in channel; fall back to bundled
 *    tables."
 *   "Drift dashboard from canaries."
 *   "Rollback and kill switch."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Tampered updates rejected."
 *   - "Bundled fallback always works."
 *   - "Selector update reaches users within 6 h of canary alert in a
 *     drill."
 *
 * The manager is the extension-side half of the defense: it rides ports
 * end to end (gate settings, feed fetch, Ed25519 verify, the versioned
 * `vexel:drift-patch:v1` store, the adapter override seam) so the whole
 * drill is testable headless. The POLICY lives in `@vexel/core`'s
 * `planDriftPatchApply` decision table — this shell only owns transports:
 *
 * - `sync()` — one channel check: gate (the opt-in IS the kill switch,
 *   default off) → feed fetch → the decision table → on `apply` persist
 *   the record, install the overrides on the adapter seam and record the
 *   verdict; every rejection keeps the bundled table resolving.
 * - `rollback()` — clear the applied record and the overrides (bundled
 *   fallback), keep the ledger for the dashboard.
 * - `dashboard()` — the drift dashboard state: opt-in state, active
 *   revision, last verdict, the bounded next-check delay (≤ 6 h, the
 *   drill's mechanical half).
 *
 * Fetching happens ONLY when the user opted in AND pointed the channel
 * at a feed URL — the egress discipline (M20) holds: no feed configured,
 * no request.
 */
import {
  planDriftPatchApply,
  planDriftPatchPoll,
  type DriftPatchRejection,
  type DriftPatchVerifyPort,
} from '@vexel/core'
import {
  defineStore,
  type KeyLockRunner,
  type StorageAreaPort,
  type VersionedStore,
} from '../storage/store.ts'
import { STORAGE_KEYS } from '../storage/namespaces.ts'
import { AI_MODE_ANCHORS, BUNDLED_ANCHOR_REVISION } from './google-ai-mode/selectors.ts'
import { DRIFT_PATCH_KEY_ID, DRIFT_PATCH_PUBLIC_KEY } from './drift-patch-config.ts'

/** The adapter the channel patches (v1 scope: the AI-Mode adapter). */
const PATCHED_ADAPTER_ID = 'google-ai-mode'
/** The default channel cadence; `planDriftPatchPoll` clamps the ceiling at 6 h. */
export const DRIFT_PATCH_POLL_INTERVAL_MS = 60 * 60 * 1000

export interface DriftPatchRecord {
  revision: number
  keyId: string
  appliedAt: number
  expiresAt: string
  overrides: Readonly<Record<string, string>>
  detail: string
}

export interface DriftPatchVerdict {
  at: number
  ok: boolean
  /** 'fetched' on success; else the M188 rejection or the transport reason. */
  reason: DriftPatchRejection | 'disabled' | 'no-feed' | 'fetch-failed' | 'invalid-json' | 'fetched'
  detail: string
}

/** The persisted channel state (the `vexel:drift-patch:v1` envelope). */
export interface DriftChannelState {
  applied: DriftPatchRecord | null
  lastCheckAt: number
  lastVerdict: DriftPatchVerdict | null
}

export interface DriftDashboardState {
  enabled: boolean
  feedUrl: string
  activeRevision: number | null
  appliedAt: number | null
  expiresAt: string | null
  /** The overrides to install on the adapter seam (null = bundled). */
  activeOverrides: Readonly<Record<string, string>> | null
  lastCheckAt: number
  lastVerdict: DriftPatchVerdict | null
  nextCheckInMs: number
}

export interface DriftUpdatesPorts {
  /** The opt-in gate (settings leaf driftPatch — the kill switch). */
  getGate(): Promise<{ enabled: boolean; feedUrl: string }>
  /** One feed fetch; a failure throws and degrades into `fetch-failed`. */
  fetchText(url: string): Promise<string>
  /** The Ed25519 verify port over the pinned public key. */
  verify: DriftPatchVerifyPort
  store: VersionedStore<DriftChannelState>
  now(): number
  /** Install/clear the overrides on the adapter seam. */
  onApply(overrides: Readonly<Record<string, string>>): void
  onRollback(): void
}

/** The versioned store definition (fail-closed shape, plain envelope). */
export const DRIFT_CHANNEL_STORE_DEF = {
  key: STORAGE_KEYS.driftPatch,
  version: 1,
  validate: (raw: unknown): raw is DriftChannelState => {
    if (typeof raw !== 'object' || raw === null) return false
    const shape = raw as Partial<DriftChannelState>
    if (typeof shape.lastCheckAt !== 'number') return false
    if (shape.applied !== null && (typeof shape.applied !== 'object' || shape.applied === null))
      return false
    if (
      shape.lastVerdict !== null &&
      (typeof shape.lastVerdict !== 'object' || shape.lastVerdict === null)
    )
      return false
    return true
  },
  migrations: {},
  fallback: { applied: null, lastCheckAt: 0, lastVerdict: null },
} as const

/** Build the channel store over an injected storage area port. */
export function createDriftChannelStore(
  area: StorageAreaPort,
  locks: KeyLockRunner,
  now?: () => number
): VersionedStore<DriftChannelState> {
  return defineStore<DriftChannelState>(DRIFT_CHANNEL_STORE_DEF, { area, locks, now })
}

export interface DriftUpdatesManager {
  /** One bounded channel check; answers the recorded verdict. */
  sync(): Promise<DriftPatchVerdict>
  /** Clear the applied patch — the bundled table takes over again. */
  rollback(): Promise<DriftPatchVerdict>
  /** The drift dashboard state (the options surface reads this). */
  dashboard(): Promise<DriftDashboardState>
}

export function createDriftUpdatesManager(ports: DriftUpdatesPorts): DriftUpdatesManager {
  async function state(): Promise<DriftChannelState> {
    const result = await ports.store.get()
    return (result.ok ? result.value : null) ?? { ...DRIFT_CHANNEL_STORE_DEF.fallback }
  }

  return {
    async sync(): Promise<DriftPatchVerdict> {
      const gate = await ports.getGate()
      const now = ports.now()
      if (!gate.enabled) {
        const verdict: DriftPatchVerdict = {
          at: now,
          ok: false,
          reason: 'disabled',
          detail: 'the drift channel is the opt-in and it is off — bundled selectors stay active',
        }
        await ports.store.update((current) => ({
          ...current,
          lastCheckAt: now,
          lastVerdict: verdict,
        }))
        return verdict
      }
      if (gate.feedUrl.length === 0) {
        const verdict: DriftPatchVerdict = {
          at: now,
          ok: false,
          reason: 'no-feed',
          detail: 'opted in but no feed URL configured — nothing is fetched',
        }
        await ports.store.update((current) => ({
          ...current,
          lastCheckAt: now,
          lastVerdict: verdict,
        }))
        return verdict
      }
      let envelope: unknown
      try {
        const text = await ports.fetchText(gate.feedUrl)
        envelope = JSON.parse(text) as unknown
      } catch {
        const verdict: DriftPatchVerdict = {
          at: now,
          ok: false,
          reason: 'fetch-failed',
          detail:
            'the feed was unreachable or returned malformed JSON — bundled selectors stay active',
        }
        await ports.store.update((current) => ({
          ...current,
          lastCheckAt: now,
          lastVerdict: verdict,
        }))
        return verdict
      }
      const current = await state()
      const decision = await planDriftPatchApply({
        enabled: true,
        adapterId: PATCHED_ADAPTER_ID,
        bundledRevision: BUNDLED_ANCHOR_REVISION,
        appliedRevision: current.applied?.revision ?? null,
        slots: Object.keys(AI_MODE_ANCHORS),
        envelope,
        verify: ports.verify,
        now,
      })
      if (decision.action === 'apply') {
        const verdict: DriftPatchVerdict = {
          at: now,
          ok: true,
          reason: 'fetched',
          detail: decision.detail,
        }
        await ports.store.update((current2) => ({
          ...current2,
          lastCheckAt: now,
          lastVerdict: verdict,
          applied: {
            revision: decision.patch.revision,
            keyId: envelopeKeyId(envelope),
            appliedAt: now,
            expiresAt: decision.patch.expiresAt,
            overrides: decision.overrides,
            detail: decision.detail,
          },
        }))
        ports.onApply(decision.overrides)
        return verdict
      }
      const verdict: DriftPatchVerdict = {
        at: now,
        ok: false,
        reason: decision.reason,
        detail: decision.reason + ': ' + decision.detail,
      }
      await ports.store.update((current2) => ({
        ...current2,
        lastCheckAt: now,
        lastVerdict: verdict,
      }))
      return verdict
    },

    async rollback(): Promise<DriftPatchVerdict> {
      const now = ports.now()
      const current = await state()
      ports.onRollback()
      const verdict: DriftPatchVerdict = {
        at: now,
        ok: true,
        reason: 'fetched',
        detail: current.applied
          ? 'revision ' + current.applied.revision + ' rolled back — bundled selectors restored'
          : 'nothing applied — bundled selectors active',
      }
      await ports.store.update((current2) => ({
        ...current2,
        applied: null,
        lastVerdict: verdict,
        lastCheckAt: now,
      }))
      return verdict
    },

    async dashboard(): Promise<DriftDashboardState> {
      const [gate, current] = await Promise.all([ports.getGate(), state()])
      const now = ports.now()
      const poll = planDriftPatchPoll({
        now,
        lastCheckAt: current.lastCheckAt,
        intervalMs: DRIFT_PATCH_POLL_INTERVAL_MS,
      })
      return {
        enabled: gate.enabled,
        feedUrl: gate.feedUrl,
        activeRevision: current.applied?.revision ?? null,
        appliedAt: current.applied?.appliedAt ?? null,
        expiresAt: current.applied?.expiresAt ?? null,
        activeOverrides: current.applied?.overrides ?? null,
        lastCheckAt: current.lastCheckAt,
        lastVerdict: current.lastVerdict,
        nextCheckInMs: poll.delayMs,
      }
    },
  }
}

function envelopeKeyId(envelope: unknown): string {
  return typeof (envelope as { keyId?: unknown }).keyId === 'string'
    ? (envelope as { keyId: string }).keyId
    : ''
}

/**
 * The WebCrypto verify port bound to the PINNED public key: an envelope
 * naming any other key id is refused before import, a failed import or
 * verify degrades into `false` (never a throw into the decision table).
 */
export function createWebCryptoDriftVerifyPort(): DriftPatchVerifyPort {
  let keyPromise: Promise<CryptoKey | null> | null = null
  const importKey = (): Promise<CryptoKey | null> => {
    if (!keyPromise) {
      keyPromise = (async () => {
        try {
          const raw = hexToBytes(DRIFT_PATCH_PUBLIC_KEY)
          return await crypto.subtle.importKey(
            'raw',
            raw as BufferSource,
            { name: 'Ed25519' },
            false,
            ['verify']
          )
        } catch {
          return null
        }
      })()
    }
    return keyPromise
  }
  return async (bytes, signature, keyId) => {
    if (keyId !== DRIFT_PATCH_KEY_ID) return false
    const key = await importKey()
    if (!key) return false
    try {
      const sig = base64ToBytes(signature)
      return await crypto.subtle.verify(
        { name: 'Ed25519' },
        key,
        sig as BufferSource,
        bytes as BufferSource
      )
    } catch {
      return false
    }
  }
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
