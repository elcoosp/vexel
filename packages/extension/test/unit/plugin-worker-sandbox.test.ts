/**
 * extension/plugins/worker-sandbox — M141 unit suite (headless).
 *
 *   M141 (milestones/M141.md): "plugins run in isolated sandboxed iframes/
 *   Workers" / "Reviewed-bundle loading from extension storage with hash
 *   verification."
 *
 * The real Worker constructor never runs here: the port's worker factory
 * and entry-source resolver are the injectable seams, so the suite pins
 * the binding behavior (typed relay, crash exit, fail-closed spawns)
 * without a browser.
 */
import { describe, expect, it } from 'vitest'
import { PLUGIN_ENTRY_PATH } from '@vexel/core'
import {
  createWorkerSandboxPort,
  type PluginWorkerHandle,
  type WorkerFactoryInput,
} from '../../src/plugins/worker-sandbox.ts'

interface FakeWorker extends PluginWorkerHandle {
  input: WorkerFactoryInput
  posted: unknown[]
  emit(data: unknown): void
  fail(): void
}

function harness(entrySource: string | null) {
  const workers: FakeWorker[] = []
  const exits: ('crash' | 'stopped')[] = []
  const messages: unknown[] = []
  const port = createWorkerSandboxPort({
    workerFactory: (input) => {
      const worker: FakeWorker = {
        input,
        posted: [],
        onmessage: null,
        onerror: null,
        postMessage: (data) => {
          worker.posted.push(data)
        },
        terminate: () => {},
        emit: (data) => {
          worker.onmessage?.({ data } as MessageEvent<unknown>)
        },
        fail: () => {
          worker.onerror?.({ type: 'error', message: 'worker error' } as unknown as ErrorEvent)
        },
      }
      workers.push(worker)
      return worker
    },
    entrySourceFor: () => entrySource,
  })
  return {
    port,
    workers,
    exits,
    messages,
    spawn() {
      return port.spawn('plugin-a', PLUGIN_ENTRY_PATH, {
        onMessage: (msg) => {
          messages.push(msg)
        },
        onExit: (reason) => {
          exits.push(reason)
        },
      })
    },
  }
}

describe('M141 worker sandbox port — the real binding over injectable seams', () => {
  it('spawns one worker per plugin with the verified entry source', () => {
    const h = harness('export const activate = () => ({})\n')
    const handle = h.spawn()
    expect(h.workers.length).toBe(1)
    expect(h.workers[0]!.input.entrySource).toBe('export const activate = () => ({})\n')

    handle.post({
      kind: 'init',
      pluginId: 'plugin-a',
      hostVersion: '1.0.0',
      limits: { maxMessagesPerMinute: 1 },
    })
    expect(h.workers[0]!.posted.length).toBe(1)

    handle.terminate()
  })

  it('relays only typed plugin→host messages to the runtime', () => {
    const h = harness('source')
    h.spawn()
    const worker = h.workers[0]!

    worker.emit({ kind: 'ready', pluginId: 'plugin-a' })
    worker.emit({ kind: 'made-up', oversized: true })
    worker.emit(null)

    expect(h.messages).toEqual([{ kind: 'ready', pluginId: 'plugin-a' }])
  })

  it('maps worker errors to sandbox crash exits', () => {
    const h = harness('source')
    h.spawn()
    h.workers[0]!.fail()
    expect(h.exits).toEqual(['crash'])
  })

  it('refuses to spawn when no verified entry source is registered (fail closed)', async () => {
    const h = harness(null)
    h.spawn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.workers.length).toBe(0)
    expect(h.exits).toEqual(['crash'])
  })

  it('refuses a spawn whose entry path is not the canonical bundle entry', async () => {
    const workers: FakeWorker[] = []
    const exits: ('crash' | 'stopped')[] = []
    const port = createWorkerSandboxPort({
      workerFactory: (input) => {
        const worker: FakeWorker = {
          input,
          posted: [],
          onmessage: null,
          onerror: null,
          postMessage: () => {},
          terminate: () => {},
          emit: () => {},
          fail: () => {},
        }
        workers.push(worker)
        return worker
      },
      entrySourceFor: () => 'source',
    })
    port.spawn('plugin-a', 'plugin/other.js', {
      onMessage: () => {},
      onExit: (reason) => {
        exits.push(reason)
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(workers.length).toBe(0)
    expect(exits).toEqual(['crash'])
  })
})
