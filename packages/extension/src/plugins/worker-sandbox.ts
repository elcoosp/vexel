/**
 * extension/plugins/worker-sandbox — the real M141 sandbox binding.
 *
 *   M141 (milestones/M141.md): "plugins run in isolated sandboxed iframes/
 *   Workers, communicate over a typed message channel" / "Reviewed-bundle
 *   loading from extension storage with hash verification."
 *
 * This module binds the pure `PluginSandboxPort` (packages/core) to a real
 * MV3 module Worker, exactly like `features/fuzzy-search.ts` binds its
 * fuzzy worker: `new Worker(new URL('./plugin-worker-entry.ts',
 * import.meta.url), { type: 'module' })`. The reviewed bundle's entry
 * source is compiled into a Blob URL and handed to the worker through the
 * Worker `name` field (the channel itself stays exactly the typed
 * core contract — no envelope pollution). The worker body
 * (`plugin-worker-entry.ts`) strips its own network and storage globals
 * before the plugin code loads, so the ONLY way out of the sandbox is a
 * capability call through the broker.
 *
 * The worker factory and the entry-source resolver are injectable seams:
 * the unit suite drives the port headless, and the real extension wiring
 * supplies `chrome.runtime`-backed resolvers. If no verified entry source
 * is registered for a plugin, the sandbox dies immediately with a crash
 * exit — an unreviewed bundle never executes.
 */

import {
  PLUGIN_ENTRY_PATH,
  isPluginToHostMessage,
  type HostToPluginMessage,
  type PluginSandboxHandle,
  type PluginSandboxPort,
  type PluginToHostMessage,
} from '@vexel/core'

/** The minimal Worker surface the port needs (injectable for headless tests). */
export interface PluginWorkerHandle {
  postMessage(data: HostToPluginMessage): void
  terminate(): void
  onmessage: ((ev: MessageEvent<unknown>) => void) | null
  onerror: ((ev: ErrorEvent) => void) | null
}

export interface WorkerFactoryInput {
  workerUrl: URL
  /** The VERIFIED entry source; the default factory wraps it into a Blob URL. */
  entrySource: string
}

export type WorkerFactory = (input: WorkerFactoryInput) => PluginWorkerHandle

export interface WorkerSandboxPortOptions {
  /** Defaults to the bundled module worker next to this file. */
  workerFactory?: WorkerFactory
  /**
   * Resolves the VERIFIED entry source for a plugin (the controller only
   * knows the bundle-relative path). Returning null refuses the spawn.
   */
  entrySourceFor?: (pluginId: string) => string | null
}

function defaultWorkerFactory(input: WorkerFactoryInput): PluginWorkerHandle {
  const entryBlobUrl = URL.createObjectURL(
    new Blob([input.entrySource], { type: 'text/javascript' })
  )
  return new Worker(input.workerUrl, { type: 'module', name: entryBlobUrl })
}

/**
 * The M141 sandbox port over real Workers. One worker per enabled plugin;
 * the controller's `terminate` is the kill switch.
 */
export function createWorkerSandboxPort(options: WorkerSandboxPortOptions = {}): PluginSandboxPort {
  const workerFactory = options.workerFactory ?? defaultWorkerFactory
  const entrySourceFor = options.entrySourceFor ?? (() => null)
  return {
    spawn(pluginId, entryUrl, events) {
      const source = entrySourceFor(pluginId)
      if (entryUrl !== PLUGIN_ENTRY_PATH || source === null) {
        // Fail closed: an unreviewed (or unknown) entry never executes.
        queueMicrotask(() => events.onExit('crash'))
        return {
          post: () => {},
          terminate: () => {},
        }
      }
      const worker = workerFactory({
        workerUrl: new URL('./plugin-worker-entry.ts', import.meta.url),
        entrySource: source,
      })
      worker.onmessage = (ev: MessageEvent<unknown>) => {
        const data: unknown = ev.data
        if (!isPluginToHostMessage(data)) return
        events.onMessage(data as PluginToHostMessage)
      }
      worker.onerror = () => {
        events.onExit('crash')
      }
      const handle: PluginSandboxHandle = {
        post: (msg: HostToPluginMessage) => {
          worker.postMessage(msg)
        },
        terminate: () => {
          worker.terminate()
        },
      }
      return handle
    },
  }
}

/** Re-exported so the background wiring and tests share one guard import. */
export { isPluginToHostMessage }
