/**
 * M142 example — the plugin API v1 without a browser.
 *
 * Walks the stable surface a plugin author sees: definePlugin + activate,
 * the six contribution points ("Contribution points: commands,
 * contextProviders, blockActions, panels, settings, skills."), the
 * capability-gated calls through the REAL M141 broker (a refusal before
 * the grant, the same call after it — "Permissions are shown at install
 * and enforced at call time."), async provider iteration with
 * cancellation ("Async iteration for providers with cancellation."), the
 * versioning policy across host versions N and N-1, and the
 * telemetry-free usage counters ("Telemetry-free usage counters for
 * local diagnostics only.").
 *
 * The host here is `createPluginHostMock` — the contract-test host that
 * routes every capability call through the production runtime. In the
 * extension the same API object is injected into the plugin inside the
 * M141 Worker sandbox.
 *
 * Run: node examples/plugin-api.mts
 */
import {
  createPluginRuntime,
  PLUGIN_ENTRY_PATH,
  bundleHash,
  type AuditEntryInput,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginRuntimePorts,
} from '../packages/core/src/plugin-runtime.ts'
import {
  createPluginHostMock,
  definePlugin,
  exportUsageDiagnostics,
  isApiCompatible,
  PLUGIN_API_VERSION,
} from '../packages/plugin-api/src/index.ts'

// --- the production runtime under the mock host (grants, budgets, audits) ---
const store = new Map<string, PluginBundleRecord>()
const audits: AuditEntryInput[] = []
const grants = new Map<
  string,
  {
    pluginId: string
    capabilities: string[]
    scope: 'session' | 'always'
    sessionEpoch: number
    grantedAt: number
  }
>()
const ports: PluginRuntimePorts = {
  sandbox: { spawn: () => ({ post: () => {}, terminate: () => {} }) },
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
    execute: async (_pluginId, capability, _payload) => {
      if (capability === 'composer.insert') return { ok: true, value: 'inserted' }
      if (capability === 'notify') return { ok: true, value: 'notified' }
      if (capability === 'network.fetch')
        return { ok: true, value: { status: 200, body: '{"ok":true}' } }
      return { ok: true, value: null }
    },
  },
  grants: (id) => grants.get(id) ?? null,
  audit: (entry) => {
    audits.push(entry)
  },
  now: () => Date.now(),
  sessionEpoch: () => 1,
}

const runtime = createPluginRuntime(ports)
const files: PluginBundleFile[] = [
  { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = (api) => api\n' },
]
const manifest = {
  schema: 'vexel.plugin-manifest/v1',
  id: 'greeter',
  name: 'Greeter',
  version: '1.0.0',
  minHostVersion: PLUGIN_API_VERSION,
  permissions: ['composer.insert', 'notify', 'network.fetch', 'composer.read'],
  contributions: {
    commands: [{ id: 'greet', title: 'Greet' }],
    contextProviders: [{ id: 'hints', title: 'Hints' }],
  },
  integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
}

console.log('1. install the reviewed bundle (M141 runtime), then bind the API')
const install = await runtime.install({ manifestSrc: JSON.stringify(manifest), files })
if (!install.ok) throw new Error('install refused: ' + install.reason)
const enable = await runtime.enable('greeter')
if (!enable.ok) throw new Error('enable refused: ' + enable.reason)
const mock = createPluginHostMock(runtime, 'greeter', { declared: ['greet', 'hints'] })

console.log('2. a plugin author writes definePlugin({ activate(api) })')
const greeter = definePlugin({
  activate: (api) => {
    api.commands.register({
      id: 'greet',
      title: 'Insert a greeting',
      handler: async () => {
        await api.composer.insertText('Hello!')
      },
    })
    api.contextProviders.register({
      id: 'hints',
      provide: async function* (query, ctx) {
        for (let i = 0; i < 50; i++) {
          if (ctx.signal.aborted) return
          yield { id: 'hint-' + String(i), title: query.query + ' ' + String(i) }
        }
      },
    })
  },
})
await greeter.activate(mock.api)
console.log(
  '   registered commands:',
  mock.registrations.commands,
  '· providers:',
  mock.registrations.contextProviders
)

console.log('3. capability calls before the grant are refused by the broker')
try {
  await mock.api.notify('installed')
} catch (error) {
  console.log('   notify refused:', error instanceof Error ? error.message : error)
}

console.log('4. the user grants; the same calls pass and are audited')
grants.set('greeter', {
  pluginId: 'greeter',
  capabilities: ['composer.insert', 'notify', 'network.fetch', 'composer.read'],
  scope: 'always',
  sessionEpoch: 1,
  grantedAt: Date.now(),
})
await mock.api.notify('installed')
await mock.runCommand('greet')
const fetched = await mock.api.fetch('https://example.invalid/api')
console.log('   fetch:', fetched.status, '· command ran · audit inputs:', audits.length)

console.log('5. provider iteration with cancellation')
const controller = new AbortController()
let count = 0
for await (const _item of mock.runProvider('hints', 'greet', { signal: controller.signal })) {
  count++
  if (count === 2) controller.abort()
}
console.log('   items pulled before the abort:', count, '(the provider observed ctx.signal)')

console.log('6. versioning policy across host versions N and N-1')
console.log(
  '   host',
  PLUGIN_API_VERSION,
  'runs a 1.0.0 plugin:',
  isApiCompatible(PLUGIN_API_VERSION, '1.0.0').ok
)
console.log(
  '   host 1.0.0 refuses a 2.0.0 plugin:',
  JSON.stringify(isApiCompatible('1.0.0', '2.0.0'))
)

console.log('7. telemetry-free usage counters, local only')
const diagnostics = exportUsageDiagnostics(mock.usageLedger)
console.log('  ', diagnostics.schema, '·', JSON.stringify(diagnostics.counters))
