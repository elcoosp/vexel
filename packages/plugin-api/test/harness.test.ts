/**
 * plugin-api/harness — the M143 test utilities ("Test utilities
 * simulating composer, threads and workspace.").
 *
 * The harness builds on the M142 contract-test host: every
 * capability-touching call still routes through the REAL M141 runtime,
 * and the simulated page is what the runtime's capability port serves —
 * composer state, thread code blocks, workspace files, plugin-scoped
 * storage (budgeted through the M141 write plan), notifications and a
 * canned network response.
 *
 * Pinned here:
 * - The simulated composer receives insertText and serves composer.read /
 *   selection.read; every insertion is recorded for assertions.
 * - The simulated threads serve code.readBlocks with fixture blocks.
 * - The simulated workspace serves context.read with fixture files.
 * - Grants are explicit: without a grant the same call refuses; grantAll
 *   covers every manifest permission EXCEPT network.fetch (never granted
 *   by install — M141) and grantOnly narrows the set.
 * - Registration drift (an id the manifest never declared) is one call:
 *   assertNoDrift.
 * - The default fixture installs and enables through the real runtime,
 *   so a harness test needs no other tool.
 */
import { describe, expect, it } from 'vitest'
import {
  createPluginRuntime,
  type AuditEntryInput,
  type BrokerCallResult,
  type PluginBundleRecord,
  type PluginGrants,
  type PluginSandboxEvents,
  type HostToPluginMessage,
  bundleHash,
} from '@vexel/core'
import {
  createPluginTestHarness,
  createSimulatedPage,
  type PluginTestHarness,
  type SimulatedPage,
} from '../src/harness.ts'

const NOW = 1_700_000_000_000
const EPOCH = 7

interface HarnessSandbox {
  posted: HostToPluginMessage[]
  events: PluginSandboxEvents
}

function runtimeFixture(): {
  runtime: ReturnType<typeof createPluginRuntime>
  sandboxSpawned: HarnessSandbox[]
  audits: AuditEntryInput[]
  store: Map<string, PluginBundleRecord>
  grants: Map<string, PluginGrants>
  pageHolder: { current: SimulatedPage | null }
  attach(page: SimulatedPage): void
  execute(pluginId: string, capability: string, payload: unknown): Promise<BrokerCallResult>
  dispose(): void
} {
  const store = new Map<string, PluginBundleRecord>()
  const sandboxSpawned: HarnessSandbox[] = []
  const audits: AuditEntryInput[] = []
  const grants = new Map<string, PluginGrants>()
  const pageHolder: { current: SimulatedPage | null } = { current: null }
  const runtime = createPluginRuntime({
    sandbox: {
      spawn: (_pluginId, _entryUrl, events) => {
        const sandbox: HarnessSandbox = { posted: [], events }
        sandboxSpawned.push(sandbox)
        return {
          post: (msg) => {
            sandbox.posted.push(msg)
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
      execute: (pluginId, capability, payload) => {
        const page = pageHolder.current
        if (page === null) return Promise.resolve({ ok: true, value: null })
        return page.execute(pluginId, capability, payload)
      },
    },
    grants: (pluginId) => grants.get(pluginId) ?? null,
    audit: (entry) => {
      audits.push(entry)
    },
    now: () => NOW,
    sessionEpoch: () => EPOCH,
  })
  return {
    runtime,
    sandboxSpawned,
    audits,
    store,
    grants,
    pageHolder,
    attach: (page) => {
      pageHolder.current = page
    },
    execute: (pluginId, capability, payload) => {
      const page = pageHolder.current
      if (page === null) return Promise.resolve({ ok: true, value: null })
      return page.execute(pluginId, capability, payload)
    },
    dispose: () => runtime.dispose(),
  }
}

async function booted(overrides?: {
  manifestSrc?: string
  files?: { path: string; bytes: string }[]
  composerText?: string
  selection?: string
  blocks?: { path?: string; language?: string; content: string }[]
  workspaceFiles?: { path: string; content: string }[]
}): Promise<{ h: PluginTestHarness; fx: ReturnType<typeof runtimeFixture> }> {
  const fx = runtimeFixture()
  const page = createSimulatedPage({
    composerText: overrides?.composerText,
    selection: overrides?.selection,
    blocks: overrides?.blocks,
    workspaceFiles: overrides?.workspaceFiles,
  })
  fx.attach(page)
  const h = await createPluginTestHarness(fx.runtime, 'fixture-plugin', {
    page,
    grants: fx.grants,
    audits: fx.audits,
    manifestSrc: overrides?.manifestSrc,
    files: overrides?.files,
  })
  const installed = await h.install()
  if (!installed.ok) throw new Error('fixture install failed')
  const enabled = await h.enable()
  if (!enabled.ok) throw new Error('fixture enable failed')
  return { h, fx }
}

describe('plugin test harness — simulated composer, threads and workspace (M143)', () => {
  it('the simulated composer records insertText and serves the state back', async () => {
    const { h } = await booted({ composerText: 'original text' })
    h.grantOnly(['composer.insert', 'composer.read', 'selection.read'])
    await h.api.composer.insertText(' appended')
    expect(h.page.composer.text).toBe('original text appended')
    expect(h.page.insertions).toEqual([' appended'])
    expect(await h.api.selection.read()).toBe('original text')
  })

  it('the simulated threads serve code.readBlocks with the fixture blocks', async () => {
    const { h } = await booted({
      blocks: [{ path: 'src/index.ts', language: 'ts', content: 'export const one = 1\n' }],
    })
    h.grantOnly(['code.read'])
    const blocks = await h.api.code.readBlocks()
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.path).toBe('src/index.ts')
    expect(blocks[0]?.content).toContain('export const one')
  })

  it('the simulated workspace serves context.read with the fixture files', async () => {
    const { fx } = await booted({
      workspaceFiles: [{ path: 'README.md', content: '# Fixture workspace' }],
    })
    const served = await fx.execute('fixture-plugin', 'context.read', null)
    fx.dispose()
    expect(served.ok).toBe(true)
    if (served.ok) {
      const files = served.value as { path: string; content: string }[]
      expect(files[0]?.path).toBe('README.md')
    }
  })

  it('plugin-scoped storage round-trips and honors the M141 write budget', async () => {
    const { h } = await booted()
    h.grantOnly(['storage.own'])
    await h.api.storage.set('pref', { loud: true })
    expect(await h.api.storage.get('pref')).toEqual({ loud: true })
    expect(await h.api.storage.keys()).toEqual(['pref'])
    await h.api.storage.delete('pref')
    expect(await h.api.storage.get('pref')).toBeFalsy()
    const big = 'x'.repeat(300_000)
    await expect(h.api.storage.set('too-big', big)).rejects.toThrow(/plugin-error/)
  })

  it('notifications and network fetches are recorded, never silent', async () => {
    // network.fetch needs a manifest that declares it — build one whose
    // integrity matches its bundle, exactly as packaging would.
    const files = [{ path: 'plugin/entry.js', bytes: 'export const activate = () => {}\n' }]
    const manifest = {
      schema: 'vexel.plugin-manifest/v1',
      id: 'fixture-plugin',
      name: 'Fixture Plugin',
      version: '1.0.0',
      minHostVersion: '1.0.0',
      permissions: ['notify', 'network.fetch'],
      contributions: { commands: [{ id: 'greet', title: 'Greet' }] },
      integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
    }
    const { h } = await booted({ manifestSrc: JSON.stringify(manifest), files })
    h.grantOnly(['notify'])
    await h.api.notify('hello from the fixture')
    expect(h.page.notifications).toEqual(['hello from the fixture'])
    h.grantOnly(['network.fetch'])
    const res = await h.api.fetch('https://example.invalid/api')
    expect(res.status).toBe(200)
    expect(h.page.fetches).toHaveLength(1)
    expect(h.page.fetches[0]?.url).toBe('https://example.invalid/api')
  })

  it('grants are explicit: the same call refuses before the grant and works after it', async () => {
    const { h } = await booted()
    await expect(h.api.notify('no grant yet')).rejects.toThrow(/ungranted|notify/i)
    h.grantOnly(['notify'])
    await h.api.notify('granted now')
    expect(h.page.notifications).toContain('granted now')
  })

  it('grantAll never grants network.fetch (never granted by install)', async () => {
    const files = [{ path: 'plugin/entry.js', bytes: 'export const activate = () => {}\n' }]
    const manifest = {
      schema: 'vexel.plugin-manifest/v1',
      id: 'fixture-plugin',
      name: 'Fixture Plugin',
      version: '1.0.0',
      minHostVersion: '1.0.0',
      permissions: ['network.fetch', 'notify'],
      contributions: { commands: [{ id: 'greet', title: 'Greet' }] },
      integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
    }
    const { h, fx } = await booted({ manifestSrc: JSON.stringify(manifest), files })
    h.grantAll()
    const granted = fx.grants.get('fixture-plugin')
    expect(granted?.capabilities).toContain('notify')
    expect(granted?.capabilities).not.toContain('network.fetch')
  })

  it('assertNoDrift flags a registration the manifest never declared', async () => {
    const { h } = await booted()
    h.assertNoDrift()
    h.api.commands.register({ id: 'sneaky', handler: () => null })
    expect(() => h.assertNoDrift()).toThrow(/sneaky/)
  })

  it('the default fixture installs, enables and runs a command through the real runtime', async () => {
    const { h } = await booted()
    const result = await h.mock.runCommand('greet')
    expect(result).toBeDefined()
    expect(h.mock.registrationDrift()).toEqual([])
    expect(h.manifest?.id).toBe('fixture-plugin')
  })
})
