/**
 * drift-net — the M188 background-side drift channel singleton + wire.
 *
 *   M188 (milestones/M188.md): "Ed25519 signature verification; opt-in
 *   channel; fall back to bundled tables." / "Rollback and kill switch."
 *
 * The background owns the channel: the feed fetch runs HERE (the service
 * worker — content scripts never talk to the feed; the egress discipline
 * holds because the fetch happens ONLY when the user opted in AND
 * configured a feed URL, the M20 rule), verification rides the WebCrypto
 * Ed25519 port over the PINNED public key (adapters/drift-patch-config.ts)
 * and the decision table lives in @vexel/core — this shell is transports
 * only. The applied overrides are installed on the adapter seam
 * (`setCurrentAiModeAnchorOverrides`) IN THIS CONTEXT and the content side
 * reads them over the `driftPatch.status` route at boot; a rollback or a
 * disable clears them everywhere on the next boot/sync.
 *
 * The feed must serve CORS headers for the extension origin, or the fetch
 * degrades into the typed `fetch-failed` verdict with the bundled table
 * active — fail-closed, never a partial state.
 */
import {
  createWebCryptoDriftVerifyPort,
  createDriftChannelStore,
  createDriftUpdatesManager,
  type DriftUpdatesManager,
} from '../adapters/drift-updates.ts'
import { setCurrentAiModeAnchorOverrides } from '../adapters/google-ai-mode/selectors.ts'
import { memoryAreaPort, memoryLockRunner, promisifyChromeArea } from '../storage/store.ts'
import { getSettingsSnapshot } from '../settings/store.ts'

let manager: DriftUpdatesManager | null = null

/** The channel manager singleton (the error-log-net discipline). */
export function getDriftUpdatesManager(): DriftUpdatesManager {
  if (manager !== null) return manager
  const area =
    typeof chrome !== 'undefined' && chrome.storage?.local
      ? promisifyChromeArea(chrome.storage.local, 'local')
      : memoryAreaPort()
  manager = createDriftUpdatesManager({
    getGate: async () => {
      const leaf = getSettingsSnapshot().driftPatch
      return {
        enabled: leaf.enabled === true,
        feedUrl: typeof leaf.feedUrl === 'string' ? leaf.feedUrl : '',
      }
    },
    fetchText: async (url) => {
      const res = await fetch(url, { credentials: 'omit' })
      if (!res.ok) throw new Error('feed status ' + String(res.status))
      return await res.text()
    },
    verify: createWebCryptoDriftVerifyPort(),
    store: createDriftChannelStore(area, memoryLockRunner(), () => Date.now()),
    now: () => Date.now(),
    onApply: (overrides) => void setCurrentAiModeAnchorOverrides(overrides),
    onRollback: () => void setCurrentAiModeAnchorOverrides(null),
  })
  return manager
}

/**
 * Restore the applied patch's overrides into THIS context at boot (the
 * background hydrates from its own store; the content side rides the
 * `driftPatch.status` route and installs the same overrides locally).
 */
export async function hydrateDriftOverrides(): Promise<void> {
  const dashboard = await getDriftUpdatesManager().dashboard()
  setCurrentAiModeAnchorOverrides(dashboard.activeOverrides)
}

/** The wire handlers (background.ts binds them into the route table). */
export const driftPatchHandlers = {
  'driftPatch.status': async () => {
    const dashboard = await getDriftUpdatesManager().dashboard()
    return {
      dashboard: {
        enabled: dashboard.enabled,
        feedUrl: dashboard.feedUrl,
        activeRevision: dashboard.activeRevision ?? undefined,
        appliedAt: dashboard.appliedAt ?? undefined,
        expiresAt: dashboard.expiresAt ?? undefined,
        activeOverrides:
          dashboard.activeOverrides !== null && Object.keys(dashboard.activeOverrides).length > 0
            ? { ...dashboard.activeOverrides }
            : undefined,
        lastCheckAt: dashboard.lastCheckAt,
        nextCheckInMs: dashboard.nextCheckInMs,
        verdict: dashboard.lastVerdict
          ? {
              ok: dashboard.lastVerdict.ok,
              reason: dashboard.lastVerdict.reason,
              detail: dashboard.lastVerdict.detail,
            }
          : undefined,
      },
    }
  },
  'driftPatch.sync': async () => {
    const verdict = await getDriftUpdatesManager().sync()
    return { ok: verdict.ok, reason: verdict.reason, detail: verdict.detail }
  },
  'driftPatch.rollback': async () => {
    const verdict = await getDriftUpdatesManager().rollback()
    return { ok: verdict.ok, detail: verdict.detail }
  },
}
