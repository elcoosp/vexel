/**
 * plugin-api/mock-host — the contract-test host (M142 scope: "Contract
 * tests that run against host mocks and the real host").
 *
 * The mock host is NOT a stub of the broker: every capability-touching
 * call routes through the REAL M141 runtime (`runtime.call(pluginId,
 * capability, payload)`), so grants, budgets, audits and the
 * undeclared-capability refusal are the exact code the extension runs.
 * What the mock replaces is only the sandbox boundary: contributions
 * registered through the API run in-process, which is what lets the
 * contract suite drive the five reference plugins headlessly.
 *
 * One mock instance exists per (runtime, pluginId) pair — later
 * `createPluginHostMock` calls return the memoized instance so the API
 * object a plugin activated with and the harness's runner are the same
 * host.
 */

import type { PluginRuntime } from '@vexel/core'
import {
  PLUGIN_API_INVOCATION_CAPABILITY,
  type PluginApiContext,
  type PluginBlockActionResult,
  type PluginBlockInfo,
  type PluginCommandRegistration,
  type PluginContextItem,
  type PluginContextProviderRegistration,
  type PluginContextQuery,
  type PluginPanelContent,
  type PluginPanelRegistration,
  type PluginSettingDeclaration,
  type PluginSkillRegistration,
  type VexelPluginApi,
} from './api.ts'
import { recordApiUsage, type PluginUsageLedger } from './usage.ts'

export interface PluginHostMockOptions {
  /** The contribution ids the plugin's M141 manifest declares (the drift check's contract). */
  declared?: string[]
}

export interface PluginHostMock {
  api: VexelPluginApi
  registrations: {
    commands: string[]
    contextProviders: string[]
    blockActions: string[]
    panels: string[]
    settings: string[]
    skills: string[]
  }
  usageLedger: PluginUsageLedger
  /** Registered ids the manifest never declared (must stay empty in a compliant plugin). */
  registrationDrift(): string[]
  runCommand(id: string, ctx?: Partial<PluginApiContext>): Promise<unknown>
  runProvider(
    id: string,
    query: string,
    opts: { signal: AbortSignal; limit?: number }
  ): AsyncGenerator<PluginContextItem>
  runBlockAction(
    id: string,
    block: PluginBlockInfo,
    ctx?: Partial<PluginApiContext>
  ): Promise<PluginBlockActionResult>
  renderPanel(id: string): PluginPanelContent & { title: string }
  runSkill(id: string, input: string, ctx?: Partial<PluginApiContext>): Promise<string>
}

interface MockState {
  mock: PluginHostMock
  commandHandlers: Map<string, PluginCommandRegistration>
  providerRegistrations: Map<string, PluginContextProviderRegistration>
  blockActionHandlers: Map<
    string,
    { registration: import('./api.ts').PluginBlockActionRegistration }
  >
  panelRegistrations: Map<string, PluginPanelRegistration>
  settingDeclarations: Map<string, PluginSettingDeclaration>
  skillHandlers: Map<string, PluginSkillRegistration>
  declared: Set<string>
}

const registry = new WeakMap<object, Map<string, MockState>>()

function stateFor(
  runtime: PluginRuntime,
  pluginId: string,
  options?: PluginHostMockOptions
): MockState {
  let perRuntime = registry.get(runtime)
  if (perRuntime === undefined) {
    perRuntime = new Map()
    registry.set(runtime, perRuntime)
  }
  const existing = perRuntime.get(pluginId)
  if (existing !== undefined) return existing
  const state: MockState = {
    mock: undefined as unknown as PluginHostMock,
    commandHandlers: new Map(),
    providerRegistrations: new Map(),
    blockActionHandlers: new Map(),
    panelRegistrations: new Map(),
    settingDeclarations: new Map(),
    skillHandlers: new Map(),
    declared: new Set(options?.declared ?? []),
  }
  perRuntime.set(pluginId, state)
  return state
}

function contextOf(pluginId: string, signal: AbortSignal | undefined): PluginApiContext {
  return { pluginId, signal: signal ?? new AbortController().signal }
}

function pluginApi(
  runtime: PluginRuntime,
  pluginId: string,
  state: MockState,
  usage: PluginUsageLedger
): VexelPluginApi {
  const record = (surface: string): void => {
    const updated = recordApiUsage(usage, surface)
    usage.counters = updated.counters
  }
  const registered = (kind: keyof PluginHostMock['registrations'], id: string): void => {
    state.mock.registrations[kind].push(id)
  }
  return {
    pluginId,
    commands: {
      register: (cmd) => {
        record('commands.register')
        state.commandHandlers.set(cmd.id, cmd)
        registered('commands', cmd.id)
      },
    },
    contextProviders: {
      register: (provider) => {
        record('contextProviders.register')
        state.providerRegistrations.set(provider.id, provider)
        registered('contextProviders', provider.id)
      },
    },
    blockActions: {
      register: (action) => {
        record('blockActions.register')
        state.blockActionHandlers.set(action.id, { registration: action })
        registered('blockActions', action.id)
      },
    },
    panels: {
      register: (panel) => {
        record('panels.register')
        state.panelRegistrations.set(panel.id, panel)
        registered('panels', panel.id)
      },
    },
    settings: {
      declare: (setting) => {
        record('settings.declare')
        state.settingDeclarations.set(setting.id, setting)
        registered('settings', setting.id)
      },
      get: async (key) => {
        record('settings.get')
        const declaration = state.settingDeclarations.get(key)
        const result = await runtime.call(pluginId, 'storage.own', {
          op: 'get',
          key: 'settings:' + key,
        })
        if (result.ok) return (result.value as unknown | undefined) ?? declaration?.default
        throw new Error(result.reason)
      },
      set: async (key, value) => {
        record('settings.set')
        const result = await runtime.call(pluginId, 'storage.own', {
          op: 'set',
          key: 'settings:' + key,
          value,
        })
        if (!result.ok) throw new Error(result.reason)
      },
    },
    skills: {
      register: (skill) => {
        record('skills.register')
        state.skillHandlers.set(skill.id, skill)
        registered('skills', skill.id)
      },
    },
    storage: {
      get: async (key) => {
        record('storage.get')
        const result = await runtime.call(pluginId, 'storage.own', { op: 'get', key })
        if (result.ok) return result.value as unknown | undefined
        throw new Error(result.reason)
      },
      set: async (key, value) => {
        record('storage.set')
        const result = await runtime.call(pluginId, 'storage.own', { op: 'set', key, value })
        if (!result.ok) throw new Error(result.reason)
      },
      delete: async (key) => {
        record('storage.delete')
        const result = await runtime.call(pluginId, 'storage.own', { op: 'delete', key })
        if (!result.ok) throw new Error(result.reason)
      },
      keys: async () => {
        record('storage.keys')
        const result = await runtime.call(pluginId, 'storage.own', { op: 'keys' })
        if (result.ok) return (result.value as string[]) ?? []
        throw new Error(result.reason)
      },
    },
    composer: {
      insertText: async (text) => {
        record('composer.insertText')
        const result = await runtime.call(pluginId, 'composer.insert', { text })
        if (!result.ok) throw new Error(result.reason)
      },
    },
    selection: {
      read: async () => {
        record('selection.read')
        const result = await runtime.call(pluginId, 'selection.read', null)
        if (result.ok) return (result.value as string) ?? ''
        throw new Error(result.reason)
      },
    },
    code: {
      readBlocks: async () => {
        record('code.readBlocks')
        const result = await runtime.call(pluginId, 'code.read', null)
        if (result.ok) return (result.value as PluginBlockInfo[]) ?? []
        throw new Error(result.reason)
      },
    },
    notify: async (message) => {
      record('notify')
      const result = await runtime.call(pluginId, 'notify', { message: message.slice(0, 500) })
      if (!result.ok) throw new Error(result.reason)
    },
    fetch: async (url, init) => {
      record('fetch')
      const result = await runtime.call(pluginId, 'network.fetch', {
        url,
        ...(init?.method !== undefined ? { method: init.method } : {}),
        ...(init?.headers !== undefined ? { headers: init.headers } : {}),
        ...(init?.body !== undefined ? { body: init.body } : {}),
      })
      if (result.ok) return result.value as { status: number; body: string }
      throw new Error(result.reason)
    },
  }
}

/**
 * The contract-test host for one plugin. Memoized per (runtime, pluginId)
 * so activation and the harness runner share one registration book.
 */
export function createPluginHostMock(
  runtime: PluginRuntime,
  pluginId: string,
  options?: PluginHostMockOptions
): PluginHostMock {
  const state = stateFor(runtime, pluginId, options)
  if (state.mock !== undefined) return state.mock
  const usage: PluginUsageLedger = { pluginId, counters: {} }
  const mock: PluginHostMock = {
    api: pluginApi(runtime, pluginId, state, usage),
    registrations: {
      commands: [],
      contextProviders: [],
      blockActions: [],
      panels: [],
      settings: [],
      skills: [],
    },
    usageLedger: usage,
    registrationDrift: () => {
      const all = [
        ...mock.registrations.commands,
        ...mock.registrations.contextProviders,
        ...mock.registrations.blockActions,
        ...mock.registrations.panels,
        ...mock.registrations.settings,
        ...mock.registrations.skills,
      ]
      return all.filter((id) => !state.declared.has(id))
    },
    runCommand: async (id, ctx) => {
      const cmd = state.commandHandlers.get(id)
      if (cmd === undefined) throw new Error('command not registered: ' + id)
      recordOn(usage, 'commands.run')
      return cmd.handler(contextOf(pluginId, ctx?.signal))
    },
    runProvider: async function* (id, query, opts) {
      const provider = state.providerRegistrations.get(id)
      if (provider === undefined) throw new Error('provider not registered: ' + id)
      recordOn(usage, 'contextProviders.run')
      const request: PluginContextQuery = { query, limit: opts.limit ?? 20 }
      const iterator = provider
        .provide(request, contextOf(pluginId, opts.signal))
        [Symbol.asyncIterator]()
      while (true) {
        const next = await iterator.next()
        if (next.done === true) return
        yield next.value
        if (opts.signal.aborted) {
          // Cancellation: drain exactly one more tick so a provider that
          // honors ctx.signal observes the abort before the host stops.
          await iterator.next().catch(() => undefined)
          return
        }
      }
    },
    runBlockAction: async (id, block, ctx) => {
      const entry = state.blockActionHandlers.get(id)
      if (entry === undefined) throw new Error('block action not registered: ' + id)
      recordOn(usage, 'blockActions.run')
      return entry.registration.handler(block, contextOf(pluginId, ctx?.signal))
    },
    renderPanel: (id) => {
      const panel = state.panelRegistrations.get(id)
      if (panel === undefined) throw new Error('panel not registered: ' + id)
      recordOn(usage, 'panels.render')
      return { title: panel.title, ...panel.render() }
    },
    runSkill: async (id, input, ctx) => {
      const skill = state.skillHandlers.get(id)
      if (skill === undefined) throw new Error('skill not registered: ' + id)
      recordOn(usage, 'skills.run')
      return skill.run(input, contextOf(pluginId, ctx?.signal))
    },
  }
  state.mock = mock
  return mock
}

function recordOn(usage: PluginUsageLedger, surface: string): void {
  const updated = recordApiUsage(usage, surface)
  usage.counters = updated.counters
}

/** Exported for hosts that want to gate an invocation before driving a provider. */
export const INVOCATION_CAPABILITY = PLUGIN_API_INVOCATION_CAPABILITY
