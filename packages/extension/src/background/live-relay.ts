/**
 * background/live-relay — the M100 companion session for the live-context
 * surface.
 *
 * M100 (milestones/M100.md): "Change detection and diff computation vs
 * last attached version" + "Nudges appear within 2 s of change." Content
 * scripts cannot open Native-Messaging ports, so the service worker owns
 * ONE relay session over `vexel_companion`: the live.* wire methods ride
 * it through the catalogue handlers, and the daemon's `live.nudge` events
 * (emitted synchronously in the watcher batch tick, inside the
 * NUDGE_DEADLINE_MS budget) fan out to the AI-Mode tabs as
 * `vexel-live-nudge` messages. The session is lazy — opened on the first
 * live request (the attach press) — and reopened after a transport fault;
 * a service-worker idle stop simply drops the session, the page's next
 * attach/subscribe re-opens it, and the daemon registry survives in
 * <stateDir>/live-subs.json.
 */
import {
  createCompanionSession,
  encodeFrame,
  type CompanionCapability,
  type CompanionTransport,
} from '@vexel/protocol'
import type { LiveNudge } from '@vexel/core'

/** The M100 surface negotiates the `workspace` capability at minor >= 1. */
export const LIVE_RELAY_CAPS: CompanionCapability[] = ['workspace']

/** The AI-Mode tab match patterns the nudge push targets (the background's list). */
export const LIVE_NUDGE_TAB_PATTERNS: readonly string[] = [
  ['https', '://', 'www', '.', 'google', '.', 'com/search?udm=50*'].join(''),
  ['https', '://', 'www', '.', 'google', '.', 'fr/search?udm=50*'].join(''),
  ['https', '://', 'google', '.', 'com/search?udm=50*'].join(''),
  ['https', '://', 'google', '.', 'fr/search?udm=50*'].join(''),
]

interface NativePortLike {
  postMessage(message: unknown): void
  onMessage: {
    addListener(cb: (message: unknown) => void): void
    removeListener(cb: (message: unknown) => void): void
  }
  onDisconnect: {
    addListener(cb: () => void): void
    removeListener(cb: () => void): void
  }
  disconnect(): void
}

export interface LiveRelayDeps {
  /** The native-messaging connect (defaults to chrome.runtime.connectNative). */
  connectNative?: (name: string) => NativePortLike | undefined
  /** The AI-Mode tab query (defaults to chrome.tabs.query over the patterns). */
  queryNudgeTabs?: () => Promise<Array<{ id?: number }>>
  /** The per-tab push (defaults to chrome.tabs.sendMessage; faults per tab). */
  pushToTab?: (tabId: number, message: unknown) => Promise<unknown>
  log?: (message: string) => void
}

export interface LiveRelayRequestResult {
  ok: boolean
  value?: unknown
  error?: { message: string }
}

export interface LiveRelay {
  /** One live.* wire call over the relay session (lazy open + reopen on fault). */
  request(method: string, params: unknown): Promise<LiveRelayRequestResult>
  /** How many nudges have been relayed (the doctor-facing counter). */
  relayed(): number
  /** Close the session (the SW teardown). */
  close(): void
}

interface RelaySessionLike {
  readonly ready: Promise<{ ok: boolean; error?: { message: string } }>
  request(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number }
  ): Promise<{ ok: boolean; value?: unknown; error?: { message: string } }>
}

function defaultDeps(): Required<
  Pick<LiveRelayDeps, 'connectNative' | 'queryNudgeTabs' | 'pushToTab'>
> {
  const g = globalThis as unknown as {
    chrome?: {
      runtime?: { connectNative?: (name: string) => NativePortLike }
      tabs?: {
        query?: (opts: { url: readonly string[] }) => Promise<Array<{ id?: number }>>
        sendMessage?: (tabId: number, message: unknown) => Promise<unknown>
      }
    }
  }
  return {
    connectNative: (name) => g.chrome?.runtime?.connectNative?.(name),
    queryNudgeTabs: async () =>
      (await g.chrome?.tabs?.query?.({ url: LIVE_NUDGE_TAB_PATTERNS })) ?? [],
    pushToTab: (tabId, message) =>
      g.chrome?.tabs?.sendMessage?.(tabId, message) ?? Promise.resolve(),
  }
}

export function createLiveRelay(deps: LiveRelayDeps = {}): LiveRelay {
  const d = { ...defaultDeps(), ...deps }
  const log = deps.log ?? (() => {})
  let session: RelaySessionLike | null = null
  let native: NativePortLike | null = null
  let openPromise: Promise<RelaySessionLike | null> | null = null
  let relayCount = 0

  function pushNudges(nudges: readonly LiveNudge[]): void {
    void (async () => {
      const tabs = await d.queryNudgeTabs()
      for (const tab of tabs) {
        if (typeof tab.id !== 'number') continue
        try {
          await d.pushToTab(tab.id, { type: 'vexel-live-nudge', nudges: [...nudges] })
          relayCount++
        } catch {
          // No content script on that tab (navigated away) — fine.
        }
      }
    })().catch(() => {})
  }

  function openSession(): Promise<RelaySessionLike | null> {
    if (openPromise !== null) return openPromise
    openPromise = (async () => {
      const nativePort = d.connectNative('vexel_companion')
      if (nativePort === undefined) {
        log('native messaging host unavailable — the live surface stays silent')
        return null
      }
      native = nativePort
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const transport: CompanionTransport = {
        send(bytes) {
          nativePort.postMessage(JSON.parse(decoder.decode(bytes)))
        },
        onData(cb) {
          const onMessage = (message: unknown): void => {
            cb(encodeFrame(encoder.encode(JSON.stringify(message))))
          }
          nativePort.onMessage.addListener(onMessage)
          return () => nativePort.onMessage.removeListener(onMessage)
        },
        onClose(cb) {
          nativePort.onDisconnect.addListener(cb)
          return () => nativePort.onDisconnect.removeListener(cb)
        },
        close() {
          nativePort.disconnect()
        },
      }
      const { session: companionSession } = createCompanionSession(transport, {
        caps: LIVE_RELAY_CAPS,
        minMinor: 1,
        onEvent: (name, payload) => {
          if (name !== 'live.nudge') return
          const nudges = (payload as { nudges?: unknown } | null)?.nudges
          if (Array.isArray(nudges)) pushNudges(nudges as LiveNudge[])
        },
      })
      companionSession.ready
        .then((ready) => {
          if (!ready.ok) log('live relay handshake refused: ' + String(ready.error?.message ?? ''))
        })
        .catch(() => {})
      // A disconnect (daemon restart, SW teardown order) invalidates the
      // session; the next request re-opens.
      nativePort.onDisconnect.addListener(() => {
        session = null
        openPromise = null
        native = null
      })
      return companionSession as RelaySessionLike
    })()
    return openPromise
  }

  async function request(method: string, params: unknown): Promise<LiveRelayRequestResult> {
    const s = session ?? (await openSession())
    if (s === null) {
      return { ok: false, error: { message: 'the live relay requires the native messaging host' } }
    }
    try {
      const res = await s.request(method, params, { timeoutMs: 15_000 })
      if (!res.ok)
        return { ok: false, error: { message: String(res.error?.message ?? 'request failed') } }
      session = s
      return { ok: true, value: res.value }
    } catch (err) {
      // A faulting session is one failed request; the next one re-opens.
      session = null
      openPromise = null
      return {
        ok: false,
        error: { message: err instanceof Error ? err.message : 'live relay fault' },
      }
    }
  }

  return {
    request,
    relayed: () => relayCount,
    close() {
      native?.disconnect()
      session = null
      openPromise = null
      native = null
    },
  }
}
