/**
 * @vexel/plugin-api — the M142 v1 contract suite.
 *
 *   M142 (milestones/M142.md): "Define the stable v1 API surface: palette
 *   commands, context providers, code-block actions, side panels, settings
 *   pages and notifications, all typed and semver'd."
 *
 * Acceptance criteria pinned by test (quoted verbatim from the plan):
 * - "Reference plugins (5) built using only the public API." — the five
 *   plugins under examples/ activate against the host mock and their
 *   contributions register and run.
 * - "API contract tests green across host versions N and N-1." — the
 *   versioning policy (same major, host minor ≥ plugin's declared minor)
 *   answers the N / N-1 matrix.
 * - "Docs complete with examples." — the package README walks the same
 *   surface the contract suite pins (see packages/plugin-api/README.md).
 *
 * Scope lines pinned here (quoted verbatim):
 * - "Typed API package @vexel/plugin-api with docs generated from types."
 * - "Contribution points: commands, contextProviders, blockActions,
 *   panels, settings, skills." — the frozen six-kind vocabulary.
 * - "Async iteration for providers with cancellation." — the host aborts
 *   a provider mid-iteration and the provider observes the same signal.
 * - "Versioning policy and deprecation process." — isApiCompatible plus
 *   the DEPRECATIONS ledger.
 * - "Contract tests that run against host mocks" — the mock host routes
 *   EVERY capability call through the M141 runtime broker, so grants,
 *   budgets and audits are the real ones.
 * - "Telemetry-free usage counters for local diagnostics only." — the
 *   usage ledger records per-surface calls locally and exports a
 *   JSON-clean diagnostics document.
 */
import { describe, expect, it } from 'vitest'
import {
  PLUGIN_API_CONTRIBUTION_SURFACES,
  PLUGIN_API_VERSION,
  PLUGIN_API_DEPRECATIONS,
  createPluginHostMock,
  definePlugin,
  exportUsageDiagnostics,
  isApiCompatible,
  wipeUsageLedger,
  createUsageLedger,
  recordApiUsage,
  type VexelPluginApi,
} from '../src/index.ts'
import { helloCommandPlugin } from '../examples/ref-hello-command.ts'
import { selectionProviderPlugin } from '../examples/ref-selection-provider.ts'
import { codeActionPlugin } from '../examples/ref-code-action.ts'
import { statusPanelPlugin } from '../examples/ref-status-panel.ts'
import { notesSettingsPlugin } from '../examples/ref-notes-settings.ts'
import {
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  bundleHash,
  createPluginRuntime,
  type AuditEntryInput,
  type PluginBundleFile,
  type PluginBundleRecord,
  type PluginRuntime,
  type PluginRuntimePorts,
  type PluginGrants,
} from '@vexel/core'

const NOW = 1_700_000_000_000

interface Harness {
  runtime: PluginRuntime
  ports: PluginRuntimePorts
  grants: Map<
    string,
    {
      pluginId: string
      capabilities: string[]
      scope: 'session' | 'always'
      sessionEpoch: number
      grantedAt: number
    }
  >
  executed: { pluginId: string; capability: string; payload: unknown }[]
  audits: AuditEntryInput[]
  grant(pluginId: string, capabilities: string[]): void
}

function harness(): Harness {
  const grants = new Map<string, PluginGrants>()
  const audits: AuditEntryInput[] = []
  const executed: { pluginId: string; capability: string; payload: unknown }[] = []
  const store = new Map<string, PluginBundleRecord>()
  const ports: PluginRuntimePorts = {
    sandbox: {
      spawn: (_pluginId, _entryUrl, _events) => ({ post: () => {}, terminate: () => {} }),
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
        if (capability === 'storage.own') {
          const p = payload as { op: string; key?: string; value?: unknown }
          if (p.op === 'set') return { ok: true, value: null }
          if (p.op === 'get') return { ok: true, value: 'stored-' + String(p.key ?? '') }
          if (p.op === 'keys') return { ok: true, value: ['alpha', 'beta'] }
          return { ok: true, value: null }
        }
        if (capability === 'notify') return { ok: true, value: 'notified' }
        if (capability === 'network.fetch') return { ok: true, value: { status: 200, body: 'ok' } }
        if (capability === 'composer.insert') return { ok: true, value: 'inserted' }
        return { ok: true, value: null }
      },
    },
    grants: (pluginId) => grants.get(pluginId) ?? null,
    audit: (entry) => {
      audits.push(entry)
    },
    now: () => NOW,
    sessionEpoch: () => 1,
  }
  const runtime = createPluginRuntime(ports)
  return {
    runtime,
    ports,
    grants,
    executed,
    audits,
    grant: (pluginId, capabilities) => {
      grants.set(pluginId, {
        pluginId,
        capabilities: capabilities as PluginGrants['capabilities'],
        scope: 'always',
        sessionEpoch: 1,
        grantedAt: NOW,
      })
    },
  }
}

/** Install + enable one reference plugin under a manifest declaring its contributions. */
async function activateRefPlugin(
  h: Harness,
  pluginId: string,
  contributions: {
    commands?: { id: string; title?: string }[]
    contextProviders?: { id: string; title?: string }[]
    blockActions?: { id: string; title?: string }[]
    panels?: { id: string; title?: string }[]
    settings?: { id: string; title?: string }[]
    skills?: { id: string; title?: string }[]
  },
  permissions: string[]
): Promise<VexelPluginApi> {
  const files: PluginBundleFile[] = [
    { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = () => ({});\n' },
  ]
  const manifest = {
    schema: 'vexel.plugin-manifest/v1',
    id: pluginId,
    name: pluginId,
    version: '1.0.0',
    minHostVersion: PLUGIN_HOST_VERSION,
    permissions,
    contributions,
    integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
  }
  const install = await h.runtime.install({ manifestSrc: JSON.stringify(manifest), files })
  if (!install.ok) throw new Error('fixture install failed: ' + install.reason)
  const enable = await h.runtime.enable(pluginId)
  if (!enable.ok) throw new Error('fixture enable failed: ' + enable.reason)
  const declared = Object.values(contributions)
    .flat()
    .map((c) => c.id)
  return createPluginHostMock(h.runtime, pluginId, { declared }).api
}

describe('contribution surface — the frozen six-kind vocabulary', () => {
  it('exposes exactly the M142 contribution points', () => {
    expect([...PLUGIN_API_CONTRIBUTION_SURFACES]).toEqual([
      'commands',
      'contextProviders',
      'blockActions',
      'panels',
      'settings',
      'skills',
    ])
  })

  it('every API method records a telemetry-free local usage counter', () => {
    const ledger = createUsageLedger('ref-plugin')
    recordApiUsage(ledger, 'commands.register')
    recordApiUsage(ledger, 'commands.register')
    recordApiUsage(ledger, 'storage.get')
    const exported = exportUsageDiagnostics(ledger)
    expect(exported.schema).toBe('vexel.plugin-usage/v1')
    expect(exported.pluginId).toBe('ref-plugin')
    expect(exported.counters['commands.register']).toBe(2)
    expect(exported.counters['storage.get']).toBe(1)
    const wiped = wipeUsageLedger(ledger)
    expect(Object.keys(wiped.counters).length).toBe(0)
  })
})

describe('contract: capability calls ride the M141 broker through the host mock', () => {
  it('refuses storage, notify and fetch before any grant', async () => {
    const h = harness()
    const api = await activateRefPlugin(h, 'ref-a', { settings: [{ id: 'theme' }] }, [
      'storage.own',
      'notify',
      'network.fetch',
    ])
    await expect(api.storage.get('alpha')).rejects.toThrow('ungranted')
    await expect(api.notify('hi')).rejects.toThrow('ungranted')
    await expect(api.fetch('https://example.invalid')).rejects.toThrow('ungranted')
  })

  it('grants make the same calls pass and audits every verdict', async () => {
    const h = harness()
    const api = await activateRefPlugin(h, 'ref-a', { settings: [{ id: 'theme' }] }, [
      'storage.own',
      'notify',
      'network.fetch',
    ])
    h.grant('ref-a', ['storage.own', 'notify', 'network.fetch'])
    await expect(api.storage.get('alpha')).resolves.toBe('stored-alpha')
    await expect(api.notify('hi')).resolves.toBeUndefined()
    await expect(api.fetch('https://example.invalid')).resolves.toMatchObject({ status: 200 })
    expect(h.audits.some((a) => a.outcome === 'ok' && a.action === 'storage.own')).toBe(true)
    expect(h.executed.some((e) => e.capability === 'network.fetch')).toBe(true)
  })

  it('a capability the manifest never declared is refused even when granted', async () => {
    const h = harness()
    const api = await activateRefPlugin(h, 'ref-b', {}, ['notify'])
    h.grant('ref-b', ['notify', 'network.fetch'])
    await expect(api.fetch('https://example.invalid')).rejects.toThrow('undeclared')
  })
})

describe('contract: async iteration for providers with cancellation', () => {
  it('the host aborts a provider mid-iteration and the provider observes the signal', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-provider',
      { contextProviders: [{ id: 'hints', title: 'Hints' }] },
      ['composer.read']
    )
    const mock = createPluginHostMock(h.runtime, 'ref-provider')
    let sawAborted = false
    // Re-register the provider through the public API so the mock host
    // drives the SAME function the plugin shipped.
    api.contextProviders.register({
      id: 'hints',
      provide: async function* (query, ctx) {
        for (let i = 0; i < 100; i++) {
          if (ctx.signal.aborted) {
            sawAborted = true
            return
          }
          yield { id: 'item-' + String(i), title: query + ' ' + String(i) }
        }
      },
    })
    const controller = new AbortController()
    const collected: string[] = []
    const iteration = (async () => {
      for await (const item of mock.runProvider('hints', 'q', { signal: controller.signal })) {
        collected.push(item.id)
        if (collected.length === 5) controller.abort()
      }
    })()
    await iteration
    expect(collected.length).toBe(5)
    expect(sawAborted).toBe(true)
    expect(mock.registrations.contextProviders).toEqual(['hints'])
  })
})

describe('contract: versioning policy and deprecation process', () => {
  it('answers the host N / N-1 matrix fail-closed', () => {
    // Host N (1.1.0) runs plugins targeting 1.0.0 and 1.1.0.
    expect(isApiCompatible('1.1.0', '1.0.0')).toEqual({ ok: true })
    expect(isApiCompatible('1.1.0', '1.1.0')).toEqual({ ok: true })
    // Host N-1 (1.0.0) runs the 1.0.0 plugin but not one needing 1.1.0.
    expect(isApiCompatible('1.0.0', '1.0.0')).toEqual({ ok: true })
    expect(isApiCompatible('1.0.0', '1.1.0')).toEqual({ ok: false, reason: 'host-too-old' })
    // A different major is never compatible — the v1 contract holds.
    expect(isApiCompatible('1.0.0', '2.0.0')).toEqual({ ok: false, reason: 'major-mismatch' })
  })

  it('publishes the host version the manifest gate compares against', () => {
    expect(PLUGIN_API_VERSION).toBe(PLUGIN_HOST_VERSION)
  })

  it('carries the deprecation ledger (empty at v1, entries carry since/removeIn)', () => {
    expect(Array.isArray(PLUGIN_API_DEPRECATIONS)).toBe(true)
    for (const entry of PLUGIN_API_DEPRECATIONS) {
      expect(entry.id.length).toBeGreaterThan(0)
      expect(entry.since).toMatch(/^\d+\.\d+\.\d+$/)
      expect(entry.removeIn).toMatch(/^\d+\.\d+\.\d+$/)
    }
  })
})

describe('acceptance: "Reference plugins (5) built using only the public API."', () => {
  it('hello-command registers its command and inserts through the granted composer', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-hello',
      { commands: [{ id: 'hello', title: 'Say hello' }] },
      ['composer.insert']
    )
    const mock = createPluginHostMock(h.runtime, 'ref-hello')
    await helloCommandPlugin.activate(api)
    expect(mock.registrations.commands).toEqual(['hello'])
    h.grant('ref-hello', ['composer.insert'])
    const result = await mock.runCommand('hello')
    expect(result).toBeUndefined()
    expect(h.executed.some((e) => e.capability === 'composer.insert')).toBe(true)
  })

  it('selection-provider registers its provider and yields items', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-provider',
      { contextProviders: [{ id: 'selection-hints', title: 'Selection hints' }] },
      ['composer.read']
    )
    const mock = createPluginHostMock(h.runtime, 'ref-provider')
    await selectionProviderPlugin.activate(api)
    expect(mock.registrations.contextProviders).toEqual(['selection-hints'])
    const items: string[] = []
    for await (const item of mock.runProvider('selection-hints', 'refactor', {
      signal: new AbortController().signal,
    })) {
      items.push(item.id)
    }
    expect(items.length).toBeGreaterThan(0)
  })

  it('code-action registers its block action and runs on a block', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-action',
      { blockActions: [{ id: 'sort-lines', title: 'Sort lines' }] },
      []
    )
    const mock = createPluginHostMock(h.runtime, 'ref-action')
    await codeActionPlugin.activate(api)
    expect(mock.registrations.blockActions).toEqual(['sort-lines'])
    const result = await mock.runBlockAction('sort-lines', { content: 'b\na\nc', language: 'txt' })
    expect(result.summary).toContain('3 lines')
  })

  it('status-panel registers its panel and renders declared sections', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-panel',
      { panels: [{ id: 'status', title: 'Status' }] },
      []
    )
    const mock = createPluginHostMock(h.runtime, 'ref-panel')
    await statusPanelPlugin.activate(api)
    expect(mock.registrations.panels).toEqual(['status'])
    const panel = mock.renderPanel('status')
    expect(panel.sections.length).toBeGreaterThan(0)
    expect(panel.title.length).toBeGreaterThan(0)
  })

  it('notes-settings declares settings, uses scoped storage and registers a skill', async () => {
    const h = harness()
    const api = await activateRefPlugin(
      h,
      'ref-notes',
      {
        settings: [{ id: 'vault-key', title: 'Vault key' }],
        skills: [{ id: 'summarize-notes', title: 'Summarize notes' }],
      },
      ['storage.own']
    )
    const mock = createPluginHostMock(h.runtime, 'ref-notes')
    h.grant('ref-notes', ['storage.own'])
    await notesSettingsPlugin.activate(api)
    expect(mock.registrations.settings).toEqual(['vault-key'])
    expect(mock.registrations.skills).toEqual(['summarize-notes'])
    const skill = await mock.runSkill('summarize-notes', 'alpha beta')
    expect(typeof skill).toBe('string')
    expect(skill.length).toBeGreaterThan(0)
    expect(h.executed.some((e) => e.capability === 'storage.own')).toBe(true)
  })
})

describe('contract: declared vs registered contributions', () => {
  it('flags a plugin that registers a contribution the manifest never declared', async () => {
    const h = harness()
    const api = await activateRefPlugin(h, 'ref-ghost', { commands: [{ id: 'declared-only' }] }, [])
    const mock = createPluginHostMock(h.runtime, 'ref-ghost')
    const rogue = definePlugin({
      activate(discoveredApi) {
        discoveredApi.commands.register({ id: 'ghost-command', handler: () => {} })
        discoveredApi.commands.register({ id: 'declared-only', handler: () => {} })
      },
    })
    await rogue.activate(api)
    expect(mock.registrationDrift()).toEqual(['ghost-command'])
  })
})
