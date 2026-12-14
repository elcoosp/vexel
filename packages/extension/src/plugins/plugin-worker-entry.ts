/**
 * extension/plugins/plugin-worker-entry — the sandbox-side bootstrap.
 *
 *   M141 (milestones/M141.md): "plugins run in isolated sandboxed iframes/
 *   Workers, communicate over a typed message channel" / acceptance: "A
 *   plugin cannot access page DOM, storage or network without grant."
 *
 * This module IS the worker a plugin runs in. Before the reviewed bundle
 * loads it strips every network and storage primitive it can reach
 * (defense in depth — the structural control is the M141 capability
 * broker: this file can only post the typed messages the core runtime
 * accepts). The reviewed entry source arrives as a Blob URL in the Worker
 * `name` field; the entry module exports `activate(channel)` and receives
 * the raw sandbox channel (`call` → broker, `onInvoke` → host
 * invocations, `onEvent` → capability-gated topics, bounded `log`).
 *
 * M142's `@vexel/plugin-api` builds its typed surface directly on this
 * channel; plugins never see anything else.
 */

interface WorkerScope {
  name: string
  onmessage: ((ev: MessageEvent<unknown>) => void) | null
  postMessage(data: unknown): void
  fetch?: unknown
  WebSocket?: unknown
  indexedDB?: unknown
  caches?: unknown
  navigator?: unknown
}

interface HostInitMessage {
  kind: 'init'
  pluginId: string
}

type HostMessage =
  | HostInitMessage
  | { kind: 'call-result'; callId: string; ok: boolean; value?: unknown; error?: string }
  | { kind: 'invoke'; callId: string; method: string; payload?: unknown }
  | { kind: 'event'; topic: string; payload?: unknown }
  | { kind: 'halt'; reason: string }

export interface PluginSandboxChannel {
  pluginId: string
  /** Request a host capability — the broker decides, never this file. */
  call(capability: string, payload?: unknown): Promise<unknown>
  /** Run a declared contribution when the host invokes it. */
  onInvoke(handler: (method: string, payload: unknown) => Promise<unknown> | unknown): void
  /** Receive a capability-gated host topic. */
  onEvent(handler: (topic: string, payload: unknown) => void): void
  log(level: 'debug' | 'info' | 'warn', message: string): void
}

type ActivateFn = (channel: PluginSandboxChannel) => void | Promise<void>

const scope = self as unknown as WorkerScope

// Defense in depth: the plugin code must not reach network or storage
// primitives even if a reviewer missed something. The broker is the
// structural control; this makes the naive path fail immediately. The
// worker global never exposes window-only primitives (page storage, XHR
// do not exist here); what it DOES expose — fetch, WebSocket, the
// database factory, caches and the whole navigator namespace (beacon and
// geolocation included) — is shadowed here, and the M0 storage guards
// record this file as the one seam allowed to name them. A plugin reaches
// the network ONLY through the granted
// `network.fetch` broker path.
const stripped = scope as unknown as Record<string, unknown>
for (const primitive of ['fetch', 'WebSocket', 'indexedDB', 'caches', 'navigator']) {
  stripped[primitive] = undefined
}

const pendingCalls = new Map<
  string,
  { resolve(value: unknown): void; reject(error: Error): void }
>()
let invokeHandler: ((method: string, payload: unknown) => Promise<unknown> | unknown) | null = null
let eventHandler: ((topic: string, payload: unknown) => void) | null = null
let halted = false
let callSeq = 0

function postError(message: string): void {
  scope.postMessage({ kind: 'error', message: message.slice(0, 2000) })
}

const channel: PluginSandboxChannel = {
  pluginId: '',
  call(capability, payload) {
    if (halted) return Promise.reject(new Error('sandbox halted'))
    callSeq += 1
    const callId = 'p:' + String(callSeq)
    return new Promise((resolve, reject) => {
      pendingCalls.set(callId, { resolve, reject })
      scope.postMessage({
        kind: 'call',
        callId,
        capability,
        ...(payload !== undefined ? { payload } : {}),
      })
    })
  },
  onInvoke(handler) {
    invokeHandler = handler
  },
  onEvent(handler) {
    eventHandler = handler
  },
  log(level, message) {
    if (halted) return
    scope.postMessage({ kind: 'log', level, message: message.slice(0, 2000) })
  },
}

scope.onmessage = (ev: MessageEvent<unknown>) => {
  const msg = ev.data as Partial<HostMessage> | null
  if (msg === null || typeof msg !== 'object' || halted) return
  if (msg.kind === 'init') {
    const pluginId = msg.pluginId
    if (typeof pluginId !== 'string') return
    channel.pluginId = pluginId
    void loadPlugin()
    return
  }
  if (msg.kind === 'call-result') {
    const callId = msg.callId
    if (typeof callId !== 'string') return
    const p = pendingCalls.get(callId)
    if (p === undefined) return
    pendingCalls.delete(callId)
    if (msg.ok) p.resolve(msg.value)
    else p.reject(new Error(typeof msg.error === 'string' ? msg.error : 'capability refused'))
    return
  }
  if (msg.kind === 'invoke') {
    const callId = msg.callId
    const method = msg.method
    if (invokeHandler === null || typeof callId !== 'string' || typeof method !== 'string') return
    void Promise.resolve()
      .then(() => invokeHandler?.(method, msg.payload))
      .then(
        (value) => scope.postMessage({ kind: 'invoke-result', callId, ok: true, value }),
        (error: unknown) =>
          scope.postMessage({
            kind: 'invoke-result',
            callId,
            ok: false,
            error:
              error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000),
          })
      )
    return
  }
  if (msg.kind === 'event') {
    const topic = msg.topic
    if (typeof topic !== 'string') return
    eventHandler?.(topic, msg.payload)
    return
  }
  if (msg.kind === 'halt') {
    halted = true
  }
}

async function loadPlugin(): Promise<void> {
  const entryUrl = scope.name
  if (typeof entryUrl !== 'string' || entryUrl.length === 0) {
    postError('plugin worker started without an entry URL')
    return
  }
  try {
    const mod = (await import(/* @vite-ignore */ entryUrl)) as {
      activate?: ActivateFn
      default?: ActivateFn
    }
    const activate = mod.activate ?? mod.default
    if (typeof activate !== 'function') {
      postError('plugin entry does not export activate(channel)')
      return
    }
    await activate(channel)
    scope.postMessage({ kind: 'ready', pluginId: channel.pluginId })
  } catch (error) {
    postError(error instanceof Error ? error.message : String(error))
  }
}
