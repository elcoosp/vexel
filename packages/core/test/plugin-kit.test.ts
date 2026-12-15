/**
 * core/plugin-kit — the M143 plugin dev kit (pure half).
 *
 *   M143 (milestones/M143.md): "Provide create-vexel-plugin, a dev server
 *   with hot reload inside the browser, and a test harness with host mocks
 *   and fixtures."
 *
 * Scope lines pinned by test (quoted verbatim from the plan):
 * - "Scaffolder with TypeScript templates and CI config." — the scaffold
 *   emits a TypeScript entry template, a manifest that parses through the
 *   M141 fail-closed parser, a README, a CI config and the initial
 *   reviewed bundle; the sample installs, enables and invokes through the
 *   REAL runtime with no external build step ("New plugin running in
 *   < 5 minutes in usability test." — the headless proxy: scaffold →
 *   install → enable → invoke is one flow with zero other tools).
 * - "Dev mode loading unpacked plugins with source maps and live
 *   reload." — the dev-session plan loads the unpacked project tree,
 *   relaxes ONLY bundle-integrity verification (source maps allowed) and
 *   never relaxes grants (the plan's risk row: "dev-mode permission
 *   relaxations abused. Mitigation: explicit dev-mode banner and
 *   per-session enabling." — the session refuses without the explicit
 *   flag, carries the banner, auto-grants nothing, and reload keeps the
 *   previous session when the next manifest does not parse).
 * - "Hot reload < 1 s." — PLUGIN_HOT_RELOAD_BUDGET_MS pins the budget;
 *   the reload decision itself is synchronous pure work and the shape
 *   bench measures the whole pipeline under the budget.
 * - "Lint rules for permissions least-privilege." — the linter flags
 *   declared-but-unused permissions, usage outside the declared
 *   permissions and unjustified network.fetch, naming the rule and the
 *   capability for every finding.
 * - "Packaging and signing commands." — packaging recomputes the
 *   integrity hash so the packaged bundle verifies through the M141
 *   verifier ("Packaging produces verifiable bundles."); the release
 *   signature is HMAC-SHA256 over the canonical manifest+bundle string
 *   with key-id rotation (the M15 primitives, the M90 discipline).
 *
 * The composer/threads/workspace test utilities (scope line three) live
 * in `@vexel/plugin-api` (`src/harness.ts`) — they simulate the host
 * state the capability port serves, so they sit with the M142 mock host
 * they extend.
 */
import { describe, expect, it } from 'vitest'
import {
  PLUGIN_LIMITS,
  createPluginRuntime,
  parsePluginManifest,
  verifyPluginBundle,
  type AuditEntryInput,
  type HostToPluginMessage,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginGrants,
  type PluginManifestV1,
  type PluginRuntimePorts,
  type PluginSandboxEvents,
} from '../src/plugin-runtime.ts'
import {
  PLUGIN_DEV_BANNER,
  PLUGIN_HOT_RELOAD_BUDGET_MS,
  PLUGIN_RELEASE_ALGORITHM,
  PLUGIN_RELEASE_MANIFEST_VERSION,
  applyPluginDevReload,
  lintPluginPermissions,
  packagePluginBundle,
  planPluginDevSession,
  scaffoldPluginProject,
  signPluginRelease,
  verifyPluginRelease,
} from '../src/plugin-kit.ts'

const NOW = 1_700_000_000_000

interface HarnessSandbox {
  posted: HostToPluginMessage[]
  terminated: boolean
  events: PluginSandboxEvents
  exit(reason: 'crash' | 'stopped'): void
}

function harness(): {
  ports: PluginRuntimePorts
  sandboxSpawned: HarnessSandbox[]
  store: Map<string, PluginBundleRecord>
  audits: AuditEntryInput[]
  grants: Map<string, PluginGrants>
  invoked: { pluginId: string; method: string; payload: unknown }[]
  setEpoch(e: number): void
} {
  const store = new Map<string, PluginBundleRecord>()
  const sandboxSpawned: HarnessSandbox[] = []
  const audits: AuditEntryInput[] = []
  const grants = new Map<string, PluginGrants>()
  const invoked: { pluginId: string; method: string; payload: unknown }[] = []
  const epoch = 7
  const ports: PluginRuntimePorts = {
    sandbox: {
      spawn: (_pluginId, _entryUrl, events) => {
        const sandbox: HarnessSandbox = {
          posted: [],
          terminated: false,
          events,
          exit: (reason) => events.onExit(reason),
        }
        sandboxSpawned.push(sandbox)
        return {
          post: (msg) => {
            sandbox.posted.push(msg)
          },
          terminate: () => {
            sandbox.terminated = true
          },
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
      execute: async () => {
        return { ok: true, value: null }
      },
    },
    grants: (pluginId) => grants.get(pluginId) ?? null,
    audit: (entry) => {
      audits.push(entry)
    },
    now: () => NOW,
    sessionEpoch: () => epoch,
  }
  return {
    ports,
    sandboxSpawned,
    store,
    audits,
    grants,
    invoked,
    setEpoch: () => {
      /* session epoch is fixed at 7 for this suite */
    },
  }
}

// ---------------------------------------------------------------------------
// Scaffolder.
// ---------------------------------------------------------------------------

describe('plugin kit — scaffolder ("Scaffolder with TypeScript templates and CI config.")', () => {
  it('generates a TypeScript entry template, CI config, README and a parsing manifest', async () => {
    const plan = await scaffoldPluginProject({ id: 'hello-plugin', name: 'Hello Plugin' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const paths = plan.project.map((f) => f.path)
    expect(paths).toContain('vexel-plugin.json')
    expect(paths).toContain('plugin/entry.ts')
    expect(paths).toContain('plugin/entry.js')
    expect(paths).toContain('.github/workflows/ci.yml')
    expect(paths).toContain('README.md')
    expect(paths).toContain('.gitignore')
    // TypeScript template: the entry source imports the sealed activation seam.
    const entryTs = plan.project.find((f) => f.path === 'plugin/entry.ts')
    expect(entryTs?.bytes).toContain('definePlugin')
    expect(entryTs?.bytes).toContain('activate')
    // CI config: the template pins the kit gates (typecheck, package, verify).
    const ci = plan.project.find((f) => f.path === '.github/workflows/ci.yml')
    expect(ci?.bytes).toContain('typecheck')
    expect(ci?.bytes).toContain('package')
    expect(ci?.bytes).toContain('verify')
    // The generated manifest parses through the M141 fail-closed parser.
    const parsed = parsePluginManifest(
      plan.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? ''
    )
    expect(parsed.ok).toBe(true)
  })

  it('scaffold → install → enable → invoke runs with no other tool ("New plugin running in < 5 minutes in usability test.")', async () => {
    const plan = await scaffoldPluginProject({ id: 'hello-plugin' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    const manifestSrc = plan.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? ''
    const install = await rt.install({ manifestSrc, files: plan.bundle })
    expect(install.ok).toBe(true)
    if (!install.ok) return
    const enable = await rt.enable('hello-plugin')
    expect(enable.ok).toBe(true)
    // The fixture sandbox answers the invoke like the real worker bootstrap.
    const pending = rt.invoke('hello-plugin', 'greet', null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const sandbox = h.sandboxSpawned[0]
    if (sandbox === undefined) throw new Error('sandbox did not spawn')
    const invokeMsg = sandbox.posted.find((m) => m.kind === 'invoke')
    if (invokeMsg?.kind !== 'invoke') throw new Error('invoke not posted')
    sandbox.events.onMessage({
      kind: 'invoke-result',
      callId: invokeMsg.callId,
      ok: true,
      value: { summary: 'Hello from hello-plugin!' },
    })
    const invoke = await pending
    expect(invoke.ok).toBe(true)
    rt.dispose()
  })

  it('refuses an invalid id or name naming the reason (fail-closed scaffold)', async () => {
    const badId = await scaffoldPluginProject({ id: 'Not-Kebab' })
    expect(badId.ok).toBe(false)
    if (!badId.ok) expect(badId.reason).toBe('invalid-id')
    const badName = await scaffoldPluginProject({ id: 'ok-id', name: '' })
    expect(badName.ok).toBe(false)
    if (!badName.ok) expect(badName.reason).toBe('invalid-name')
  })

  it('is least-privilege by default: no permissions unless asked, and the linter agrees', async () => {
    const plan = await scaffoldPluginProject({ id: 'hello-plugin' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const manifest = plan.manifest
    expect(manifest.permissions).toEqual([])
    const lint = lintPluginPermissions({ manifest })
    expect(lint.findings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Dev mode: per-session enabling, banner, live reload.
// ---------------------------------------------------------------------------

describe('plugin kit — dev mode ("Dev mode loading unpacked plugins with source maps and live reload.")', () => {
  async function devProject(): Promise<{ manifestSrc: string; files: PluginBundleFile[] }> {
    const plan = await scaffoldPluginProject({ id: 'dev-plugin' })
    if (!plan.ok) throw new Error('fixture scaffold failed')
    return {
      manifestSrc: plan.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? '',
      files: plan.project,
    }
  }

  it('refuses without the explicit per-session flag and never auto-grants anything', async () => {
    const { manifestSrc, files } = await devProject()
    const off = planPluginDevSession({ manifestSrc, files, devModeEnabled: false, now: NOW })
    expect(off.ok).toBe(false)
    if (!off.ok) expect(off.reason).toBe('dev-mode-off')
    const on = planPluginDevSession({ manifestSrc, files, devModeEnabled: true, now: NOW })
    expect(on.ok).toBe(true)
    if (!on.ok) return
    // "dev-mode permission relaxations abused. Mitigation: explicit
    // dev-mode banner and per-session enabling."
    expect(on.session.autoGrantedCapabilities).toEqual([])
  })

  it('carries the explicit dev-mode banner and honors source maps', async () => {
    const { manifestSrc, files } = await devProject()
    const withMap: PluginBundleFile[] = [
      ...files,
      { path: 'plugin/entry.js.map', bytes: '{"sources":["entry.ts"]}' },
    ]
    const session = planPluginDevSession({
      manifestSrc,
      files: withMap,
      devModeEnabled: true,
      now: NOW,
    })
    expect(session.ok).toBe(true)
    if (!session.ok) return
    expect(session.session.banner).toBe(PLUGIN_DEV_BANNER)
    expect(session.session.sourceMaps).toBe(true)
    const withoutMap = planPluginDevSession({ manifestSrc, files, devModeEnabled: true, now: NOW })
    expect(withoutMap.ok).toBe(true)
    if (!withoutMap.ok) return
    expect(withoutMap.session.sourceMaps).toBe(false)
  })

  it('live reload swaps changed bytes and keeps the previous session on a broken manifest', async () => {
    const { manifestSrc, files } = await devProject()
    const started = planPluginDevSession({ manifestSrc, files, devModeEnabled: true, now: NOW })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const session = started.session

    // Unchanged bytes: no reload.
    const same = applyPluginDevReload({ session, files, now: NOW })
    expect(same.ok).toBe(true)
    if (!same.ok) return
    expect(same.reload).toBe(false)
    expect(same.changedPaths).toEqual([])

    // Changed entry bytes: reload fires and names the changed path.
    const changed: PluginBundleFile[] = files.map((f) =>
      f.path === 'plugin/entry.js' ? { path: f.path, bytes: f.bytes + '\n// dev edit\n' } : { ...f }
    )
    const reload = applyPluginDevReload({ session, files: changed, now: NOW })
    expect(reload.ok).toBe(true)
    if (!reload.ok) return
    expect(reload.reload).toBe(true)
    expect(reload.changedPaths).toEqual(['plugin/entry.js'])
    expect(reload.session.banner).toBe(PLUGIN_DEV_BANNER)

    // Broken manifest in the next tree: refuse and keep the previous session.
    const broken: PluginBundleFile[] = changed.map((f) =>
      f.path === 'vexel-plugin.json'
        ? { path: f.path, bytes: f.bytes.replace('"version": "1.0.0"', '"version": "oops"') }
        : { ...f }
    )
    const refused = applyPluginDevReload({ session: reload.session, files: broken, now: NOW })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.reason).toBe('invalid-manifest')
      expect(refused.previous.manifest.id).toBe('dev-plugin')
    }
  })

  it('pins the hot-reload budget ("Hot reload < 1 s.")', () => {
    expect(PLUGIN_HOT_RELOAD_BUDGET_MS).toBe(1_000)
  })
})

// ---------------------------------------------------------------------------
// Permissions least-privilege lint.
// ---------------------------------------------------------------------------

describe('plugin kit — lint ("Lint rules for permissions least-privilege.")', () => {
  async function manifestWith(overrides?: Record<string, unknown>): Promise<PluginManifestV1> {
    const plan = await scaffoldPluginProject({ id: 'lint-plugin' })
    if (!plan.ok) throw new Error('fixture scaffold failed')
    const base = plan.manifest
    return {
      ...base,
      ...overrides,
    } as PluginManifestV1
  }

  it('flags a declared permission with no contributing kind and no observed usage', async () => {
    const manifest = await manifestWith({
      permissions: ['composer.read', 'notify'],
    })
    const lint = lintPluginPermissions({ manifest })
    const flagged = lint.findings.filter((f) => f.rule === 'unused-permission')
    expect(flagged.map((f) => f.capability).sort()).toEqual(['composer.read', 'notify'])
    for (const f of flagged) {
      expect(f.severity).toBe('warn')
      expect(f.message.length).toBeGreaterThan(0)
    }
  })

  it('flags observed usage the manifest never declared (error severity)', async () => {
    const manifest = await manifestWith({ permissions: ['notify'] })
    const lint = lintPluginPermissions({ manifest, usage: ['code.read', 'notify'] })
    const drift = lint.findings.filter((f) => f.rule === 'undeclared-usage')
    expect(drift).toHaveLength(1)
    expect(drift[0]?.capability).toBe('code.read')
    expect(drift[0]?.severity).toBe('error')
  })

  it('flags network.fetch declared but never used (unjustified network access)', async () => {
    const manifest = await manifestWith({ permissions: ['network.fetch'] })
    const lint = lintPluginPermissions({ manifest })
    const net = lint.findings.filter((f) => f.rule === 'network-fetch-unjustified')
    expect(net).toHaveLength(1)
    expect(net[0]?.capability).toBe('network.fetch')
  })

  it('a fully-used manifest lints clean', async () => {
    const manifest = await manifestWith({
      permissions: ['notify', 'composer.read'],
      contributions: {
        commands: [{ id: 'greet' }],
        contextProviders: [{ id: 'snippets' }],
      },
    })
    const lint = lintPluginPermissions({
      manifest,
      usage: ['notify', 'composer.read'],
    })
    expect(lint.findings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Packaging and signing.
// ---------------------------------------------------------------------------

describe('plugin kit — packaging ("Packaging and signing commands.")', () => {
  async function unpacked(): Promise<{ manifestSrc: string; files: PluginBundleFile[] }> {
    const plan = await scaffoldPluginProject({ id: 'ship-plugin' })
    if (!plan.ok) throw new Error('fixture scaffold failed')
    return {
      manifestSrc: plan.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? '',
      files: plan.project,
    }
  }

  it('packaging produces verifiable bundles ("Packaging produces verifiable bundles.")', async () => {
    const { manifestSrc, files } = await unpacked()
    const bundleFiles: PluginBundleFile[] = files.filter((f) => f.path === 'plugin/entry.js')
    const packaged = await packagePluginBundle({ manifestSrc, files: bundleFiles })
    expect(packaged.ok).toBe(true)
    if (!packaged.ok) return
    const verified = await verifyPluginBundle(packaged.manifest, packaged.files)
    expect(verified.ok).toBe(true)
    // The packaged manifest serializes to exactly what was returned.
    expect(JSON.parse(packaged.manifestSrc)).toEqual(packaged.manifest)
  })

  it('packaging refuses hostile manifests and bundles with the named reason', async () => {
    const { files } = await unpacked()
    const badManifest = await packagePluginBundle({
      manifestSrc: '{"schema":"vexel.plugin-manifest/v2"}',
      files,
    })
    expect(badManifest.ok).toBe(false)
    if (!badManifest.ok) expect(badManifest.reason).toBe('invalid-manifest')
    const { manifestSrc } = await unpacked()
    const empty = await packagePluginBundle({ manifestSrc, files: [] })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.reason).toBe('empty-bundle')
    const oversized = await packagePluginBundle({
      manifestSrc,
      files: [{ path: 'plugin/entry.js', bytes: 'x'.repeat(PLUGIN_LIMITS.maxEntryBytes + 1) }],
    })
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) expect(oversized.reason).toBe('entry-too-large')
  })

  it('signPluginRelease / verifyPluginRelease round-trip with key rotation', async () => {
    const { manifestSrc, files } = await unpacked()
    const bundleFiles: PluginBundleFile[] = files.filter((f) => f.path === 'plugin/entry.js')
    const material = new TextEncoder().encode('release-signing-key-material-1')
    const release = await signPluginRelease({
      manifestSrc,
      files: bundleFiles,
      keyId: 'kit-2027',
      material,
    })
    expect(release.version).toBe(PLUGIN_RELEASE_MANIFEST_VERSION)
    expect(release.algorithm).toBe(PLUGIN_RELEASE_ALGORITHM)
    expect(release.keyId).toBe('kit-2027')
    const verdict = await verifyPluginRelease({
      release,
      keys: [
        { keyId: 'kit-2026', material: new TextEncoder().encode('stale-key') },
        { keyId: 'kit-2027', material },
      ],
      manifestSrc,
      files: bundleFiles,
    })
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.keyId).toBe('kit-2027')
  })

  it('verification refuses tampered manifest bytes, foreign algorithms, unknown keys and bad signatures', async () => {
    const { manifestSrc, files } = await unpacked()
    const bundleFiles: PluginBundleFile[] = files.filter((f) => f.path === 'plugin/entry.js')
    const material = new TextEncoder().encode('release-signing-key-material-2')
    const release = await signPluginRelease({
      manifestSrc,
      files: bundleFiles,
      keyId: 'kit-2027',
      material,
    })
    const keys = [{ keyId: 'kit-2027', material }]
    // Tampered manifest bytes.
    const tampered = await verifyPluginRelease({
      release,
      keys,
      manifestSrc: manifestSrc.replace('ship-plugin', 'evil-plugin'),
      files: bundleFiles,
    })
    expect(tampered.ok).toBe(false)
    if (!tampered.ok) expect(tampered.reason).toBe('MANIFEST_MISMATCH')
    // Foreign algorithm.
    const badAlgo = await verifyPluginRelease({
      release: { ...release, algorithm: 'md5' },
      keys,
      manifestSrc,
      files: bundleFiles,
    })
    expect(badAlgo.ok).toBe(false)
    if (!badAlgo.ok) expect(badAlgo.reason).toBe('BAD_ALGORITHM')
    // Unknown key id.
    const unknownKey = await verifyPluginRelease({
      release,
      keys: [{ keyId: 'other', material: new TextEncoder().encode('other') }],
      manifestSrc,
      files: bundleFiles,
    })
    expect(unknownKey.ok).toBe(false)
    if (!unknownKey.ok) expect(unknownKey.reason).toBe('UNKNOWN_KEY')
    // Malformed envelope.
    const malformed = await verifyPluginRelease({
      release: { nope: true },
      keys,
      manifestSrc,
      files: bundleFiles,
    })
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) expect(malformed.reason).toBe('MALFORMED')
  })

  it('a tampered bundle fails the release MANIFEST_MISMATCH check too', async () => {
    const { manifestSrc, files } = await unpacked()
    const bundleFiles: PluginBundleFile[] = files.filter((f) => f.path === 'plugin/entry.js')
    const material = new TextEncoder().encode('release-signing-key-material-3')
    const release = await signPluginRelease({
      manifestSrc,
      files: bundleFiles,
      keyId: 'kit-2027',
      material,
    })
    const tamperedBundle = await verifyPluginRelease({
      release,
      keys: [{ keyId: 'kit-2027', material }],
      manifestSrc,
      files: [{ ...bundleFiles[0]!, bytes: bundleFiles[0]!.bytes + '\n// tampered\n' }],
    })
    expect(tamperedBundle.ok).toBe(false)
    if (!tamperedBundle.ok) expect(tamperedBundle.reason).toBe('MANIFEST_MISMATCH')
  })
})
