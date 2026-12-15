/**
 * plugin-docs — the M169 contract suite.
 *
 *   M169 (milestones/M169.md): "Providers via plugin API." /
 *   "Search and attach pages with extraction to Markdown." /
 *   test plan "Mock tests. Privacy tests."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Read-only scopes only." — the plugins register ONLY the
 *     read-shaped contributions (contextProviders + settings); there is
 *     no write command, no write verb, and every recorded fetch is a
 *     GET/POST the pure planner produced.
 *   - "Attached content includes provenance." — the yielded attach
 *     items carry the provider name, the source URL and the
 *     fetched-at stamp inside the rendered block.
 *   - "Revoking access removes cached content." — an auth-invalid
 *     search response (the revoked/signed-out signal) purges exactly
 *     the provider's cache keys (the core planDocsRevokePurge plan) and
 *     answers an honest empty page.
 *
 * The manifest is installed through the REAL runtime (schema, grants,
 * audits and budgets are the exact code the host runs); the network is
 * a canned mock API (the plan's "Mock tests.").
 */
import { describe, expect, it } from 'vitest'
import {
  DOCS_PROVIDER_ROWS_MAX,
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  bundleHash,
  createPluginRuntime,
  docsCacheKey,
  type AuditEntryInput,
  type BrokerCallResult,
  type PluginBundleFile,
  type PluginGrants,
  type PluginRuntime,
  type PluginRuntimePorts,
} from '@vexel/core'
import { createPluginHostMock, type PluginHostMock } from '@vexel/plugin-api'
import {
  CONFLUENCE_PLUGIN_ID,
  GOOGLE_DOCS_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  confluenceDocsPlugin,
  docsManifestFacts,
  googleDocsPlugin,
  notionDocsPlugin,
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
  notifications: string[]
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
  const notifications: string[] = []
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
        if (capability === 'selection.read') return { ok: true, value: '' }
        if (capability === 'composer.read') return { ok: true, value: '' }
        if (capability === 'notify') {
          notifications.push(String((payload as { message?: string }).message ?? ''))
          return { ok: true, value: null }
        }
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
    notifications,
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

type DocsPlugin = {
  activate: (api: import('@vexel/plugin-api').VexelPluginApi) => void
}

/** Activate the Confluence plugin with its site origin configured. */
async function activateConfluence(fx: Fixture): Promise<PluginHostMock> {
  const mock = await activate(fx, CONFLUENCE_PLUGIN_ID, confluenceDocsPlugin)
  await mock.api.settings.set('confluence-site', 'https://acme.atlassian.net')
  return mock
}

async function activate(
  fx: Fixture,
  pluginId: string,
  plugin: DocsPlugin
): Promise<PluginHostMock> {
  const facts = docsManifestFacts(
    pluginId === NOTION_PLUGIN_ID
      ? 'notion'
      : pluginId === GOOGLE_DOCS_PLUGIN_ID
        ? 'google-docs'
        : 'confluence',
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

/** The canned Confluence search + content pair. */
function confluenceFixtures(fx: Fixture, pageBody: string): void {
  fx.fetchPlan.push([
    '/wiki/rest/api/search',
    {
      status: 200,
      body: JSON.stringify({
        results: [
          { id: '98765', title: 'Deploy runbook', _links: { webui: '/spaces/ENG/pages/98765' } },
          { id: '98766', title: 'Onboarding', _links: { webui: '/spaces/ENG/pages/98766' } },
        ],
      }),
    },
  ])
  fx.fetchPlan.push([
    '/wiki/api/v2/pages/98765',
    {
      status: 200,
      body: JSON.stringify({
        id: '98765',
        title: 'Deploy runbook',
        body: { storage: { value: pageBody } },
      }),
    },
  ])
}

const RUNBOOK_STORAGE =
  '<h2>Deploy</h2><p>Run the <strong>blue-green</strong> switch.</p>' +
  '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter>' +
  '<ac:plain-code-body><![CDATA[deploy --env prod]]></ac:plain-code-body></ac:structured-macro>'

async function collect(provider: PluginHostMock, id: string, query: string, limit?: number) {
  const items = []
  for await (const item of provider.runProvider(id, query, {
    signal: new AbortController().signal,
    ...(limit !== undefined ? { limit } : {}),
  })) {
    items.push(item)
  }
  return items
}

describe("M169 acceptance: 'Read-only scopes only.' (the plugin half)", () => {
  it('registers only read-shaped contributions for all three providers with zero drift', async () => {
    const fx = fixture()
    try {
      const confluence = await activate(fx, CONFLUENCE_PLUGIN_ID, confluenceDocsPlugin)
      const notion = await activate(fx, NOTION_PLUGIN_ID, notionDocsPlugin)
      const google = await activate(fx, GOOGLE_DOCS_PLUGIN_ID, googleDocsPlugin)
      expect(confluence.registrations.contextProviders).toEqual(['confluence-docs'])
      expect(confluence.registrations.commands).toEqual([])
      expect(confluence.registrations.settings).toEqual(['confluence-site'])
      expect(notion.registrations.contextProviders).toEqual(['notion-docs'])
      expect(notion.registrations.commands).toEqual([])
      expect(google.registrations.contextProviders).toEqual(['google-docs-docs'])
      expect(google.registrations.commands).toEqual([])
      expect(confluence.registrationDrift()).toEqual([])
      expect(notion.registrationDrift()).toEqual([])
      expect(google.registrationDrift()).toEqual([])
    } finally {
      fx.dispose()
    }
  })
})

describe("M169 scope: 'Search and attach pages with extraction to Markdown.'", () => {
  it('the confluence provider plans, fetches by reference and yields attach items with provenance', async () => {
    const fx = fixture()
    try {
      confluenceFixtures(fx, RUNBOOK_STORAGE)
      const mock = await activateConfluence(fx)
      const items = await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      expect(items).toHaveLength(2)
      // The first row carries the EXTRACTED page (content fetched within budget).
      expect(items[0]?.title).toBe('Deploy runbook')
      const insert = String(items[0]?.insertText ?? '')
      expect(insert).toContain('## Deploy')
      expect(insert).toContain('deploy --env prod')
      // "Attached content includes provenance." — provider, source URL, stamp.
      expect(insert).toContain('Confluence')
      expect(insert).toContain('https://acme.atlassian.net/spaces/ENG/pages/98765')
      expect(insert).toContain('Source: https://acme.atlassian.net/spaces/ENG/pages/98765')
      // The fetched-at stamp rides the provenance header (the runtime
      // clock decides the value; the shape is ISO).
      expect(insert).toMatch(/read-only attach, \d{4}-\d{2}-\d{2}T/)
      // The second row rides the metadata budget (citation-only insert).
      expect(items[1]?.insertText).toBe('https://acme.atlassian.net/spaces/ENG/pages/98766')
      // "OAuth handled by the companion." — the reference, never token bytes.
      const contentFetch = fx.fetches.find((f) => f.url.includes('/wiki/api/v2/pages/'))
      expect(contentFetch?.headers?.['authorization']).toBe('bearer keychain:confluence')
      expect(JSON.stringify(fx.fetches)).not.toContain('token-')
    } finally {
      fx.dispose()
    }
  })

  it('fetches content for at most DOCS_PROVIDER_ROWS_MAX rows per invocation', async () => {
    const fx = fixture()
    try {
      fx.fetchPlan.push([
        '/wiki/rest/api/search',
        {
          status: 200,
          body: JSON.stringify({
            results: Array.from({ length: 8 }, (_, i) => ({
              id: String(100 + i),
              title: 'Page ' + String(i),
              _links: { webui: '/spaces/ENG/pages/' + String(100 + i) },
            })),
          }),
        },
      ])
      // Content succeeds for the first three pages (the budget) — the
      // rest must degrade to citation rows without a content fetch.
      for (let i = 0; i < DOCS_PROVIDER_ROWS_MAX; i++) {
        fx.fetchPlan.push([
          '/wiki/api/v2/pages/' + String(100 + i),
          {
            status: 200,
            body: JSON.stringify({
              id: String(100 + i),
              body: { storage: { value: '<p>Body ' + String(i) + '</p>' } },
            }),
          },
        ])
      }
      const mock = await activateConfluence(fx)
      const items = await collect(mock, 'confluence-docs', 'everything', 10)
      const contentFetches = fx.fetches.filter((f) => f.url.includes('/wiki/api/v2/pages/'))
      expect(contentFetches).toHaveLength(DOCS_PROVIDER_ROWS_MAX)
      expect(items).toHaveLength(8)
      expect(String(items[0]?.insertText)).toContain('Body 0')
      // Beyond the budget: citation rows carry the source URL.
      expect(String(items[DOCS_PROVIDER_ROWS_MAX]?.insertText)).toBe(
        'https://acme.atlassian.net/spaces/ENG/pages/' + String(100 + DOCS_PROVIDER_ROWS_MAX)
      )
    } finally {
      fx.dispose()
    }
  })
})

describe("M169 scope: 'Caching with TTL.' (plugin storage)", () => {
  it('serves a fresh cached page without a second content fetch', async () => {
    const fx = fixture()
    try {
      confluenceFixtures(fx, RUNBOOK_STORAGE)
      const mock = await activateConfluence(fx)
      const first = await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      const contentFetchesAfterFirst = fx.fetches.filter((f) =>
        f.url.includes('/wiki/api/v2/pages/98765')
      ).length
      expect(contentFetchesAfterFirst).toBe(1)
      const second = await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      const contentFetchesAfterSecond = fx.fetches.filter((f) =>
        f.url.includes('/wiki/api/v2/pages/98765')
      ).length
      // The cache answered — no additional content fetch, same attach body.
      expect(contentFetchesAfterSecond).toBe(contentFetchesAfterFirst)
      expect(String(second[0]?.insertText)).toBe(String(first[0]?.insertText))
      const cached = fx.storage.get(CONFLUENCE_PLUGIN_ID)?.get(docsCacheKey('confluence', '98765'))
      expect(cached).toMatchObject({ docId: '98765', title: 'Deploy runbook' })
    } finally {
      fx.dispose()
    }
  })
})

describe("M169 acceptance: 'Revoking access removes cached content.'", () => {
  it('an auth-invalid response purges exactly the provider cache keys and answers honestly', async () => {
    const fx = fixture()
    try {
      confluenceFixtures(fx, RUNBOOK_STORAGE)
      const mock = await activateConfluence(fx)
      await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      const keys = [...(fx.storage.get(CONFLUENCE_PLUGIN_ID)?.keys() ?? [])]
      expect(keys).toContain(docsCacheKey('confluence', '98765'))
      // The token is revoked — the next search answers 401.
      fx.fetchPlan.unshift(['', { status: 401, body: '{"message":"token revoked"}' }])
      const items = await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      expect(items).toEqual([]) // honest empty page, never fabricated rows
      const bucket = fx.storage.get(CONFLUENCE_PLUGIN_ID)!
      const purge = [...bucket.keys()].filter((key) => key.startsWith('docs-cache/'))
      expect(purge).toEqual([]) // every provider cache entry is gone
      expect(fx.notifications.some((n) => n.toLowerCase().includes('sign in'))).toBe(true)
    } finally {
      fx.dispose()
    }
  })
})

describe('M169 scope: the risk mitigation ("explicit selection and scans")', () => {
  it('redacts findings the M18 engine raises before the attach lands', async () => {
    const fx = fixture()
    try {
      confluenceFixtures(fx, '<p>Use this key in staging: aws_key = "AKIAIOSFODNN7EXAMPLE"</p>')
      const mock = await activateConfluence(fx)
      const items = await collect(mock, 'confluence-docs', 'deploy runbook', 5)
      const insert = String(items[0]?.insertText ?? '')
      expect(insert).not.toContain('AKIAIOSFODNN7EXAMPLE')
      expect(insert).toContain('REDACTED')
      expect(fx.notifications.some((n) => n.toLowerCase().includes('redact'))).toBe(true)
    } finally {
      fx.dispose()
    }
  })

  it('stays honest when the network is unreachable (nothing throws)', async () => {
    const fx = fixture()
    try {
      fx.offline = true
      const mock = await activate(fx, NOTION_PLUGIN_ID, notionDocsPlugin)
      const items = await collect(mock, 'notion-docs', 'postmortem template')
      expect(items).toEqual([])
    } finally {
      fx.dispose()
    }
  })
})
