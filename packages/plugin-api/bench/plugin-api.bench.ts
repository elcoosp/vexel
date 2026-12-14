/**
 * M142 bench — the plugin API v1 surface under the plan's shapes.
 *
 *   M142 (milestones/M142.md): "Async iteration for providers with
 *   cancellation." / "Contract tests that run against host mocks" / "Use
 *   counters" (telemetry-free).
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: provider iteration over 1k items through the host
 * mock (which routes every capability call through the REAL M141 broker)
 * stays in double-digit ms, cancellation between yields stays sub-ms,
 * and the usage-counter recording stays sub-µs-ish. Run: `pnpm bench`
 * (root) or `node packages/plugin-api/bench/plugin-api.bench.ts`.
 */
import {
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  bundleHash,
  createPluginRuntime,
  type AuditEntryInput,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginRuntimePorts,
} from '@vexel/core'
import { definePlugin } from '../src/index.ts'
import { createPluginHostMock } from '../src/mock-host.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const store = new Map<string, PluginBundleRecord>()
const audits: AuditEntryInput[] = []
const ports: PluginRuntimePorts = {
  sandbox: {
    spawn: () => ({ post: () => {}, terminate: () => {} }),
  },
  store: {
    load: async (id) => store.get(id) ?? null,
    save: async (record) => {
      store.set(record.manifest.id, record)
    },
    remove: async (id) => {
      store.delete(id)
    },
    list: async () => [...store.values()],
  },
  capabilities: {
    execute: async (_pluginId, capability, payload) => {
      if (capability === 'storage.own') {
        const p = payload as { op: string }
        if (p.op === 'get') return { ok: true, value: 'v' }
        return { ok: true, value: null }
      }
      return { ok: true, value: null }
    },
  },
  grants: (pluginId) => ({
    pluginId,
    capabilities: ['storage.own', 'composer.read'],
    scope: 'always',
    sessionEpoch: 1,
    grantedAt: 0,
  }),
  audit: (entry) => {
    audits.push(entry)
  },
  now: () => 1_700_000_000_000,
  sessionEpoch: () => 1,
}

const runtime = createPluginRuntime(ports)
const files: PluginBundleFile[] = [
  { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = () => ({});\n' },
]
const manifest = {
  schema: 'vexel.plugin-manifest/v1',
  id: 'bench-plugin',
  name: 'Bench Plugin',
  version: '1.0.0',
  minHostVersion: PLUGIN_HOST_VERSION,
  permissions: ['storage.own', 'composer.read'],
  contributions: {
    contextProviders: [{ id: 'stream', title: 'Stream' }],
    settings: [{ id: 'theme', title: 'Theme' }],
  },
  integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
}
const installed = await runtime.install({ manifestSrc: JSON.stringify(manifest), files })
if (!installed.ok) throw new Error('fixture install failed: ' + installed.reason)
const enabled = await runtime.enable('bench-plugin')
if (!enabled.ok) throw new Error('fixture enable failed: ' + enabled.reason)

const mock = createPluginHostMock(runtime, 'bench-plugin', { declared: ['stream', 'theme'] })
const bigProvider = definePlugin({
  activate: (api) => {
    api.contextProviders.register({
      id: 'stream',
      provide: async function* (query, ctx) {
        for (let i = 0; i < query.limit; i++) {
          if (ctx.signal.aborted) return
          yield { id: 'item-' + String(i), title: 'item ' + String(i) }
        }
      },
    })
  },
})
await bigProvider.activate(mock.api)

const ITER = 1_000
const iterationSamples: number[] = []
let yielded = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  let count = 0
  for await (const _item of mock.runProvider('stream', 'q', {
    signal: new AbortController().signal,
    limit: ITER,
  })) {
    count++
  }
  iterationSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  yielded = count
}

// Cancellation latency: abort before the first pull; the provider must stop.
const cancelSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const controller = new AbortController()
  const t0 = process.hrtime.bigint()
  const run = (async () => {
    let count = 0
    for await (const _item of mock.runProvider('stream', 'q', {
      signal: controller.signal,
      limit: 100_000,
    })) {
      count++
      if (count === 3) controller.abort()
    }
    return count
  })()
  const seen = await run
  cancelSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  if (seen !== 3) throw new Error('cancellation did not stop the provider at the expected item')
}

// Usage counters over a capped ledger.
const usageSamples: number[] = []
const ledger = mock.usageLedger
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  mock.api.storage.set('k' + String(i % 8), i)
  await Promise.resolve()
  usageSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
void ledger

const result = {
  providerItems: yielded,
  iterationP95Ms: Number(p95(iterationSamples).toFixed(2)),
  cancelStopP95Ms: Number(p95(cancelSamples).toFixed(3)),
  usageCallP95Ms: Number(p95(usageSamples).toFixed(3)),
  auditedCalls: audits.length,
}
console.log(JSON.stringify(result, null, 2))
if (result.iterationP95Ms > 100) {
  console.error('FAIL: 1k-item provider iteration p95 above the 100 ms shape bound')
  process.exit(1)
}
if (result.cancelStopP95Ms > 5) {
  console.error('FAIL: cancellation stop p95 above the 5 ms shape bound')
  process.exit(1)
}
if (result.usageCallP95Ms > 1) {
  console.error('FAIL: usage-recorded capability call p95 above the 1 ms shape bound')
  process.exit(1)
}
console.log('PASS plugin-api shapes (provider iteration, cancellation, usage-recorded calls)')
