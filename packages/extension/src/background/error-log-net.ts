/**
 * error-log-net — the M171 background-side error log singleton + wire.
 *
 *   M171 (milestones/M171.md): "Error store with grouping by signature
 *   and counters." / "Nothing is transmitted automatically."
 *
 * The background owns the store: every context sends SANITIZED records
 * over `errorLog.record` (the wire enforces the shape, the store
 * sanitizes AGAIN — defense in depth), the crash viewer reads the
 * GROUPED view over `errorLog.groups` (never the raw records — the wire
 * stays bounded) and clears over `errorLog.clear`. At rest the store is
 * ONE sealed envelope ({iv, ct} AES-GCM via the offscreen vault — the
 * M20/M94 discipline; a vault failure SKIPS the write, it never writes
 * plaintext). Capture for the worker itself rides `self.addEventListener`
 * (the service-worker variant of the window hooks).
 *
 * No network primitive exists anywhere on this path — the only wire is
 * the extension-internal rpc (the PRIV-04 guard).
 */
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client.ts'
import { installGlobalErrorCapture } from '../features/error-capture-hooks.ts'
import { createErrorStore, type ErrorStore } from '../features/error-store.ts'
import { promisifyChromeArea } from '../storage/store.ts'
import { getSettingsSnapshot } from '../settings/store.ts'

let store: ErrorStore | null = null

/** The store singleton (the notify-history discipline; lazily created). */
export function getErrorStore(): ErrorStore {
  if (store !== null) return store
  const area =
    typeof chrome !== 'undefined' && chrome.storage?.local
      ? promisifyChromeArea(chrome.storage.local, 'local')
      : null
  store = createErrorStore({
    area,
    seal: vaultEncrypt,
    open: vaultDecrypt,
    enabled: () => getSettingsSnapshot().features.errorLog === true,
    now: () => Date.now(),
  })
  void store.load()
  return store
}

/**
 * The worker-side capture: the service worker has no `window`, so the
 * hooks bind to `self` and record DIRECTLY into the store (no wire hop).
 */
export function installBackgroundErrorCapture(): () => void {
  const store = getErrorStore()
  const handle = installGlobalErrorCapture({
    enabled: () => getSettingsSnapshot().features.errorLog === true,
    send: (record) => {
      void store.record(record)
    },
    target: self as unknown as {
      addEventListener?: (type: string, fn: (event: unknown) => void) => void
      removeEventListener?: (type: string, fn: (event: unknown) => void) => void
    },
  })
  return handle.dispose
}

/** The route handlers (the background's RpcHandlerMap entries). */
export const errorLogHandlers = {
  'errorLog.record': async ({
    name,
    message,
    stack,
    scope,
    context,
  }: {
    name: string
    message: string
    stack?: string
    scope?: string
    context?: Record<string, unknown>
  }) => {
    await getErrorStore().record({ name, message, stack, scope, context })
    return { ok: true }
  },
  'errorLog.groups': async () => {
    const groups = getErrorStore().queryGroups()
    return { groups }
  },
  'errorLog.clear': async () => {
    await getErrorStore().clear()
    return { ok: true }
  },
}
