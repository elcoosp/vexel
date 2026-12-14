/**
 * core/plugin-runtime — the M141 sandboxed plugin runtime (pure half).
 *
 *   M141 (milestones/M141.md): "Design and build the plugin runtime:
 *   plugins run in isolated sandboxed iframes/Workers, communicate over a
 *   typed message channel, and receive only capabilities granted by the
 *   user."
 *
 * Acceptance criteria pinned by test (quoted verbatim from the plan):
 * - "A plugin cannot access page DOM, storage or network without grant." —
 *   the capability broker answers every call decision from ONE fail-closed
 *   table: unknown capability, not declared in the reviewed manifest, not
 *   granted by the user, expired session — each refusal names its reason,
 *   `network.fetch` is never granted by install, and host→plugin event
 *   delivery rides the same grant check.
 * - "Crashing or looping plugins are terminated without affecting the
 *   host." — crash isolation is per-plugin (a crash never touches sibling
 *   sandboxes), the message budget terminates a looping plugin inside its
 *   window, a pending call past the timeout is swept into a crash, and the
 *   restart budget auto-disables after PLUGIN_LIMITS.maxRestarts crashes.
 * - "Permissions are shown at install and enforced at call time." —
 *   planPluginInstallPrompt renders EVERY manifest permission with its
 *   summary plus the risk class, and the broker enforces the same
 *   vocabulary on every call.
 *
 * Scope lines pinned here (quoted verbatim):
 * - "Plugin manifest (vexel-plugin.json): id, version, permissions,
 *   contributions, min host version, integrity hash." — the fail-closed
 *   parser answers one violation per rule; unknown permissions and
 *   contribution kinds violate.
 * - "Capability broker enforcing grants and logging to the audit log." —
 *   every call (allowed and denied) emits one M75 audit input.
 * - "Lifecycle: install, enable, update, disable, crash isolation and
 *   resource limits." — the transition table refuses invalid moves and
 *   version downgrades.
 * - "Reviewed-bundle loading from extension storage with hash
 *   verification." — the canonical bundle hash is order-independent and
 *   the verification refuses mismatches, unsafe paths, a missing entry
 *   and oversized entries.
 */
import { describe, expect, it } from 'vitest'
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_CAPABILITY_SUMMARIES,
  PLUGIN_CONTRIBUTION_KINDS,
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  PLUGIN_LIMITS,
  bundleHash,
  createPluginRuntime,
  decidePluginCapability,
  emptyPluginBudget,
  isPluginToHostMessage,
  parsePluginManifest,
  planInstallPromptForBundle,
  planPluginInstallPrompt,
  pluginStorageWritePlan,
  tickPluginBudget,
  transitionPlugin,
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

const NOW = 1_700_000_000_000
const MINUTE = 60_000
const EPOCH = 7

/** Flush the microtask chains of in-flight async calls before asserting. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const BUNDLE_FILES: PluginBundleFile[] = [
  { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = () => ({})\n' },
  { path: 'plugin/lib.js', bytes: 'export const help = 1\n' },
]

/**
 * The fixture builder. `overrides` is deliberately loose — the violation
 * tests patch INVALID fields (a v2 schema, an unknown permission, an md5
 * algorithm) into an otherwise valid manifest, so the merged value is
 * cast back to the manifest type the parser will then refuse.
 */
async function validManifest(overrides?: Record<string, unknown>): Promise<PluginManifestV1> {
  const base = {
    schema: 'vexel.plugin-manifest/v1',
    id: 'greeting-pack',
    name: 'Greeting Pack',
    version: '1.0.0',
    minHostVersion: '1.0.0',
    permissions: ['composer.read', 'notify'],
    contributions: {
      commands: [{ id: 'greet', title: 'Insert a greeting' }],
    },
    integrity: { algorithm: 'sha256', bundleHash: await bundleHash(BUNDLE_FILES) },
  }
  return { ...base, ...overrides } as PluginManifestV1
}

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
  executed: { pluginId: string; capability: string; payload: unknown }[]
  setNow(t: number): void
  setEpoch(e: number): void
} {
  const store = new Map<string, PluginBundleRecord>()
  const sandboxSpawned: HarnessSandbox[] = []
  const audits: AuditEntryInput[] = []
  const grants = new Map<string, PluginGrants>()
  const executed: { pluginId: string; capability: string; payload: unknown }[] = []
  let now = NOW
  let epoch = EPOCH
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
      execute: async (pluginId, capability, payload) => {
        executed.push({ pluginId, capability, payload })
        return { ok: true, value: 'executed:' + capability }
      },
    },
    grants: (pluginId) => grants.get(pluginId) ?? null,
    audit: (entry) => {
      audits.push(entry)
    },
    now: () => now,
    sessionEpoch: () => epoch,
  }
  return {
    ports,
    sandboxSpawned,
    store,
    audits,
    grants,
    executed,
    setNow: (t) => {
      now = t
    },
    setEpoch: (e) => {
      epoch = e
    },
  }
}

async function installed(rt: ReturnType<typeof createPluginRuntime>, id: string): Promise<void> {
  const manifest = await validManifest({ id })
  const result = await rt.install({
    manifestSrc: JSON.stringify(manifest),
    files: BUNDLE_FILES.map((f) => ({ ...f })),
  })
  if (!result.ok) throw new Error('fixture install failed: ' + result.reason)
}

async function enabled(rt: ReturnType<typeof createPluginRuntime>, id: string): Promise<void> {
  const enable = await rt.enable(id)
  if (!enable.ok) throw new Error('fixture enable failed: ' + enable.reason)
}

describe('plugin manifest — vexel-plugin.json (fail-closed parser)', () => {
  it('parses a valid manifest round-trip', async () => {
    const manifest = await validManifest()
    const parsed = parsePluginManifest(JSON.stringify(manifest))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value).toEqual(manifest)
  })

  it('rejects invalid JSON and non-object roots with one named violation', () => {
    const badJson = parsePluginManifest('{nope')
    expect(badJson.ok).toBe(false)
    if (!badJson.ok) expect(badJson.violation.code).toBe('json')
    const badRoot = parsePluginManifest('[1,2]')
    expect(badRoot.ok).toBe(false)
    if (!badRoot.ok) expect(badRoot.violation.code).toBe('schema')
  })

  it('violates on schema drift, bad id, bad name, bad versions', async () => {
    const schemaDrift = parsePluginManifest(
      JSON.stringify(await validManifest({ schema: 'vexel.plugin-manifest/v2' }))
    )
    expect(schemaDrift.ok).toBe(false)
    if (!schemaDrift.ok) expect(schemaDrift.violation.code).toBe('schema')

    const badId = parsePluginManifest(JSON.stringify(await validManifest({ id: 'Bad_ID' })))
    expect(badId.ok).toBe(false)
    if (!badId.ok) expect(badId.violation.code).toBe('id')

    const longId = parsePluginManifest(JSON.stringify(await validManifest({ id: 'a'.repeat(65) })))
    expect(longId.ok).toBe(false)
    if (!longId.ok) expect(longId.violation.code).toBe('id')

    const badName = parsePluginManifest(JSON.stringify(await validManifest({ name: '' })))
    expect(badName.ok).toBe(false)
    if (!badName.ok) expect(badName.violation.code).toBe('name')

    const badVersion = parsePluginManifest(JSON.stringify(await validManifest({ version: '1.0' })))
    expect(badVersion.ok).toBe(false)
    if (!badVersion.ok) expect(badVersion.violation.code).toBe('version')

    const badMin = parsePluginManifest(
      JSON.stringify(await validManifest({ minHostVersion: 'abc' }))
    )
    expect(badMin.ok).toBe(false)
    if (!badMin.ok) expect(badMin.violation.code).toBe('min-host-version')
  })

  it('violates on unknown or duplicate permissions and unknown contribution kinds', async () => {
    const unknownCap = parsePluginManifest(
      JSON.stringify(await validManifest({ permissions: ['made.up'] }))
    )
    expect(unknownCap.ok).toBe(false)
    if (!unknownCap.ok) expect(unknownCap.violation.code).toBe('permissions')

    const duplicate = parsePluginManifest(
      JSON.stringify(await validManifest({ permissions: ['notify', 'notify'] }))
    )
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.violation.code).toBe('permissions')

    const unknownKind = parsePluginManifest(
      JSON.stringify(
        await validManifest({
          contributions: { widgets: [{ id: 'w' }] } as unknown as PluginManifestV1['contributions'],
        })
      )
    )
    expect(unknownKind.ok).toBe(false)
    if (!unknownKind.ok) expect(unknownKind.violation.code).toBe('contributions')
  })

  it('violates on malformed integrity blocks', async () => {
    const badAlgorithm = parsePluginManifest(
      JSON.stringify(
        await validManifest({
          integrity: { algorithm: 'md5', bundleHash: 'a'.repeat(64) },
        })
      )
    )
    expect(badAlgorithm.ok).toBe(false)
    if (!badAlgorithm.ok) expect(badAlgorithm.violation.code).toBe('integrity')

    const badHash = parsePluginManifest(
      JSON.stringify(
        await validManifest({
          integrity: { algorithm: 'sha256', bundleHash: 'nothex' },
        })
      )
    )
    expect(badHash.ok).toBe(false)
    if (!badHash.ok) expect(badHash.violation.code).toBe('integrity')
  })
})

describe('bundle integrity — reviewed-bundle hash verification', () => {
  it('hashes canonically: file order never changes the hash', async () => {
    const [a, b] = BUNDLE_FILES
    const h1 = await bundleHash([a!, b!])
    const h2 = await bundleHash([b!, a!])
    expect(h1).toBe(h2)
    expect(h1).toMatch(/^[0-9a-f]{64}$/)
  })

  it('accepts a consistent bundle and refuses a hash mismatch', async () => {
    const manifest = await validManifest()
    const ok = await verifyPluginBundle(manifest, BUNDLE_FILES)
    expect(ok.ok).toBe(true)

    const mismatch = await verifyPluginBundle(manifest, [
      { path: PLUGIN_ENTRY_PATH, bytes: 'tampered\n' },
    ])
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.rejection.code).toBe('hash-mismatch')
  })

  it('refuses path escapes, a missing entry, empty bundles and oversized entries', async () => {
    const manifest = await validManifest()

    const escape = await verifyPluginBundle(manifest, [
      { path: '../evil.js', bytes: 'x' },
      { path: PLUGIN_ENTRY_PATH, bytes: 'x' },
    ])
    expect(escape.ok).toBe(false)
    if (!escape.ok) expect(escape.rejection.code).toBe('path-unsafe')

    const absolute = await verifyPluginBundle(manifest, [
      { path: '/abs.js', bytes: 'x' },
      { path: PLUGIN_ENTRY_PATH, bytes: 'x' },
    ])
    expect(absolute.ok).toBe(false)
    if (!absolute.ok) expect(absolute.rejection.code).toBe('path-unsafe')

    const missingEntry = await verifyPluginBundle(manifest, [{ path: 'plugin/lib.js', bytes: 'x' }])
    expect(missingEntry.ok).toBe(false)
    if (!missingEntry.ok) expect(missingEntry.rejection.code).toBe('missing-entry')

    const empty = await verifyPluginBundle(manifest, [])
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.rejection.code).toBe('empty-bundle')

    const oversized = await verifyPluginBundle(manifest, [
      { path: PLUGIN_ENTRY_PATH, bytes: 'x'.repeat(PLUGIN_LIMITS.maxEntryBytes + 1) },
    ])
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) expect(oversized.rejection.code).toBe('entry-too-large')
  })
})

describe('capability broker — "A plugin cannot access page DOM, storage or network without grant."', () => {
  it('answers every call from one fail-closed decision table', async () => {
    const manifest = await validManifest({ permissions: ['composer.read', 'network.fetch'] })
    const grants: PluginGrants = {
      pluginId: manifest.id,
      capabilities: ['composer.read'],
      scope: 'session',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    }
    expect(
      decidePluginCapability({ manifest, grants, capability: 'made.up', sessionEpoch: EPOCH })
    ).toEqual({
      ok: false,
      reason: 'unknown-capability',
      capability: 'made.up',
    })
    expect(
      decidePluginCapability({ manifest, grants, capability: 'network.fetch', sessionEpoch: EPOCH })
    ).toEqual({ ok: false, reason: 'ungranted', capability: 'network.fetch' })
    expect(
      decidePluginCapability({
        manifest,
        grants: null,
        capability: 'composer.read',
        sessionEpoch: EPOCH,
      })
    ).toEqual({ ok: false, reason: 'ungranted', capability: 'composer.read' })
    expect(
      decidePluginCapability({
        manifest,
        grants,
        capability: 'selection.read',
        sessionEpoch: EPOCH,
      })
    ).toEqual({ ok: false, reason: 'undeclared', capability: 'selection.read' })
    expect(
      decidePluginCapability({ manifest, grants, capability: 'composer.read', sessionEpoch: EPOCH })
    ).toEqual({ ok: true, capability: 'composer.read' })
  })

  it('expires session grants when the host epoch moves; always grants survive', async () => {
    const manifest = await validManifest()
    const session: PluginGrants = {
      pluginId: manifest.id,
      capabilities: ['composer.read'],
      scope: 'session',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    }
    expect(
      decidePluginCapability({
        manifest,
        grants: session,
        capability: 'composer.read',
        sessionEpoch: EPOCH + 1,
      })
    ).toEqual({ ok: false, reason: 'session-expired', capability: 'composer.read' })

    const always: PluginGrants = { ...session, scope: 'always' }
    expect(
      decidePluginCapability({
        manifest,
        grants: always,
        capability: 'composer.read',
        sessionEpoch: EPOCH + 1,
      }).ok
    ).toBe(true)
  })

  it('install never grants: a freshly enabled plugin is denied every capability', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'greeting-pack')
    await enabled(rt, 'greeting-pack')
    const result = await rt.call('greeting-pack', 'notify')
    expect(result).toMatchObject({ ok: false, reason: 'ungranted' })
    expect(h.executed.length).toBe(0)
    expect(
      h.audits.some((a) => a.outcome === 'denied' && a.target === 'plugin:greeting-pack')
    ).toBe(true)
  })
})

describe('lifecycle — "Lifecycle: install, enable, update, disable, crash isolation and resource limits."', () => {
  it('walks install → enable → disable → uninstall and refuses invalid moves', async () => {
    expect(transitionPlugin('uninstalled', 'install')).toEqual({ ok: true, state: 'disabled' })
    expect(transitionPlugin('disabled', 'enable')).toEqual({ ok: true, state: 'enabled' })
    expect(transitionPlugin('enabled', 'disable')).toEqual({ ok: true, state: 'disabled' })
    expect(transitionPlugin('disabled', 'uninstall')).toEqual({ ok: true, state: 'uninstalled' })

    expect(transitionPlugin('enabled', 'enable')).toEqual({
      ok: false,
      reason: 'invalid-transition',
    })
    expect(transitionPlugin('uninstalled', 'enable')).toEqual({
      ok: false,
      reason: 'invalid-transition',
    })
    expect(transitionPlugin('disabled', 'crash')).toEqual({
      ok: false,
      reason: 'invalid-transition',
    })
  })

  it('refuses version downgrades on update', () => {
    expect(
      transitionPlugin('enabled', 'update', { newVersion: '0.9.0', previousVersion: '1.0.0' })
    ).toEqual({ ok: false, reason: 'downgrade-refused' })
    expect(
      transitionPlugin('enabled', 'update', { newVersion: '1.1.0', previousVersion: '1.0.0' })
    ).toEqual({ ok: true, state: 'disabled' })
  })

  it('crash isolation: a crashed plugin never affects its siblings', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await installed(rt, 'plugin-b')
    await enabled(rt, 'plugin-a')
    await enabled(rt, 'plugin-b')
    const spawnCountBefore = h.sandboxSpawned.length
    const sandboxA = h.sandboxSpawned[0]!
    const sandboxB = h.sandboxSpawned[1]!
    h.grants.set('plugin-b', {
      pluginId: 'plugin-b',
      capabilities: ['composer.read'],
      scope: 'always',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })

    sandboxA.exit('crash')

    // The supervisor respawns A inside its restart budget…
    expect(h.sandboxSpawned.length).toBeGreaterThan(spawnCountBefore)
    // …but B is untouched: same sandbox, still enabled, still callable.
    expect(sandboxB.terminated).toBe(false)
    expect(rt.plugins().find((p) => p.id === 'plugin-b')?.state).toBe('enabled')
    const result = await rt.call('plugin-b', 'composer.read')
    expect(result).toMatchObject({ ok: true, value: 'executed:composer.read' })
    void sandboxA
  })

  it('restart budget auto-disables a crashing plugin after maxRestarts', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')

    for (let i = 0; i < PLUGIN_LIMITS.maxRestarts; i++) {
      const sandbox = h.sandboxSpawned[h.sandboxSpawned.length - 1]!
      expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('enabled')
      sandbox.exit('crash')
      if (i < PLUGIN_LIMITS.maxRestarts - 1) {
        expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('enabled')
      }
    }
    expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('disabled')
    const spawnCountAfterBudget = h.sandboxSpawned.length
    h.sandboxSpawned[h.sandboxSpawned.length - 1]!.exit('crash')
    expect(h.sandboxSpawned.length).toBe(spawnCountAfterBudget)
    expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('disabled')
  })
})

describe('resource limits — crashing or looping plugins are terminated', () => {
  it('terminates a looping plugin that floods its message budget', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    const sandbox = h.sandboxSpawned[0]!

    for (let i = 0; i < PLUGIN_LIMITS.maxMessagesPerMinute; i++) {
      sandbox.events.onMessage({ kind: 'log', level: 'debug', message: 'tick ' + String(i) })
    }
    expect(sandbox.terminated).toBe(false)

    sandbox.events.onMessage({ kind: 'log', level: 'debug', message: 'over the line' })
    expect(sandbox.terminated).toBe(true)
    expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('crashed')
  })

  it('sweeps a pending invocation past the timeout into a crash and refuses the call', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    const sandbox = h.sandboxSpawned[0]!

    const pending = rt.invoke('plugin-a', 'greet')
    await flush()
    const invokeMsg = sandbox.posted.find((m) => m.kind === 'invoke')
    expect(invokeMsg).toMatchObject({ kind: 'invoke', method: 'greet' })

    h.setNow(NOW + PLUGIN_LIMITS.callTimeoutMs + 1)
    rt.sweep()

    expect(sandbox.terminated).toBe(true)
    expect(rt.plugins().find((p) => p.id === 'plugin-a')?.state).toBe('crashed')
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'timeout' })
  })

  it('refuses to invoke a method the manifest never declared', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    const result = await rt.invoke('plugin-a', 'made-up-method')
    expect(result).toMatchObject({ ok: false, reason: 'undeclared-method' })
    expect(
      h.audits.some((a) => a.action === 'invoke:made-up-method' && a.outcome === 'denied')
    ).toBe(true)
  })

  it('caps concurrent pending invocations per plugin', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')

    for (let i = 0; i < PLUGIN_LIMITS.maxPendingCalls; i++) {
      void rt.invoke('plugin-a', 'greet')
    }
    await flush()
    const over = await rt.invoke('plugin-a', 'greet')
    expect(over).toMatchObject({ ok: false, reason: 'too-many-pending' })
  })

  it('message-budget window resets after a minute; the pure tick table answers honestly', () => {
    let state = emptyPluginBudget('plugin-a')
    for (let i = 0; i < PLUGIN_LIMITS.maxMessagesPerMinute; i++) {
      const tick = tickPluginBudget(state, NOW)
      expect(tick.ok).toBe(true)
      if (tick.ok) state = tick.state
    }
    expect(tickPluginBudget(state, NOW + 1)).toMatchObject({ ok: false, reason: 'message-budget' })
    const nextWindow = tickPluginBudget(state, NOW + MINUTE + 1)
    expect(nextWindow.ok).toBe(true)
  })

  it('plans plugin-scoped storage writes against the storage budget', () => {
    const small = pluginStorageWritePlan(0, 'notes', 'tiny')
    expect(small.ok).toBe(true)

    const big = pluginStorageWritePlan(PLUGIN_LIMITS.maxStorageBytes - 2, 'notes', 'xx-blob')
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.reason).toBe('over-budget')
  })
})

describe('install prompt — "Permissions are shown at install and enforced at call time."', () => {
  it('renders every manifest permission with its summary and a risk class', async () => {
    const manifest = await validManifest()
    const prompt = planPluginInstallPrompt(manifest)
    expect(prompt.pluginId).toBe(manifest.id)
    expect(prompt.permissions.map((p) => p.capability)).toEqual(manifest.permissions)
    for (const permission of prompt.permissions) {
      expect(permission.summary).toBe(PLUGIN_CAPABILITY_SUMMARIES[permission.capability])
      expect(permission.summary.length).toBeGreaterThan(0)
    }
    expect(prompt.risk).toBe('low')
  })

  it('risky permission sets raise the risk class', async () => {
    const network = planPluginInstallPrompt(await validManifest({ permissions: ['network.fetch'] }))
    expect(network.risk).toBe('high')
    const storage = planPluginInstallPrompt(await validManifest({ permissions: ['storage.own'] }))
    expect(storage.risk).toBe('medium')
  })

  it('planInstallPromptForBundle parses + prompts in one step for the install surface', async () => {
    const manifest = await validManifest()
    const prompt = planInstallPromptForBundle(JSON.stringify(manifest))
    expect(prompt.ok).toBe(true)
    if (prompt.ok) expect(prompt.prompt.pluginId).toBe('greeting-pack')
    const bad = planInstallPromptForBundle('not json')
    expect(bad.ok).toBe(false)
  })
})

describe('typed message channel — plugins talk over validated messages only', () => {
  it('accepts the five plugin→host message shapes and rejects everything else', () => {
    expect(isPluginToHostMessage({ kind: 'ready', pluginId: 'p' })).toBe(true)
    expect(isPluginToHostMessage({ kind: 'call', callId: 'c1', capability: 'notify' })).toBe(true)
    expect(isPluginToHostMessage({ kind: 'invoke-result', callId: 'c1', ok: true, value: 1 })).toBe(
      true
    )
    expect(
      isPluginToHostMessage({ kind: 'invoke-result', callId: 'c1', ok: false, error: 'nope' })
    ).toBe(true)
    expect(isPluginToHostMessage({ kind: 'log', level: 'info', message: 'hi' })).toBe(true)
    expect(isPluginToHostMessage({ kind: 'error', message: 'boom' })).toBe(true)

    expect(isPluginToHostMessage({ kind: 'made-up' })).toBe(false)
    expect(isPluginToHostMessage({ kind: 'call' })).toBe(false)
    expect(isPluginToHostMessage({ kind: 'invoke-result', callId: 'c1', ok: 'yes' })).toBe(false)
    expect(isPluginToHostMessage({ kind: 'log', level: 'info', message: 'x'.repeat(4001) })).toBe(
      false
    )
    expect(isPluginToHostMessage(null)).toBe(false)
    expect(isPluginToHostMessage('call')).toBe(false)
  })

  it('serves capability requests from the sandbox and answers them on the channel', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    h.grants.set('plugin-a', {
      pluginId: 'plugin-a',
      capabilities: ['composer.read'],
      scope: 'always',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })
    const sandbox = h.sandboxSpawned[0]!

    const initMsg = sandbox.posted[0]!
    expect(initMsg.kind).toBe('init')
    expect(initMsg).toMatchObject({
      kind: 'init',
      pluginId: 'plugin-a',
      hostVersion: PLUGIN_HOST_VERSION,
    })

    sandbox.events.onMessage({
      kind: 'call',
      callId: 'p-1',
      capability: 'composer.read',
      payload: { part: 'composer' },
    })
    await flush()
    expect(h.executed).toEqual([
      { pluginId: 'plugin-a', capability: 'composer.read', payload: { part: 'composer' } },
    ])
    expect(sandbox.posted.some((m) => m.kind === 'call-result' && m.ok === true)).toBe(true)

    // An undeclared capability request is answered on the channel, never executed.
    sandbox.events.onMessage({ kind: 'call', callId: 'p-2', capability: 'selection.read' })
    await flush()
    const refused = sandbox.posted.find((m) => m.kind === 'call-result' && m.ok === false)
    expect(refused).toMatchObject({ kind: 'call-result', ok: false, error: 'undeclared' })
    expect(h.executed.length).toBe(1)
  })

  it('returns host invocations through the typed channel', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    const sandbox = h.sandboxSpawned[0]!

    const pending = rt.invoke('plugin-a', 'greet', { who: 'world' })
    await flush()
    const invokeMsg = sandbox.posted.find((m) => m.kind === 'invoke')
    expect(invokeMsg).toMatchObject({ kind: 'invoke', method: 'greet', payload: { who: 'world' } })
    if (invokeMsg?.kind !== 'invoke') throw new Error('unreachable')
    sandbox.events.onMessage({
      kind: 'invoke-result',
      callId: invokeMsg.callId,
      ok: true,
      value: { text: 'hello world' },
    })
    await expect(pending).resolves.toEqual({ ok: true, value: { text: 'hello world' } })
  })
})

describe('plugin runtime controller — end to end over ports', () => {
  it('install → enable → call → disable → uninstall over the fake sandbox and store', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)

    const install = await rt.install({
      manifestSrc: JSON.stringify(await validManifest()),
      files: BUNDLE_FILES.map((f) => ({ ...f })),
    })
    expect(install.ok).toBe(true)
    if (install.ok) expect(install.prompt.permissions.length).toBe(2)
    expect(h.store.has('greeting-pack')).toBe(true)
    expect(rt.plugins()).toEqual([{ id: 'greeting-pack', state: 'disabled', restarts: 0 }])

    await enabled(rt, 'greeting-pack')
    expect(h.sandboxSpawned.length).toBe(1)

    h.grants.set('greeting-pack', {
      pluginId: 'greeting-pack',
      capabilities: ['composer.read', 'notify'],
      scope: 'always',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })
    const sandbox = h.sandboxSpawned[0]!
    sandbox.events.onMessage({
      kind: 'call',
      callId: 'p-1',
      capability: 'notify',
      payload: { message: 'hi' },
    })
    await flush()
    expect(h.executed).toEqual([
      { pluginId: 'greeting-pack', capability: 'notify', payload: { message: 'hi' } },
    ])
    const answered = sandbox.posted.find((m) => m.kind === 'call-result' && m.ok === true)
    expect(answered).toBeDefined()

    expect(rt.disable('greeting-pack')).toEqual({ ok: true })
    expect(sandbox.terminated).toBe(true)
    expect(rt.plugins()[0]!.state).toBe('disabled')

    const uninstall = await rt.uninstall('greeting-pack')
    expect(uninstall).toEqual({ ok: true })
    expect(h.store.has('greeting-pack')).toBe(false)
    expect(rt.plugins()).toEqual([])
  })

  it('refuses calls for unknown, disabled and expired-session plugins with audits', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    expect(await rt.call('nope', 'notify')).toMatchObject({ ok: false, reason: 'not-installed' })

    await installed(rt, 'greeting-pack')
    expect(await rt.call('greeting-pack', 'notify')).toMatchObject({
      ok: false,
      reason: 'not-enabled',
    })

    await enabled(rt, 'greeting-pack')
    h.grants.set('greeting-pack', {
      pluginId: 'greeting-pack',
      capabilities: ['composer.read'],
      scope: 'session',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })
    h.setEpoch(EPOCH + 1)
    expect(await rt.call('greeting-pack', 'composer.read')).toMatchObject({
      ok: false,
      reason: 'session-expired',
    })
    const denied = h.audits.filter(
      (a) => a.outcome === 'denied' && a.target === 'plugin:greeting-pack'
    )
    expect(denied.length).toBeGreaterThanOrEqual(2)
    for (const entry of denied) {
      expect(entry.actor).toBe('extension')
      expect(entry.capability).toBe('plugin')
      expect(entry.target).toBe('plugin:greeting-pack')
    }
  })

  it('host→plugin events ride the same grant table', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'greeting-pack')
    await enabled(rt, 'greeting-pack')
    const sandbox = h.sandboxSpawned[0]!

    expect(rt.publish('greeting-pack', 'made-up-topic')).toMatchObject({
      ok: false,
      reason: 'unknown-topic',
    })
    expect(rt.publish('greeting-pack', 'composer.changed')).toMatchObject({
      ok: false,
      reason: 'ungranted',
    })

    h.grants.set('greeting-pack', {
      pluginId: 'greeting-pack',
      capabilities: ['composer.read'],
      scope: 'always',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })
    expect(rt.publish('greeting-pack', 'composer.changed', { text: 'x' })).toEqual({ ok: true })
    const eventMsg = sandbox.posted.find((m) => m.kind === 'event')
    expect(eventMsg).toMatchObject({ kind: 'event', topic: 'composer.changed' })
  })

  it('update swaps the reviewed bundle, terminates the old sandbox and re-disables', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'greeting-pack')
    await enabled(rt, 'greeting-pack')
    const oldSandbox = h.sandboxSpawned[0]!

    const updated = await validManifest({ id: 'greeting-pack', version: '1.1.0' })
    const update = await rt.update('greeting-pack', {
      manifestSrc: JSON.stringify(updated),
      files: BUNDLE_FILES.map((f) => ({ ...f })),
    })
    expect(update.ok).toBe(true)
    expect(oldSandbox.terminated).toBe(true)
    expect(rt.plugins()[0]!.state).toBe('disabled')
    expect(h.store.get('greeting-pack')?.manifest.version).toBe('1.1.0')
  })

  it('refuses installing a manifest the host is too old for', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    const manifest = await validManifest({ minHostVersion: '9.9.9' })
    const result = await rt.install({
      manifestSrc: JSON.stringify(manifest),
      files: BUNDLE_FILES.map((f) => ({ ...f })),
    })
    expect(result).toMatchObject({ ok: false, reason: 'host-unsupported' })
  })

  it('plugin-error messages crash exactly that plugin and reject its pending calls', async () => {
    const h = harness()
    const rt = createPluginRuntime(h.ports)
    await installed(rt, 'plugin-a')
    await enabled(rt, 'plugin-a')
    h.grants.set('plugin-a', {
      pluginId: 'plugin-a',
      capabilities: ['composer.read'],
      scope: 'always',
      sessionEpoch: EPOCH,
      grantedAt: NOW,
    })
    const sandbox = h.sandboxSpawned[0]!
    const pending = rt.invoke('plugin-a', 'greet')
    await flush()

    sandbox.events.onMessage({ kind: 'error', message: 'boom' })
    expect(sandbox.terminated).toBe(true)
    expect(rt.plugins()[0]!.state).toBe('crashed')
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'plugin-error' })
  })
})

describe('vocabulary sanity', () => {
  it('every capability carries install-prompt copy; contribution kinds match the M142 set', () => {
    expect(PLUGIN_CAPABILITIES.length).toBeGreaterThan(0)
    for (const capability of PLUGIN_CAPABILITIES) {
      expect(PLUGIN_CAPABILITY_SUMMARIES[capability].length).toBeGreaterThan(0)
    }
    expect([...PLUGIN_CONTRIBUTION_KINDS]).toEqual([
      'commands',
      'contextProviders',
      'blockActions',
      'panels',
      'settings',
      'skills',
    ])
  })
})
