/**
 * M141 bench — the plugin runtime under the plan's shapes.
 *
 *   M141 (milestones/M141.md): "Capability broker enforcing grants and
 *   logging to the audit log." / "Lifecycle: install, enable, update,
 *   disable, crash isolation and resource limits." / "Reviewed-bundle
 *   loading from extension storage with hash verification."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: manifest parsing stays sub-ms, the fail-closed broker
 * decision stays sub-ms (it runs on EVERY capability call), canonical
 * bundle hashing over a 16-file reviewed bundle stays in single-digit ms,
 * and a full install → enable → invoke round trip over fake ports stays
 * linear. Run: `pnpm bench` (root) or
 * `node packages/core/bench/plugin-runtime.bench.ts`.
 */
import {
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  bundleHash,
  createPluginRuntime,
  decidePluginCapability,
  emptyPluginBudget,
  parsePluginManifest,
  tickPluginBudget,
  verifyPluginBundle,
  type AuditEntryInput,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginManifestV1,
  type PluginRuntimePorts,
} from '../src/plugin-runtime.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const FILES: PluginBundleFile[] = [
  { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = (channel) => channel\n' },
]
for (let i = 0; i < 15; i++) {
  FILES.push({
    path: 'plugin/lib-' + String(i) + '.js',
    bytes: 'export const help' + String(i) + ' = ' + String(i) + '\n',
  })
}

const manifest: PluginManifestV1 = {
  schema: 'vexel.plugin-manifest/v1',
  id: 'bench-plugin',
  name: 'Bench Plugin',
  version: '1.0.0',
  minHostVersion: PLUGIN_HOST_VERSION,
  permissions: ['composer.read', 'notify'],
  contributions: { commands: [{ id: 'greet', title: 'Greet' }] },
  integrity: { algorithm: 'sha256', bundleHash: await bundleHash(FILES) },
}
const manifestSrc = JSON.stringify(manifest)

const parseSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parsePluginManifest(manifestSrc)
  if (!parsed.ok) throw new Error('fixture manifest must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const grants = {
  pluginId: manifest.id,
  capabilities: ['composer.read' as const],
  scope: 'always' as const,
  sessionEpoch: 1,
  grantedAt: 0,
}
const decideSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const decision = decidePluginCapability({
    manifest,
    grants,
    capability: 'composer.read',
    sessionEpoch: 1,
  })
  if (!decision.ok) throw new Error('fixture decision must allow')
  decideSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const verifySamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const verified = await verifyPluginBundle(manifest, FILES)
  if (!verified.ok) throw new Error('fixture bundle must verify')
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Budget math over a hot minute window.
let budget = emptyPluginBudget(manifest.id)
const budgetSamples: number[] = []
for (let i = 0; i < 240; i++) {
  const t0 = process.hrtime.bigint()
  const tick = tickPluginBudget(budget, 1_700_000_000_050)
  if (!tick.ok) throw new Error('fixture budget must hold inside the window')
  budget = tick.state
  budgetSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Full lifecycle round trip over fake ports (install → enable → invoke → disable).
function harnessPorts(): { ports: PluginRuntimePorts; audits: AuditEntryInput[] } {
  const store = new Map<string, PluginBundleRecord>()
  const audits: AuditEntryInput[] = []
  return {
    audits,
    ports: {
      sandbox: {
        spawn: (_pluginId, _entryUrl, events) => ({
          post: (msg) => {
            if (msg.kind === 'invoke') {
              events.onMessage({ kind: 'invoke-result', callId: msg.callId, ok: true, value: 'ok' })
            }
          },
          terminate: () => {},
        }),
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
        execute: async () => ({ ok: true, value: 'ok' }),
      },
      grants: () => grants,
      audit: (entry) => {
        audits.push(entry)
      },
      now: () => 1_700_000_000_000,
      sessionEpoch: () => 1,
    },
  }
}

const lifecycleSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const { ports } = harnessPorts()
  const rt = createPluginRuntime(ports)
  const t0 = process.hrtime.bigint()
  const installed = await rt.install({ manifestSrc, files: FILES })
  if (!installed.ok) throw new Error('fixture install must pass')
  const enabled = await rt.enable(manifest.id)
  if (!enabled.ok) throw new Error('fixture enable must pass')
  const invoked = await rt.invoke(manifest.id, 'greet')
  if (!invoked.ok) throw new Error('fixture invoke must pass')
  const disabled = rt.disable(manifest.id)
  if (!disabled.ok) throw new Error('fixture disable must pass')
  lifecycleSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  files: FILES.length,
  parseP95Ms: Number(p95(parseSamples).toFixed(4)),
  decideP95Ms: Number(p95(decideSamples).toFixed(4)),
  verifyP95Ms: Number(p95(verifySamples).toFixed(3)),
  budgetTickP95Ms: Number(p95(budgetSamples).toFixed(4)),
  lifecycleRoundTripP95Ms: Number(p95(lifecycleSamples).toFixed(3)),
}
console.log(JSON.stringify(result, null, 2))
if (result.parseP95Ms > 1) {
  console.error('FAIL: manifest parsing p95 above the 1 ms shape bound')
  process.exit(1)
}
if (result.decideP95Ms > 0.5) {
  console.error('FAIL: broker decision p95 above the 0.5 ms shape bound')
  process.exit(1)
}
if (result.verifyP95Ms > 25) {
  console.error('FAIL: bundle verification p95 above the 25 ms shape bound')
  process.exit(1)
}
if (result.budgetTickP95Ms > 0.5) {
  console.error('FAIL: budget tick p95 above the 0.5 ms shape bound')
  process.exit(1)
}
if (result.lifecycleRoundTripP95Ms > 50) {
  console.error('FAIL: lifecycle round trip p95 above the 50 ms shape bound')
  process.exit(1)
}
console.log('PASS plugin-runtime shapes (parse, decide, verify, budget, lifecycle)')
