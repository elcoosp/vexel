/**
 * plugin-docs — the M169 docs-provider plugins (Confluence, Notion,
 * Google Docs).
 *
 *   M169 (milestones/M169.md): "Providers via plugin API." / "Search
 *   and attach pages with extraction to Markdown." / "OAuth handled by
 *   the companion."
 *
 * "Read-only scopes only." — every plugin here uses ONLY the
 * {@link VexelPluginApi} surface (contextProviders, settings, storage,
 * notify, fetch); no chrome.*, no host internals, no write verb — the
 * provider attaches, it never edits a page, and the documented scopes
 * in @vexel/core's `docs-providers` table are read scopes.
 *
 * "OAuth handled by the companion." — the plugins NEVER touch a token:
 * every request plan carries the M86 keychain REFERENCE
 * (`keychain:<provider>`), built by the pure `@vexel/core` engine
 * (`docs-providers.ts`); the host-side broker resolves the reference at
 * fetch time (the ADR 0117/0119 seam carried over). An auth-invalid
 * response is the revoked/signed-out signal — the plugin purges its
 * provider's cache ("Revoking access removes cached content.") and
 * answers an honest empty page.
 *
 * "Search and attach pages with extraction to Markdown." — a search
 * invocation fetches content for at most DOCS_PROVIDER_ROWS_MAX rows
 * (explicit selection stays with the user at the palette; the budget
 * keeps a keystroke-scale query bounded), serves fresh TTL-cache hits
 * without a fetch, and renders every attach through the provenance
 * block (provider, source URL, fetched-at). The M18 engine scans the
 * extracted markdown BEFORE it becomes an insert (the plan's risk
 * mitigation: "explicit selection and scans") — findings are redacted
 * and named, never attached raw.
 *
 * The per-provider request shaping, parsing, extraction, TTL math and
 * purge planning live in `@vexel/core`'s `docs-providers` module — these
 * files are the SDK-shaped shell around it (the plugin bundle entry is
 * `plugin/entry.js`, packaged with its manifest by the M143 kit).
 */
import { definePlugin, type PluginContextItem, type VexelPluginApi } from '@vexel/plugin-api'
import {
  DOCS_ATTACH_CHARS_MAX,
  DOCS_PROVIDER_ROWS_MAX,
  type DocsCacheEntry,
  type DocsPageItem,
  type DocsProviderId,
  docsCacheKey,
  docsContentPayload,
  extractDocsMarkdown,
  parseDocsSearch,
  planDocsCacheRead,
  planDocsCacheWrite,
  planDocsContent,
  planDocsRevokePurge,
  planDocsSearch,
  redactSecrets,
  renderDocsAttachBlock,
  scanSecrets,
} from '@vexel/core'

/** The settings each provider declares (Confluence needs its site). */
function declareSettings(api: VexelPluginApi, provider: DocsProviderId): void {
  if (provider === 'confluence') {
    api.settings.declare({
      id: 'confluence-site',
      title: 'Confluence site origin (https://….atlassian.net)',
      type: 'string',
      default: '',
    })
  }
}

/** The per-provider search target from the plugin settings. */
async function searchTarget(
  api: VexelPluginApi,
  provider: DocsProviderId
): Promise<{ ok: true; site?: string } | { ok: false; reason: string }> {
  if (provider !== 'confluence') return { ok: true }
  const site = await api.settings.get('confluence-site')
  if (typeof site !== 'string' || site.trim() === '') {
    return { ok: false, reason: 'confluence-site-required' }
  }
  return { ok: true, site: site.trim() }
}

/** The M18 outbound scan: redact findings before the attach exists. */
function scannedMarkdown(api: VexelPluginApi, markdown: string): string {
  const findings = scanSecrets(markdown)
  if (findings.findings.length === 0) return markdown
  const redacted = redactSecrets(markdown)
  void api.notify(
    String(findings.findings.length) +
      ' secret' +
      (findings.findings.length === 1 ? '' : 's') +
      ' redacted before attach.'
  )
  return redacted.content
}

/** The shared plugin body (the three providers differ only in ids/config). */
function docsPlugin(provider: DocsProviderId) {
  const tokenRef = 'keychain:' + provider
  const providerId = provider + '-docs'
  return definePlugin({
    activate(api: VexelPluginApi) {
      declareSettings(api, provider)
      api.contextProviders.register({
        id: providerId,
        title: DOCS_PROVIDER_TITLE[provider],
        provide: async function* (query, ctx): AsyncGenerator<PluginContextItem> {
          const target = await searchTarget(api, provider)
          if (!target.ok) return
          const plan = planDocsSearch({
            provider,
            tokenRef,
            query: query.query,
            limit: query.limit,
            ...(target.site !== undefined ? { site: target.site } : {}),
          })
          if (!plan.ok) return
          let search: { status: number; body: string }
          try {
            search = await api.fetch(plan.url, {
              method: plan.method,
              headers: plan.headers,
              ...(plan.body !== undefined ? { body: plan.body } : {}),
            })
          } catch {
            // Offline — an honest empty page, never a throw, never a
            // fabricated row.
            return
          }
          if (search.status === 401 || search.status === 403) {
            // "Revoking access removes cached content." — the reference
            // no longer resolves; purge every cache entry this provider
            // holds and tell the user why the page went empty.
            const keys = await api.storage.keys()
            const purge = planDocsRevokePurge({ provider, keys })
            for (const key of purge.purgeKeys) await api.storage.delete(key)
            await api.notify(
              'Sign in to ' + DOCS_PROVIDER_TITLE[provider] + ' first — cached pages were removed.'
            )
            return
          }
          if (search.status !== 200) return
          const parsed = parseDocsSearch({
            provider,
            body: search.body,
            limit: query.limit,
            ...(target.site !== undefined ? { site: target.site } : {}),
          })
          if (!parsed.ok) return
          const cacheKeys = await api.storage.keys()
          let contentBudget = DOCS_PROVIDER_ROWS_MAX
          let contentAvailable = true
          for (const item of parsed.items) {
            if (ctx.signal.aborted) return
            if (contentBudget > 0 && contentAvailable) {
              const attached = await attachItem(api, provider, tokenRef, item, target, cacheKeys)
              if (attached !== null) {
                contentBudget -= 1
                yield attached
                continue
              }
              // The content fetch/extraction failed — the provider's
              // page bodies are unreachable right now; degrade the rest
              // to citation rows instead of hammering the endpoint.
              contentAvailable = false
            }
            // Beyond the content budget: the citation-only row (the
            // explicit selection still carries the source URL).
            yield {
              id: item.id,
              title: item.title,
              detail: DOCS_PROVIDER_TITLE[provider] + ' · page',
              insertText: item.url ?? item.title,
              data: item,
            }
          }
        },
      })
    },
  })
}

/** Fetch (or cache-serve) one page and render the provenance attach block. */
async function attachItem(
  api: VexelPluginApi,
  provider: DocsProviderId,
  tokenRef: string,
  item: DocsPageItem,
  target: { ok: true; site?: string },
  cacheKeys: readonly string[]
): Promise<PluginContextItem | null> {
  const cacheKey = docsCacheKey(provider, item.id)
  const cachedRaw = await api.storage.get(cacheKey)
  if (cachedRaw !== undefined && cachedRaw !== null) {
    const cached = cachedRaw as DocsCacheEntry
    const fresh = planDocsCacheRead({ cachedAt: cached.cachedAt, now: Date.now() })
    if (fresh.ok && cached.markdown.length <= DOCS_ATTACH_CHARS_MAX) {
      return {
        id: item.id,
        title: item.title,
        detail: DOCS_PROVIDER_TITLE[provider] + ' · cached',
        insertText: renderDocsAttachBlock({
          provider,
          title: cached.title,
          ...(cached.url !== undefined ? { url: cached.url } : {}),
          fetchedAt: cached.cachedAt,
          markdown: cached.markdown,
        }),
        data: item,
      }
    }
  }
  const plan = planDocsContent({
    provider,
    tokenRef,
    docId: item.id,
    ...(target.site !== undefined ? { site: target.site } : {}),
  })
  if (!plan.ok) return null
  let content: { status: number; body: string }
  try {
    content = await api.fetch(plan.url, {
      method: plan.method,
      headers: plan.headers,
      ...(plan.body !== undefined ? { body: plan.body } : {}),
    })
  } catch {
    return null
  }
  if (content.status !== 200) return null
  const payload = docsContentPayload(provider, content.body)
  if (!payload.ok) return null
  const extracted = extractDocsMarkdown({ provider, body: payload.payload })
  if (!extracted.ok) return null
  const markdown = scannedMarkdown(api, extracted.markdown)
  const write = planDocsCacheWrite({
    provider,
    docId: item.id,
    title: item.title,
    ...(item.url !== undefined ? { url: item.url } : {}),
    markdown,
    now: Date.now(),
    existing: cacheKeys
      .filter((key) => key.startsWith('docs-cache/'))
      .map((key) => ({ key, cachedAt: 0 })),
  })
  if (write.ok) {
    await api.storage.set(cacheKey, write.entry)
    for (const evictKey of write.evictKeys) await api.storage.delete(evictKey)
  }
  return {
    id: item.id,
    title: item.title,
    detail: DOCS_PROVIDER_TITLE[provider],
    insertText: renderDocsAttachBlock({
      provider,
      title: item.title,
      ...(item.url !== undefined ? { url: item.url } : {}),
      fetchedAt: Date.now(),
      markdown,
    }),
    data: item,
  }
}

const DOCS_PROVIDER_TITLE: Record<DocsProviderId, string> = {
  confluence: 'Confluence',
  notion: 'Notion',
  'google-docs': 'Google Docs',
}

export const CONFLUENCE_PLUGIN_ID = 'vexel-docs-confluence'
export const NOTION_PLUGIN_ID = 'vexel-docs-notion'
export const GOOGLE_DOCS_PLUGIN_ID = 'vexel-docs-google'

/** The manifest contributions + permissions each plugin declares (M141). */
export function docsManifestFacts(
  provider: DocsProviderId,
  pluginId: string
): {
  id: string
  contributions: {
    commands: { id: string }[]
    contextProviders: { id: string }[]
    settings: { id: string }[]
  }
  permissions: string[]
} {
  return {
    id: pluginId,
    contributions: {
      // "Read-only scopes only." — no write contribution exists.
      commands: [],
      contextProviders: [{ id: provider + '-docs' }],
      settings: provider === 'confluence' ? [{ id: 'confluence-site' }] : [],
    },
    permissions: ['composer.read', 'network.fetch', 'storage.own', 'notify'],
  }
}

/** The Confluence provider plugin (site origin rides the plugin settings). */
export const confluenceDocsPlugin = docsPlugin('confluence')

/** The Notion pages plugin (no config — the integration token decides scope). */
export const notionDocsPlugin = docsPlugin('notion')

/** The Google Docs plugin (Drive search + the Docs API body). */
export const googleDocsPlugin = docsPlugin('google-docs')
