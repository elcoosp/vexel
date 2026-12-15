/**
 * M143 example — the plugin dev kit without a browser.
 *
 * Walks the author workflow the plan scopes ("Provide create-vexel-plugin,
 * a dev server with hot reload inside the browser, and a test harness with
 * host mocks and fixtures."):
 *
 *   1. "Scaffolder with TypeScript templates and CI config." — one call
 *      emits the whole unpacked project; the generated manifest parses
 *      through the M141 fail-closed parser and the sample bundle installs
 *      through the REAL runtime with no other tool involved (the headless
 *      proxy for "New plugin running in < 5 minutes in usability test.").
 *   2. "Dev mode loading unpacked plugins with source maps and live
 *      reload." — the dev session is an explicit per-session decision; it
 *      carries the banner ("explicit dev-mode banner and per-session
 *      enabling"), auto-grants NOTHING, and the live reload swaps changed
 *      bytes while keeping the previous session when the next manifest
 *      does not parse.
 *   3. "Hot reload < 1 s." — the measured pipeline, against
 *      PLUGIN_HOT_RELOAD_BUDGET_MS.
 *   4. "Lint rules for permissions least-privilege." — unused-permission,
 *      undeclared-usage and network-fetch-unjustified findings.
 *   5. "Packaging and signing commands." — the packaged bundle verifies
 *      through the M141 verifier ("Packaging produces verifiable
 *      bundles."), and the release signature round-trips with key
 *      rotation.
 *   6. The M143 harness ("Test utilities simulating composer, threads and
 *      workspace.") — the simulated page serves the capability port while
 *      grants, budgets and audits stay the real runtime.
 *
 * Run: node examples/plugin-kit.mts
 */
import {
  createPluginRuntime,
  type AuditEntryInput,
  type PluginBundleRecord,
  type PluginRuntimePorts,
} from '../packages/core/src/plugin-runtime.ts'
import {
  applyPluginDevReload,
  lintPluginPermissions,
  packagePluginBundle,
  planPluginDevSession,
  PLUGIN_DEV_BANNER,
  PLUGIN_HOT_RELOAD_BUDGET_MS,
  scaffoldPluginProject,
  signPluginRelease,
  verifyPluginRelease,
} from '../packages/core/src/plugin-kit.ts'
import { createPluginTestHarness, createSimulatedPage } from '../packages/plugin-api/src/index.ts'

// --- the production runtime the kit drives (ports over maps) ---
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
// When the harness section attaches a simulated page, the capability
// port serves the page state (the same wiring the harness test uses).
let harnessPage: ReturnType<typeof createSimulatedPage> | null = null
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
    execute: async (pluginId, capability, payload) => {
      if (harnessPage !== null) return harnessPage.execute(pluginId, capability, payload)
      if (capability === 'composer.insert') return { ok: true, value: 'inserted' }
      if (capability === 'notify') return { ok: true, value: 'notified' }
      return { ok: true, value: (payload as { text?: string } | null)?.text ?? null }
    },
  },
  grants: (id) => grants.get(id) ?? null,
  audit: (entry) => {
    audits.push(entry)
  },
  now: () => 1_700_000_000_000,
  sessionEpoch: () => 1,
}

console.log('1. scaffold — TypeScript template, CI config, reviewed manifest')
const scaffold = await scaffoldPluginProject({ id: 'notes-sync', name: 'Notes Sync' })
if (!scaffold.ok) throw new Error('scaffold failed: ' + scaffold.reason)
console.log('   project files:', scaffold.project.map((f) => f.path).join(', '))
console.log(
  '   permissions:',
  JSON.stringify(scaffold.manifest.permissions),
  '(least privilege by default)'
)

console.log('2. the scaffold installs through the REAL runtime')
const runtime = createPluginRuntime(ports)
const manifestSrc = scaffold.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? ''
const install = await runtime.install({ manifestSrc, files: scaffold.bundle })
if (!install.ok) throw new Error('install failed: ' + install.reason)
const enable = await runtime.enable('notes-sync')
if (!enable.ok) throw new Error('enable failed: ' + enable.reason)
console.log(
  '   state:',
  runtime
    .plugins()
    .map((p) => p.id + '=' + p.state)
    .join(', ')
)

console.log('3. dev mode — per-session enabling, banner, no auto grants')
const devOff = planPluginDevSession({
  manifestSrc,
  files: scaffold.project,
  devModeEnabled: false,
  now: 1_700_000_000_000,
})
console.log('   without the flag:', devOff.ok ? 'session' : devOff.reason)
const devOn = planPluginDevSession({
  manifestSrc,
  files: scaffold.project,
  devModeEnabled: true,
  now: 1_700_000_000_000,
})
if (!devOn.ok) throw new Error('dev session failed: ' + devOn.reason)
console.log('   banner:', JSON.stringify(devOn.session.banner.slice(0, 40) + '…'))
console.log('   banner is the exported constant:', devOn.session.banner === PLUGIN_DEV_BANNER)
console.log('   auto grants:', JSON.stringify(devOn.session.autoGrantedCapabilities))

console.log('4. live reload — changed bytes swap the session; broken manifests keep the old one')
const edited = scaffold.project.map((f) =>
  f.path === 'plugin/entry.js' ? { path: f.path, bytes: f.bytes + '\n// dev edit\n' } : { ...f }
)
const reload = applyPluginDevReload({
  session: devOn.session,
  files: edited,
  now: 1_700_000_000_001,
})
if (!reload.ok) throw new Error('reload failed: ' + reload.reason)
console.log('   reload:', reload.reload, '· changed:', reload.changedPaths.join(', '))
const broken = edited.map((f) =>
  f.path === 'vexel-plugin.json'
    ? { path: f.path, bytes: f.bytes.replace('"version": "1.0.0"', '"version": "oops"') }
    : { ...f }
)
const refused = applyPluginDevReload({
  session: reload.session,
  files: broken,
  now: 1_700_000_000_002,
})
console.log(
  '   broken manifest →',
  refused.ok ? 'swapped' : refused.reason + ' (previous session kept)'
)
console.log('   budget:', PLUGIN_HOT_RELOAD_BUDGET_MS, 'ms (M143: "Hot reload < 1 s.")')

console.log('5. least-privilege lint over a working manifest')
const working = {
  ...scaffold.manifest,
  permissions: ['composer.read', 'code.read', 'notify', 'network.fetch'],
  contributions: {
    commands: [{ id: 'greet', title: 'Greet' }],
    blockActions: [{ id: 'summarize', title: 'Summarize' }],
  },
}
const lint = lintPluginPermissions({
  manifest: working,
  usage: ['composer.read', 'code.read'],
})
console.log(
  '   findings:',
  lint.findings.map((f) => f.rule + '/' + f.capability + '/' + f.severity).join(', ')
)

console.log('6. packaging produces verifiable bundles')
const packaged = await packagePluginBundle({ manifestSrc, files: scaffold.bundle })
if (!packaged.ok) throw new Error('package failed: ' + packaged.reason)
console.log('   integrity:', packaged.manifest.integrity.bundleHash.slice(0, 16) + '…')

console.log('7. release signing with key rotation')
const material = new TextEncoder().encode('release-signing-material')
const release = await signPluginRelease({
  manifestSrc: packaged.manifestSrc,
  files: packaged.files,
  keyId: 'kit-2027',
  material,
})
const verdict = await verifyPluginRelease({
  release,
  keys: [{ keyId: 'kit-2027', material }],
  manifestSrc: packaged.manifestSrc,
  files: packaged.files,
})
console.log('   verify:', verdict.ok ? 'ok (key ' + verdict.keyId + ')' : verdict.reason)

console.log('8. the test harness — simulated composer, threads and workspace')
const page = createSimulatedPage({
  composerText: 'Explain this diff',
  selection: 'Explain this diff',
  blocks: [{ path: 'src/index.ts', language: 'ts', content: 'export const one = 1\n' }],
  workspaceFiles: [{ path: 'README.md', content: '# Fixture workspace' }],
})
// One harness per (runtime, pluginId): the harness fixture gets its own
// runtime over the same ports shape.
const harnessRuntime = createPluginRuntime(ports)
harnessPage = page
const harness = await createPluginTestHarness(harnessRuntime, 'notes-sync', {
  page,
  grants,
  audits,
})
const harnessInstall = await harness.install()
if (!harnessInstall.ok) throw new Error('harness install failed: ' + harnessInstall.reason)
const harnessEnable = await harness.enable()
if (!harnessEnable.ok) throw new Error('harness enable failed: ' + harnessEnable.reason)
harness.grantAll()
await harness.api.composer.insertText('\nplease')
console.log('   composer text:', JSON.stringify(page.composer.text))
const blocks = await harness.api.code.readBlocks()
console.log('   thread blocks:', blocks.length, '· first path:', blocks[0]?.path)
console.log(
  '   notifications recorded:',
  page.notifications.length,
  '· fetches:',
  page.fetches.length
)
harness.assertNoDrift()
console.log('   drift: none')

runtime.dispose()
harnessRuntime.dispose()
console.log('done — the kit path is scaffold → dev session → reload → lint → package → sign.')
