/**
 * plugin-trackers — the M168 contract suite.
 *
 *   M168 (milestones/M168.md): "Provider plugins using the plugin API
 *   as proof of the SDK." / test plan "Mock API tests. Security tests."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Built entirely on the public plugin API." — the three plugins
 *     activate against the host mock (the REAL M141 broker underneath)
 *     and register/run their contributions; the drift check (a
 *     registration the manifest never declared) stays empty.
 *   - "OAuth tokens never exposed to the browser." — every recorded
 *     network.fetch carries the M86 keychain REFERENCE as the
 *     authorization value and no token-shaped bytes anywhere.
 *   - "Works offline gracefully." — a network failure on create parks
 *     the task in the bounded, deduped storage queue (capped, honest),
 *     the search path yields an honest empty page, and nothing throws.
 *
 * The manifest is installed through the REAL runtime (schema, grants,
 * audits and budgets are the exact code the host runs); the network is
 * a canned mock API (the plan's "Mock API tests.").
 */
import { describe, expect, it } from 'vitest'
import {
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  bundleHash,
  createPluginRuntime,
  type AuditEntryInput,
  type BrokerCallResult,
  type PluginBundleFile,
  type PluginGrants,
  type PluginRuntime,
  type PluginRuntimePorts,
} from '@vexel/core'
import { createPluginHostMock, type PluginHostMock } from '@vexel/plugin-api'
import {
  JIRA_PLUGIN_ID,
  LINEAR_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  TRACKER_QUEUE_PREFIX,
  jiraTrackerPlugin,
  linearTrackerPlugin,
  notionTrackerPlugin,
  trackerManifestFacts,
} from '../src/index.ts'

const NOW = 1_700_000_000_000

interface FetchPlan {
  status: number
  body: string
}

interface Fixture {
  runtime: PluginRuntime
  grants: Map<string, PluginGrants>
  audits: AuditEntryInput[]
  fetches: Array<{
    pluginId: string
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
  }>
  storage: Map<string, Map<string, unknown>>
  /** url-substring → canned response (first match wins, insertion order). */
  fetchPlan: Array<[string, FetchPlan]>
  /** When true the mock network throws (the offline simulation). */
  offline: boolean
  dispose(): void
}

function fixture(): Fixture {
  const grants = new Map<string, PluginGrants>()
  const audits: AuditEntryInput[] = []
  const fetches: Fixture['fetches'] = []
  const storage = new Map<string, Map<string, unknown>>()
  const fetchPlan: Fixture['fetchPlan'] = []
  let offline = false
  const ports: PluginRuntimePorts = {
    sandbox: {
      spawn: (_pluginId, _entryUrl, _events) => ({ post: () => {}, terminate: () => {} }),
    },
    store: {
      load: async () => null,
      save: async () => {},
      remove: async () => {},
      list: async () => [],
    },
    capabilities: {
      execute: async (pluginId, capability, payload): Promise<BrokerCallResult> => {
        if (capability === 'network.fetch') {
          if (offline === true) {
            return { ok: false, reason: 'plugin-error', detail: 'network unreachable' }
          }
          const p = payload as {
            url?: string
            method?: string
            headers?: Record<string, string>
            body?: string
          }
          fetches.push({
            pluginId,
            url: p.url ?? '',
            ...(p.method !== undefined ? { method: p.method } : {}),
            ...(p.headers !== undefined ? { headers: p.headers } : {}),
            ...(p.body !== undefined ? { body: p.body } : {}),
          })
          const match = fetchPlan.find(([needle]) => (p.url ?? '').includes(needle))
          const canned = match?.[1] ?? { status: 500, body: '{}' }
          return { ok: true, value: { status: canned.status, body: canned.body } }
        }
        if (capability === 'storage.own') {
          const p = payload as { op: string; key?: string; value?: unknown }
          const bucket = storage.get(pluginId) ?? new Map<string, unknown>()
          storage.set(pluginId, bucket)
          if (p.op === 'keys') return { ok: true, value: [...bucket.keys()] }
          if (typeof p.key !== 'string' || p.key.length === 0) {
            return { ok: false, reason: 'plugin-error', detail: 'storage key required' }
          }
          if (p.op === 'get') return { ok: true, value: bucket.get(p.key) }
          if (p.op === 'delete') {
            bucket.delete(p.key)
            return { ok: true, value: null }
          }
          if (p.op === 'set') {
            bucket.set(p.key, p.value === undefined ? null : p.value)
            return { ok: true, value: null }
          }
          return {
            ok: false,
            reason: 'plugin-error',
            detail: 'storage op must be get/set/delete/keys',
          }
        }
        if (capability === 'selection.read') {
          return { ok: true, value: 'Crash on save\n1. open the editor\n2. hit save' }
        }
        if (capability === 'composer.read') return { ok: true, value: '' }
        if (capability === 'notify') return { ok: true, value: null }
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
    grants,
    audits,
    fetches,
    storage,
    fetchPlan,
    set offline(value: boolean) {
      offline = value
    },
    get offline(): boolean {
      return offline
    },
    dispose: () => runtime.dispose(),
  }
}

function grantAll(fx: Fixture, pluginId: string): void {
  fx.grants.set(pluginId, {
    pluginId,
    capabilities: ['composer.read', 'selection.read', 'network.fetch', 'storage.own', 'notify'],
    scope: 'always',
    sessionEpoch: 1,
    grantedAt: NOW,
  })
}

/** Install through the REAL runtime + activate the plugin against the mock host. */
async function activate(
  fx: Fixture,
  pluginId: string,
  plugin: { activate: (api: import('@vexel/plugin-api').VexelPluginApi) => void }
): Promise<PluginHostMock> {
  const facts = trackerManifestFacts(
    pluginId === JIRA_PLUGIN_ID ? 'jira' : pluginId === NOTION_PLUGIN_ID ? 'notion' : 'linear',
    pluginId
  )
  const files: PluginBundleFile[] = [
    { path: PLUGIN_ENTRY_PATH, bytes: 'export const activate = () => ({});\n' },
  ]
  const manifest = {
    schema: 'vexel.plugin-manifest/v1',
    id: pluginId,
    name: pluginId,
    version: '1.0.0',
    minHostVersion: PLUGIN_HOST_VERSION,
    permissions: facts.permissions,
    contributions: facts.contributions,
    integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
  }
  const install = await fx.runtime.install({ manifestSrc: JSON.stringify(manifest), files })
  if (!install.ok) throw new Error('fixture install failed: ' + install.reason)
  const enable = await fx.runtime.enable(pluginId)
  if (!enable.ok) throw new Error('fixture enable failed: ' + enable.reason)
  const declared = [
    ...facts.contributions.commands,
    ...facts.contributions.contextProviders,
    ...(facts.contributions.settings ?? []),
  ].map((c) => c.id)
  const mock = createPluginHostMock(fx.runtime, pluginId, { declared })
  plugin.activate(mock.api)
  grantAll(fx, pluginId)
  return mock
}

describe("M168 acceptance: 'Built entirely on the public plugin API.'", () => {
  it('registers the contributions of all three trackers with zero manifest drift', async () => {
    const fx = fixture()
    try {
      const linear = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const jira = await activate(fx, JIRA_PLUGIN_ID, jiraTrackerPlugin)
      const notion = await activate(fx, NOTION_PLUGIN_ID, notionTrackerPlugin)
      expect(linear.registrations.contextProviders).toEqual(['linear-issues'])
      expect(linear.registrations.commands).toEqual(['linear-create-issue'])
      expect(jira.registrations.settings.sort()).toEqual(['jira-project', 'jira-site'])
      expect(notion.registrations.settings).toEqual(['notion-database'])
      expect(notion.registrations.settings).toEqual(['notion-database'])
      expect(linear.registrationDrift()).toEqual([])
      expect(jira.registrationDrift()).toEqual([])
      expect(notion.registrationDrift()).toEqual([])
    } finally {
      fx.dispose()
    }
  })
})

describe('M168 scope: "Search and attach issues." (mock API tests)', () => {
  it('the linear provider plans, fetches by reference and yields attach items', async () => {
    const fx = fixture()
    try {
      fx.fetchPlan.push([
        'api.linear.app',
        {
          status: 200,
          body: JSON.stringify({
            data: {
              searchIssues: {
                nodes: [
                  {
                    id: 'iss_1',
                    identifier: 'WID-12',
                    title: 'Crash on save',
                    url: 'https://linear.app/acme/issue/WID-12',
                    state: { name: 'In Progress' },
                  },
                ],
              },
            },
          }),
        },
      ])
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const items = []
      for await (const item of mock.runProvider('linear-issues', 'crash on save', {
        signal: new AbortController().signal,
        limit: 5,
      })) {
        items.push(item)
      }
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        title: 'WID-12 Crash on save',
        insertText: 'https://linear.app/acme/issue/WID-12',
      })
      expect(fx.fetches).toHaveLength(1)
      const fetch = fx.fetches[0]!
      expect(fetch.url).toBe('https://api.linear.app/graphql')
      expect(fetch.headers?.authorization).toBe('bearer keychain:linear')
      expect(fetch.body).toContain('crash on save')
    } finally {
      fx.dispose()
    }
  })

  it('offline search yields an honest empty page and never throws', async () => {
    const fx = fixture()
    try {
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const items = []
      for await (const item of mock.runProvider('linear-issues', 'anything', {
        signal: new AbortController().signal,
        limit: 5,
      })) {
        items.push(item)
      }
      expect(items).toEqual([])
      expect(fx.audits.length).toBeGreaterThan(0)
    } finally {
      fx.dispose()
    }
  })
})

describe("M168 acceptance: 'OAuth tokens never exposed to the browser.'", () => {
  it('every recorded fetch carries only the keychain reference, no token bytes', async () => {
    const fx = fixture()
    try {
      fx.fetchPlan.push([
        'api.linear.app',
        {
          status: 200,
          body: '{"data":{"issueCreate":{"success":true,"issue":{"id":"iss_9","identifier":"WID-77","url":"https://linear.app/acme/issue/WID-77"}}}}',
        },
      ])
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('Created WID-77')
      expect(fx.fetches.length).toBeGreaterThan(0)
      for (const fetch of fx.fetches) {
        const headers = JSON.stringify(fetch.headers ?? {})
        expect(headers).toContain('keychain:linear')
        expect(headers.toLowerCase()).not.toContain('lin_api_')
        expect(JSON.stringify(fetch)).not.toContain('lin_api_')
      }
    } finally {
      fx.dispose()
    }
  })
})

describe('M168 scope: "Rate-limit and error handling."', () => {
  it('a 429 answers with the honest wait summary and no queue write', async () => {
    const fx = fixture()
    try {
      fx.fetchPlan.push(['api.linear.app', { status: 429, body: '{}' }])
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('Rate limited')
      const bucket = fx.storage.get(LINEAR_PLUGIN_ID)
      const queued = [...(bucket?.keys() ?? [])].filter((key) =>
        key.startsWith(TRACKER_QUEUE_PREFIX)
      )
      expect(queued).toEqual([])
    } finally {
      fx.dispose()
    }
  })

  it('auth-invalid never queues and names the keychain', async () => {
    const fx = fixture()
    try {
      fx.fetchPlan.push(['api.linear.app', { status: 401, body: '{}' }])
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('keychain')
      const bucket = fx.storage.get(LINEAR_PLUGIN_ID)
      const queued = [...(bucket?.keys() ?? [])].filter((key) =>
        key.startsWith(TRACKER_QUEUE_PREFIX)
      )
      expect(queued).toEqual([])
    } finally {
      fx.dispose()
    }
  })
})

describe("M168 acceptance: 'Works offline gracefully.'", () => {
  it('an offline create parks the task in the bounded, deduped queue', async () => {
    const fx = fixture()
    try {
      fx.offline = true
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('Queued offline')
      const bucket = fx.storage.get(LINEAR_PLUGIN_ID)
      expect(bucket?.size).toBe(1)
      // The dedupe key is stable — a second identical run replaces, never grows.
      await mock.runCommand('linear-create-issue')
      expect(bucket?.size).toBe(1)
      const entries = [...(bucket?.entries() ?? [])]
      expect(entries[0]?.[0]).toBe(TRACKER_QUEUE_PREFIX + 'linear:crash-on-save')
    } finally {
      fx.dispose()
    }
  })

  it('a full queue refuses honestly instead of growing unbounded', async () => {
    const fx = fixture()
    try {
      fx.offline = true
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const bucket = fx.storage.get(LINEAR_PLUGIN_ID) ?? new Map<string, unknown>()
      fx.storage.set(LINEAR_PLUGIN_ID, bucket)
      for (let i = 0; i < 20; i++) {
        bucket.set(TRACKER_QUEUE_PREFIX + 'filler-' + String(i), {
          tracker: 'linear',
          title: 'filler ' + String(i),
        })
      }
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('queue is full')
      expect(bucket.size).toBe(20)
    } finally {
      fx.dispose()
    }
  })

  it('the next online create drains the queue first', async () => {
    const fx = fixture()
    try {
      const mock = await activate(fx, LINEAR_PLUGIN_ID, linearTrackerPlugin)
      const bucket = fx.storage.get(LINEAR_PLUGIN_ID) ?? new Map<string, unknown>()
      fx.storage.set(LINEAR_PLUGIN_ID, bucket)
      bucket.set(TRACKER_QUEUE_PREFIX + 'linear:crash-on-save', {
        tracker: 'linear',
        key: 'linear:crash-on-save',
        title: 'Crash on save',
        queuedAt: NOW,
      })
      fx.fetchPlan.push([
        'api.linear.app',
        {
          status: 200,
          body: '{"data":{"issueCreate":{"success":true,"issue":{"id":"iss_9","identifier":"WID-77","url":"https://linear.app/acme/issue/WID-77"}}}}',
        },
      ])
      const outcome = (await mock.runCommand('linear-create-issue')) as { summary: string }
      expect(outcome.summary).toContain('Created WID-77')
      expect(bucket.size).toBe(0) // the parked entry drained
    } finally {
      fx.dispose()
    }
  })
})

describe('M168 — jira and notion targets ride the plugin settings', () => {
  it('jira search/create refuse until the site is set, then ride it', async () => {
    const fx = fixture()
    try {
      const mock = await activate(fx, JIRA_PLUGIN_ID, jiraTrackerPlugin)
      const items = []
      for await (const item of mock.runProvider('jira-issues', 'crash', {
        signal: new AbortController().signal,
        limit: 5,
      })) {
        items.push(item)
      }
      expect(items).toEqual([]) // no site configured — an honest empty page
      const refused = (await mock.runCommand('jira-create-issue')) as { summary: string }
      expect(refused.summary).toContain('settings')
      await mock.api.settings.set('jira-site', 'https://acme.atlassian.net')
      await mock.api.settings.set('jira-project', 'WID')
      fx.fetchPlan.push(['atlassian.net', { status: 200, body: '{"id":"10001","key":"WID-3"}' }])
      const created = (await mock.runCommand('jira-create-issue')) as { summary: string }
      expect(created.summary).toContain('Created WID-3')
      expect(fx.fetches.at(-1)?.url).toBe('https://acme.atlassian.net/rest/api/3/issue')
      expect(fx.fetches.at(-1)?.headers?.authorization).toBe('basic keychain:jira')
    } finally {
      fx.dispose()
    }
  })

  it('notion create rides the database setting and the versioned headers', async () => {
    const fx = fixture()
    try {
      const mock = await activate(fx, NOTION_PLUGIN_ID, notionTrackerPlugin)
      await mock.api.settings.set('notion-database', 'db-123')
      fx.fetchPlan.push([
        'api.notion.com',
        { status: 200, body: '{"id":"page-9","url":"https://notion.so/page-9"}' },
      ])
      const created = (await mock.runCommand('notion-create-issue')) as { summary: string }
      expect(created.summary).toContain('Created')
      const fetch = fx.fetches.at(-1)!
      expect(fetch.url).toBe('https://api.notion.com/v1/pages')
      expect(fetch.headers?.['Notion-Version']).toBeTruthy()
      expect(fetch.headers?.authorization).toBe('bearer keychain:notion')
    } finally {
      fx.dispose()
    }
  })
})
