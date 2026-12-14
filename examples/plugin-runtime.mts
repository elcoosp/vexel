/**
 * M141 example — the sandboxed plugin runtime without a browser.
 *
 * Drives the pure engine the extension worker sandbox shares: the
 * fail-closed `vexel.plugin-manifest/v1` parser ("Plugin manifest
 * (vexel-plugin.json): id, version, permissions, contributions, min host
 * version, integrity hash."), the canonical reviewed-bundle hash and its
 * verification, the install prompt ("Permissions are shown at install"),
 * the ONE capability decision table ("A plugin cannot access page DOM,
 * storage or network without grant."), and the typed message channel in
 * both directions (plugin capability calls → broker → capability port;
 * host invocations → sandbox → invoke-result).
 *
 * A real deployment runs this inside the extension: `worker-sandbox.ts`
 * binds the sandbox port to a real module Worker whose bootstrap strips
 * network/storage globals, and the capability port binds the real
 * composer/selection/notify features. Here the ports are fakes — the
 * broker, budgets, lifecycle and audit trail are the SAME code the
 * extension runs.
 *
 * Run: node examples/plugin-runtime.mts
 */
import {
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  PLUGIN_LIMITS,
  bundleHash,
  createPluginRuntime,
  tickPluginBudget,
  type AuditEntryInput,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginRuntimePorts,
  type PluginSandboxEvents,
} from '../packages/core/src/plugin-runtime.ts'

const ENTRY =
  'export const activate = (channel) => { channel.onInvoke((method) => ({ method })) }\n'

const FILES: PluginBundleFile[] = [
  { path: PLUGIN_ENTRY_PATH, bytes: ENTRY },
  { path: 'plugin/notes.md', bytes: '# Reviewed notes\n\nThis bundle only reads the composer.\n' },
]

const manifest = {
  schema: 'vexel.plugin-manifest/v1',
  id: 'greeting-pack',
  name: 'Greeting Pack',
  version: '1.0.0',
  minHostVersion: PLUGIN_HOST_VERSION,
  permissions: ['composer.read', 'notify'],
  contributions: { commands: [{ id: 'greet', title: 'Insert a greeting' }] },
  integrity: { algorithm: 'sha256', bundleHash: await bundleHash(FILES) },
}

// The environment seams, faked exactly like the unit suite fakes them.
const store = new Map<string, PluginBundleRecord>()
const audits: AuditEntryInput[] = []
const grantBook = new Map<
  string,
  {
    pluginId: string
    capabilities: string[]
    scope: 'session' | 'always'
    sessionEpoch: number
    grantedAt: number
  }
>()
let epoch = 1
let latestEvents: PluginSandboxEvents | null = null

const ports: PluginRuntimePorts = {
  sandbox: {
    spawn: (_pluginId, _entryUrl, events) => {
      latestEvents = events
      return {
        post: (msg) => {
          if (msg.kind === 'invoke') {
            // A real plugin answers from inside the Worker; here the scripted
            // answer rides the same typed message.
            events.onMessage({
              kind: 'invoke-result',
              callId: msg.callId,
              ok: true,
              value: { method: msg.method },
            })
          }
        },
        terminate: () => {},
      }
    },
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
      if (capability === 'notify')
        return {
          ok: true,
          value: 'notified: ' + String((payload as { message?: string })?.message ?? ''),
        }
      return { ok: true, value: 'composer read' }
    },
  },
  grants: (id) => grantBook.get(id) ?? null,
  audit: (entry) => {
    audits.push(entry)
  },
  now: () => Date.now(),
  sessionEpoch: () => epoch,
}

const rt = createPluginRuntime(ports)

console.log('1. install — manifest parse, host gate, hash verification, prompt')
const install = await rt.install({ manifestSrc: JSON.stringify(manifest), files: FILES })
if (!install.ok) throw new Error('install refused: ' + install.reason)
console.log(
  '   prompt:',
  install.prompt.permissions.map((p) => p.capability).join(', '),
  '· risk:',
  install.prompt.risk
)
console.log('   state:', rt.plugins()[0]?.state, '· install never grants')

console.log('2. enable, then call before any grant — the broker refuses and audits')
const enable0 = await rt.enable('greeting-pack')
if (!enable0.ok) throw new Error('enable refused: ' + enable0.reason)
const denied = await rt.call('greeting-pack', 'notify')
console.log(
  '   decision:',
  denied.ok ? 'allowed' : denied.reason,
  '· state:',
  rt.plugins()[0]?.state
)

console.log('3. the user grants composer.read + notify (always scope)')
grantBook.set('greeting-pack', {
  pluginId: 'greeting-pack',
  capabilities: ['composer.read', 'notify'],
  scope: 'always',
  sessionEpoch: 1,
  grantedAt: Date.now(),
})
console.log('   grants persisted by the settings surface; the runtime only reads them')

console.log('4. the plugin asks for capabilities over the typed channel')
console.log('   (a real Worker posts {kind:"call"}; here the broker is evaluated directly)')
const allowed = await rt.call('greeting-pack', 'notify', { message: 'Pack installed.' })
console.log('   notify:', allowed.ok ? 'allowed → ' + String(allowed.value) : allowed.reason)
const undeclared = await rt.call('greeting-pack', 'selection.read')
console.log('   undeclared request:', undeclared.ok ? 'allowed' : undeclared.reason)

console.log('5. the host invokes the declared command inside the sandbox')
const invoked = await rt.invoke('greeting-pack', 'greet')
console.log(
  '   invoke greet:',
  invoked.ok ? 'ok → ' + JSON.stringify(invoked.value) : invoked.reason
)

console.log('6. a looping plugin is terminated: flood the message budget')
if (latestEvents === null) throw new Error('sandbox did not spawn')
for (let i = 0; i < PLUGIN_LIMITS.maxMessagesPerMinute; i++) {
  latestEvents.onMessage({ kind: 'log', level: 'debug', message: 'tick ' + String(i) })
}
const flood = tickPluginBudget(
  { pluginId: 'greeting-pack', windowStart: 0, messages: 0, pending: 0, restarts: 0 },
  Date.now()
)
latestEvents.onMessage({ kind: 'log', level: 'debug', message: 'one message too many' })
console.log(
  '   window holds ≤',
  PLUGIN_LIMITS.maxMessagesPerMinute,
  'messages:',
  flood.ok ? 'yes' : 'no'
)
console.log('   state after the flood:', rt.plugins()[0]?.state)

const reEnable = await rt.enable('greeting-pack')
if (!reEnable.ok) throw new Error('re-enable refused: ' + reEnable.reason)
console.log('   re-enabled after the user decides:', rt.plugins()[0]?.state)

console.log('7. audit trail (every broker verdict lands in the M75 chain)')
for (const entry of audits.slice(0, 6)) {
  console.log('   -', entry.action, '·', entry.target, '·', entry.outcome)
}
console.log('   total audit inputs:', audits.length)

console.log('8. session grants expire when the epoch moves')
epoch = 2
grantBook.set('greeting-pack', {
  ...grantBook.get('greeting-pack')!,
  scope: 'session',
  sessionEpoch: 1,
})
const expired = await rt.call('greeting-pack', 'composer.read')
console.log('   after epoch move:', expired.ok ? 'allowed' : expired.reason)

console.log('9. disable → uninstall removes the reviewed bundle')
rt.disable('greeting-pack')
await rt.uninstall('greeting-pack')
console.log('   plugins:', rt.plugins().length, '· store entries:', store.size)
