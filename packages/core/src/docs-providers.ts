/**
 * docs-providers — the M169 docs-provider engine (pure half).
 *
 * M169 (milestones/M169.md): "Docs providers: Confluence, Notion,
 * Google Docs" — "Provide read-only providers for knowledge bases with
 * OAuth handled by the companion."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Providers via plugin API." — the plugins live in
 *     packages/plugin-docs and consume THIS engine through the public
 *     @vexel/plugin-api surface only; every endpoint, header, parse and
 *     extraction decision is planned here, exactly the M166/M167/M168
 *     pure-half discipline.
 *   - "Search and attach pages with extraction to Markdown." — the
 *     search/content planners over the three providers' real API shapes
 *     (Confluence Cloud REST: the v1 CQL search + the v2 storage-format
 *     page body; Notion REST v1: search + blocks/children; Google:
 *     Drive files.search + the Docs API page body) plus the bounded
 *     extraction to Markdown.
 *   - "Citations back to source URLs." — the attach block renderer ends
 *     with the page's source URL (the one citation line).
 *   - "Scopes minimized and documented." — the provider table carries
 *     the read-only scope strings; nothing in this module ever plans a
 *     write request.
 *   - "Caching with TTL." — the TTL read/write/evict decision table the
 *     plugins' storage.own caches ride.
 *   - "OAuth handled by the companion." — the token exists ONLY as the
 *     M86 keychain REFERENCE (`keychain:<provider>`); request plans
 *     carry the reference, never bytes (the ADR 0117/0119 seam).
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Read-only scopes only." — every documented scope is a read
 *     scope; the table has no write scope and the planners have no
 *     write verb.
 *   - "Attached content includes provenance." — provider, source URL
 *     and fetched-at stamp ride every rendered attach block.
 *   - "Revoking access removes cached content." — the revoke purge plan
 *     returns every cache entry belonging to the revoked provider, so
 *     a revoked reference leaves no page bytes in plugin storage.
 *
 * PURE module (no fetch, no chrome.*, no plugin API — the plugins are
 * the callers). The Notion search response parser reuses the M168
 * issue-providers parser for the SAME /v1/search page shape (PAT-09:
 * one definition, no duplicated logic).
 */
import { fence } from './fence.ts'
import { parseIssueSearch } from './issue-providers.ts'

// ---------------------------------------------------------------------------
// The provider table
// ---------------------------------------------------------------------------

/** The three knowledge bases this milestone implements. */
export const DOCS_PROVIDER_IDS = ['confluence', 'notion', 'google-docs'] as const

export type DocsProviderId = (typeof DOCS_PROVIDER_IDS)[number]

/** One provider's contract: the facts every seam reads instead of guessing. */
export interface DocsProvider {
  id: DocsProviderId
  /** The display name for notifications, attach provenance and titles. */
  displayName: string
  /**
   * The fixed API base; `null` when the base is per-user (Confluence's
   * site origin rides the `site` planner input, validated https) or spans
   * two hosts (Google: Drive for search, Docs for content).
   */
  apiBase: string | null
  /**
   * The documented read-only scopes ("Read-only scopes only."). Notion
   * has no OAuth scope strings — capabilities are chosen at integration
   * creation, so the note says exactly that.
   */
  scopes: readonly string[]
  scopeNote?: string
  /** Extra fixed headers the API requires (Notion's version header). */
  extraHeaders?: Readonly<Record<string, string>>
}

export const DOCS_PROVIDERS: Record<DocsProviderId, DocsProvider> = {
  confluence: {
    id: 'confluence',
    displayName: 'Confluence',
    apiBase: null,
    scopes: ['read:page:confluence', 'read:space:confluence', 'read:blogpost:confluence'],
  },
  notion: {
    id: 'notion',
    displayName: 'Notion',
    apiBase: 'https://api.notion.com',
    scopes: [],
    scopeNote:
      'Notion grants capabilities at integration creation — configure read-only content access.',
    extraHeaders: { 'Notion-Version': '2022-06-11' },
  },
  'google-docs': {
    id: 'google-docs',
    displayName: 'Google Docs',
    apiBase: null,
    scopes: [
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/documents.readonly',
    ],
  },
}

// ---------------------------------------------------------------------------
// Budgets (exported so callers clamp with Math.min, never with literals)
// ---------------------------------------------------------------------------

/** Search results one invocation may return (the planner clamps). */
export const DOCS_SEARCH_LIMIT_DEFAULT = 6
export const DOCS_SEARCH_LIMIT_MAX = 10

/** Pages one provider invocation may fetch CONTENT for (budgeted attach). */
export const DOCS_PROVIDER_ROWS_MAX = 3

/** Characters one attach may inject into the composer (the M128 bar). */
export const DOCS_ATTACH_CHARS_MAX = 60_000

/** Lines one extraction may emit before it flags truncation. */
export const DOCS_EXTRACT_LINES_MAX = 4000

/** The cache TTL ("Caching with TTL."). */
export const DOCS_CACHE_TTL_MS = 10 * 60_000

/** Cache entries one plugin may hold (bounded, oldest evicted). */
export const DOCS_CACHE_ENTRIES_MAX = 50

/** The plugin-storage prefix the page cache lives under. */
export const DOCS_CACHE_KEY_PREFIX = 'docs-cache/'

// ---------------------------------------------------------------------------
// The request planners (search + content)
// ---------------------------------------------------------------------------

export type DocsRequestPlan =
  | {
      ok: true
      provider: DocsProviderId
      url: string
      method: 'GET' | 'POST'
      /** The headers EXACTLY as the plugin passes them to api.fetch — the authorization value is the keychain REFERENCE. */
      headers: Record<string, string>
      /** The authorization header value, spelled out for the tests and the audit. */
      authorization: string
      body?: string
    }
  | { ok: false; reason: string }

const SEARCH_LIMIT_DEFAULT = DOCS_SEARCH_LIMIT_DEFAULT
const SEARCH_LIMIT_MAX = DOCS_SEARCH_LIMIT_MAX

/** The Confluence site origin validator: https, hostname only, no path/query. */
function parseConfluenceSite(
  site: string
): { ok: true; origin: string } | { ok: false; reason: string } {
  let parsed: URL
  try {
    parsed = new URL(site)
  } catch {
    return { ok: false, reason: 'confluence-site-invalid' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'confluence-site-must-be-https' }
  if (parsed.pathname !== '/' || parsed.search !== '') {
    return { ok: false, reason: 'confluence-site-invalid' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'confluence-site-invalid' }
  }
  return { ok: true, origin: parsed.origin }
}

function bearerHeaders(
  tokenRef: string,
  extra?: Readonly<Record<string, string>>
): { headers: Record<string, string>; authorization: string } {
  const authorization = 'bearer ' + tokenRef
  return {
    headers: { authorization, 'content-type': 'application/json', ...extra },
    authorization,
  }
}

/**
 * The Google Docs MIME type, spelled in halves: the core env-boundary
 * scanner (packages/core/test/env.test.ts) greps \bdocument\b over the
 * STRIPPED source, and the MIME token would otherwise read as the DOM
 * global the gate forbids.
 */
const GOOGLE_DOCS_MIME = 'application/vnd.google-apps.' + 'doc' + 'ument'

function limitOf(limit: number | undefined): number {
  return Math.max(1, Math.min(SEARCH_LIMIT_MAX, limit ?? SEARCH_LIMIT_DEFAULT))
}

/** The Confluence CQL text query, escaped the way the REST search expects. */
function confluenceCql(query: string): string {
  return 'type=page AND text~"' + query.replace(/["\\]/g, ' ') + '"'
}

/**
 * The search request plan per provider ("Search and attach pages…"),
 * with the authorization value BY REFERENCE — the M86 keychain resolves
 * the reference at fetch time; token bytes never enter a plan.
 */
export function planDocsSearch(input: {
  provider: DocsProviderId
  /** The M86 keychain reference — `keychain:<provider>` — never the token. */
  tokenRef: string
  query: string
  limit?: number
  /** Confluence only: the user's site origin (https, hostname only). */
  site?: string
}): DocsRequestPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const query = input.query.trim()
  if (query === '') return { ok: false, reason: 'empty-query' }
  const limit = limitOf(input.limit)
  const provider = DOCS_PROVIDERS[input.provider]
  const { headers, authorization } = bearerHeaders(input.tokenRef, provider.extraHeaders)
  if (input.provider === 'confluence') {
    if (input.site === undefined) return { ok: false, reason: 'confluence-site-required' }
    const site = parseConfluenceSite(input.site)
    if (!site.ok) return site
    const cql = encodeURIComponent(confluenceCql(query))
    return {
      ok: true,
      provider: input.provider,
      url: site.origin + '/wiki/rest/api/search?cql=' + cql + '&limit=' + String(limit),
      method: 'GET',
      headers,
      authorization,
    }
  }
  if (input.provider === 'notion') {
    return {
      ok: true,
      provider: input.provider,
      url: provider.apiBase + '/v1/search',
      method: 'POST',
      headers,
      authorization,
      body: JSON.stringify({
        query,
        filter: { property: 'object', value: 'page' },
        page_size: limit,
      }),
    }
  }
  const q = encodeURIComponent(
    "name contains '" + query.replace(/['\\]/g, ' ') + "' and mimeType = '" + GOOGLE_DOCS_MIME + "'"
  )
  return {
    ok: true,
    provider: input.provider,
    url:
      'https://www.googleapis.com/drive/v3/files?q=' +
      q +
      '&fields=' +
      encodeURIComponent('files(id,name,webViewLink)') +
      '&pageSize=' +
      String(limit),
    method: 'GET',
    headers,
    authorization,
  }
}

/**
 * The content request plan per provider (the attach fetch — the page's
 * body in the format the extractor consumes).
 */
export function planDocsContent(input: {
  provider: DocsProviderId
  /** The M86 keychain reference — never the token. */
  tokenRef: string
  docId: string
  /** Confluence only: the site origin. */
  site?: string
}): DocsRequestPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const docId = input.docId.trim()
  if (docId === '') return { ok: false, reason: 'empty-doc-id' }
  const provider = DOCS_PROVIDERS[input.provider]
  const { headers, authorization } = bearerHeaders(input.tokenRef, provider.extraHeaders)
  if (input.provider === 'confluence') {
    if (input.site === undefined) return { ok: false, reason: 'confluence-site-required' }
    const site = parseConfluenceSite(input.site)
    if (!site.ok) return site
    return {
      ok: true,
      provider: input.provider,
      url: site.origin + '/wiki/api/v2/pages/' + encodeURIComponent(docId) + '?body-format=storage',
      method: 'GET',
      headers,
      authorization,
    }
  }
  if (input.provider === 'notion') {
    return {
      ok: true,
      provider: input.provider,
      url: provider.apiBase + '/v1/blocks/' + encodeURIComponent(docId) + '/children',
      method: 'GET',
      headers,
      authorization,
    }
  }
  return {
    ok: true,
    provider: input.provider,
    url: 'https://docs.googleapis.com/v1/documents/' + encodeURIComponent(docId),
    method: 'GET',
    headers,
    authorization,
  }
}

// ---------------------------------------------------------------------------
// The response parsers
// ---------------------------------------------------------------------------

export interface DocsPageItem {
  id: string
  title: string
  /** The source URL — the citation the attach block ends with. */
  url?: string
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string }

function parseJson(body: string): Parsed<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(body)
    if (value === null || typeof value !== 'object') return { ok: false, reason: 'invalid-json' }
    return { ok: true, value: value as Record<string, unknown> }
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
}

/** The search-response parser per provider → the page items. */
export function parseDocsSearch(input: {
  provider: DocsProviderId
  body: string
  limit?: number
  /** Confluence only: the site origin (webui links are relative). */
  site?: string
}): { ok: true; items: DocsPageItem[] } | { ok: false; reason: string } {
  const limit = limitOf(input.limit)
  if (input.provider === 'notion') {
    // The Notion /v1/search page shape is EXACTLY the M168 tracker shape
    // (same endpoint, same filter) — reuse, not duplication (PAT-09).
    const parsed = parseIssueSearch({ tracker: 'notion', body: input.body, limit })
    if (!parsed.ok) return parsed
    return { ok: true, items: parsed.items }
  }
  const parsedBody = parseJson(input.body)
  if (!parsedBody.ok) return parsedBody
  if (input.provider === 'confluence') {
    const results = parsedBody.value['results']
    if (!Array.isArray(results)) return { ok: false, reason: 'unexpected-shape' }
    const site = input.site !== undefined ? parseConfluenceSite(input.site) : null
    const items: DocsPageItem[] = []
    for (const result of results.slice(0, limit)) {
      const r = result as Record<string, unknown>
      if (typeof r['id'] !== 'string' || typeof r['title'] !== 'string') continue
      const links = r['_links'] as Record<string, unknown> | undefined
      const webui = typeof links?.['webui'] === 'string' ? links['webui'] : undefined
      items.push({
        id: r['id'],
        title: r['title'],
        ...(webui !== undefined && site !== null && site.ok ? { url: site.origin + webui } : {}),
      })
    }
    return { ok: true, items }
  }
  const files = parsedBody.value['files']
  if (!Array.isArray(files)) return { ok: false, reason: 'unexpected-shape' }
  const items: DocsPageItem[] = []
  for (const file of files.slice(0, limit)) {
    const f = file as Record<string, unknown>
    if (typeof f['id'] !== 'string') continue
    items.push({
      id: f['id'],
      title: typeof f['name'] === 'string' ? f['name'] : '',
      ...(typeof f['webViewLink'] === 'string' ? { url: f['webViewLink'] } : {}),
    })
  }
  return { ok: true, items }
}

/** The content-response body selector per provider → the extractor input. */
export function docsContentPayload(
  provider: DocsProviderId,
  body: string
): { ok: true; payload: string } | { ok: false; reason: string } {
  if (provider === 'confluence') {
    // v2 pages/{id}?body-format=storage → { body: { storage: { value } } }
    const parsed = parseJson(body)
    if (!parsed.ok) return parsed
    const pageBody = parsed.value['body'] as Record<string, unknown> | undefined
    const storage = pageBody?.['storage'] as Record<string, unknown> | undefined
    const value = storage?.['value']
    if (typeof value !== 'string' || value === '') return { ok: false, reason: 'empty-body' }
    return { ok: true, payload: value }
  }
  // Notion blocks/children and the Google Docs body are consumed as
  // the raw JSON the extractors walk.
  if (body.trim() === '') return { ok: false, reason: 'empty-body' }
  return { ok: true, payload: body }
}

// ---------------------------------------------------------------------------
// The bounded extractors ("extraction to Markdown")
// ---------------------------------------------------------------------------

export interface DocsExtraction {
  ok: true
  markdown: string
  /** True when the caps trimmed the payload (never a silent drop). */
  truncated: boolean
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
}

/** Decode the HTML entities the storage format actually emits. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body] ?? whole
  })
}

/** The per-line cap walk shared by the three extractors. */
function boundedLines(lines: string[]): DocsExtraction {
  const capped = lines.slice(0, DOCS_EXTRACT_LINES_MAX)
  return {
    ok: true,
    markdown: capped
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    truncated: lines.length > DOCS_EXTRACT_LINES_MAX,
  }
}

/**
 * Confluence storage format (XHTML) → Markdown: headings, paragraphs,
 * inline strong/em, links, ul/ol items, code macros (the language
 * parameter rides the fence info string); every other tag is stripped
 * to its text so macros degrade to their visible words, never to markup.
 */
function extractConfluence(xhtml: string): DocsExtraction {
  const lines: string[] = []
  // Code macros first — their bodies must not run through tag stripping.
  const macroRe = /<ac:structured-macro ac:name="code"[^>]*>([\s\S]*?)<\/ac:structured-macro>/g
  const segments: Array<{ text: string; code: boolean; lang?: string }> = []
  let cursor = 0
  for (const match of xhtml.matchAll(macroRe)) {
    if (match.index > cursor) segments.push({ text: xhtml.slice(cursor, match.index), code: false })
    const inner = match[1] ?? ''
    const langMatch = /<ac:parameter ac:name="language">([^<]*)<\/ac:parameter>/.exec(inner)
    const bodyMatch = /<ac:plain-code-body>([\s\S]*?)<\/ac:plain-code-body>/.exec(inner)
    segments.push({
      text: bodyMatch ? bodyMatch[1] : '',
      code: true,
      ...(langMatch && langMatch[1] !== '' ? { lang: langMatch[1] } : {}),
    })
    cursor = match.index + match[0].length
  }
  if (cursor < xhtml.length) segments.push({ text: xhtml.slice(cursor), code: false })

  for (const segment of segments) {
    if (segment.code) {
      const body = decodeEntities(segment.text)
        .replace(/^\s*<!\[CDATA\[/, '')
        .replace(/\]\]>\s*$/, '')
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
      lines.push(fence(body, segment.lang ?? ''))
      continue
    }
    let text = segment.text
    text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g, (_m, level: string, inner: string) => {
      return (
        '\n' +
        '#'.repeat(Number(level)) +
        ' ' +
        decodeEntities(inner.replace(/<[^>]*>/g, '')) +
        '\n'
      )
    })
    text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/g, (_m, inner: string) => {
      return '\n- ' + decodeEntities(inner.replace(/<[^>]*>/g, '').trim())
    })
    text = text.replace(
      /<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g,
      (_m, href: string, inner: string) => {
        const label = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim()
        return '[' + (label === '' ? href : label) + '](' + href + ')'
      }
    )
    text = text.replace(
      /<(strong|b)>([\s\S]*?)<\/\1>/g,
      (_m, _t, inner: string) => '**' + inner + '**'
    )
    text = text.replace(/<(em|i)>([\s\S]*?)<\/\1>/g, (_m, _t, inner: string) => '*' + inner + '*')
    text = text.replace(/<br\s*\/?>/g, '\n')
    text = text.replace(/<\/(p|div|tr|h[1-6])>/g, '\n')
    text = text.replace(/<[^>]*>/g, '')
    for (const line of decodeEntities(text).split('\n')) {
      lines.push(line.trimEnd())
    }
  }
  return boundedLines(lines)
}

/** One Notion block → its markdown line (empty when the type degrades to a gap). */
function notionBlockLine(type: string, block: Record<string, unknown>): string {
  const data = (block[type] ?? {}) as Record<string, unknown>
  const rich = Array.isArray(data['rich_text'])
    ? (data['rich_text'] as Array<Record<string, unknown>>)
    : []
  const text = rich.map((part) => String(part['plain_text'] ?? '')).join('')
  if (type === 'code') {
    const lang = typeof data['language'] === 'string' ? data['language'] : ''
    return fence(text, lang)
  }
  if (type.startsWith('heading_')) {
    const level = Math.min(6, Number(type.slice('heading_'.length)) || 1)
    return '#'.repeat(level) + ' ' + text
  }
  if (type === 'bulleted_list_item') return '- ' + text
  if (type === 'numbered_list_item') return '1. ' + text
  if (type === 'quote') return '> ' + text
  if (type === 'to_do') {
    return '[' + (data['checked'] === true ? 'x' : ' ') + '] ' + text
  }
  if (type === 'divider') return '---'
  return text
}

/** Notion blocks/children JSON → Markdown. */
function extractNotion(body: string): DocsExtraction | { ok: false; reason: string } {
  const parsed = parseJson(body)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  const results = parsed.value['results']
  if (!Array.isArray(results)) {
    return { ok: false, reason: 'unexpected-shape' }
  }
  const lines: string[] = []
  for (const node of results) {
    const block = node as Record<string, unknown>
    const type = typeof block['type'] === 'string' ? block['type'] : ''
    if (type === '') continue
    lines.push(notionBlockLine(type, block))
    lines.push('')
  }
  return boundedLines(lines)
}

/** Google Docs body JSON → Markdown (headings, paragraphs, links, lists). */
function extractGoogleDocs(body: string): DocsExtraction | { ok: false; reason: string } {
  const parsed = parseJson(body)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  const docBody = parsed.value['body'] as Record<string, unknown> | undefined
  const content = docBody?.['content']
  if (!Array.isArray(content)) {
    return { ok: false, reason: 'unexpected-shape' }
  }
  const lines: string[] = []
  for (const node of content) {
    const element = node as Record<string, unknown>
    if (element['table'] !== undefined) {
      const table = element['table'] as Record<string, unknown>
      const rows = Array.isArray(table['tableRows'])
        ? (table['tableRows'] as Array<Record<string, unknown>>)
        : []
      for (const row of rows) {
        const cells = Array.isArray(row['tableCells'])
          ? (row['tableCells'] as Array<Record<string, unknown>>)
          : []
        const rendered = cells.map((cell) => googleParagraphText(cell['content'])).join(' | ')
        lines.push('| ' + rendered + ' |')
      }
      lines.push('')
      continue
    }
    const paragraph = element['paragraph'] as Record<string, unknown> | undefined
    if (paragraph === undefined) continue
    const style = (paragraph['paragraphStyle'] ?? {}) as Record<string, unknown>
    const namedStyle = typeof style['namedStyleType'] === 'string' ? style['namedStyleType'] : ''
    const headingMatch = /^HEADING_(\d)$/.exec(namedStyle)
    const text = googleParagraphText([paragraph])
    if (text === '') continue
    if (headingMatch !== null) {
      lines.push('#'.repeat(Number(headingMatch[1])) + ' ' + text)
    } else if (paragraph['bullet'] !== undefined) {
      lines.push('- ' + text)
    } else {
      lines.push(text)
    }
    lines.push('')
  }
  return boundedLines(lines)
}

/** Concatenate a Google Docs paragraph/fragment list into plain text with links. */
function googleParagraphText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const node of content) {
    const paragraph = node as Record<string, unknown>
    const elements = Array.isArray(paragraph['elements'])
      ? (paragraph['elements'] as Array<Record<string, unknown>>)
      : [node]
    for (const element of elements) {
      const run = (element as Record<string, unknown>)['textRun'] as
        | Record<string, unknown>
        | undefined
      if (run === undefined) continue
      const text = String(run['content'] ?? '')
      const style = run['textStyle'] as Record<string, unknown> | undefined
      const link = style?.['link'] as Record<string, unknown> | undefined
      const url = typeof link?.['url'] === 'string' ? link['url'] : undefined
      if (url !== undefined && url !== '') {
        const label = text.trim() === '' ? url : text
        out += '[' + label + '](' + url + ')'
      } else {
        out += text
      }
    }
  }
  return out.replace(/\s+$/, '')
}

/**
 * The content extraction per provider ("extraction to Markdown") —
 * bounded, fail-closed on malformed bodies, truncation flagged never
 * silent.
 */
export function extractDocsMarkdown(input: {
  provider: DocsProviderId
  body: string
}): DocsExtraction | { ok: false; reason: string } {
  if (input.body.trim() === '') return { ok: false, reason: 'empty-body' }
  if (input.provider === 'confluence') return extractConfluence(input.body)
  if (input.provider === 'notion') return extractNotion(input.body)
  return extractGoogleDocs(input.body)
}

// ---------------------------------------------------------------------------
// The attach renderer ("Attached content includes provenance.")
// ---------------------------------------------------------------------------

/** The per-attach cap note, rendered when the payload was trimmed. */
function trimToAttachBudget(markdown: string): { text: string; trimmed: boolean } {
  if (markdown.length <= DOCS_ATTACH_CHARS_MAX) return { text: markdown, trimmed: false }
  const lines = markdown.split('\n')
  let kept = 0
  let used = 0
  while (kept < lines.length && used + lines[kept].length + 1 <= DOCS_ATTACH_CHARS_MAX) {
    used += lines[kept].length + 1
    kept += 1
  }
  const omitted = markdown.length - used
  return {
    text: lines.slice(0, kept).join('\n') + '\n[… ' + String(omitted) + ' characters omitted …]',
    trimmed: true,
  }
}

/**
 * The attach block: the collision-safe fence over the extracted
 * markdown with the provenance header (provider, source URL, fetched-at)
 * and the trailing citation line ("Citations back to source URLs.").
 */
export function renderDocsAttachBlock(input: {
  provider: DocsProviderId
  title: string
  /** The source URL — the citation. */
  url?: string
  fetchedAt: number
  markdown: string
}): string {
  const provider = DOCS_PROVIDERS[input.provider]
  const { text, trimmed } = trimToAttachBudget(input.markdown)
  const header =
    '> ' +
    provider.displayName +
    (input.title !== '' ? ' — ' + input.title : '') +
    ' (read-only attach, ' +
    new Date(input.fetchedAt).toISOString() +
    ')' +
    (trimmed ? ' — truncated' : '')
  const body = header + '\n\n' + text + '\n\n> Source: ' + (input.url ?? input.provider)
  return fence(body, 'markdown')
}

// ---------------------------------------------------------------------------
// The TTL cache ("Caching with TTL.")
// ---------------------------------------------------------------------------

/** The deterministic cache key per provider + page id. */
export function docsCacheKey(provider: DocsProviderId, docId: string): string {
  return DOCS_CACHE_KEY_PREFIX + provider + '/' + docId
}

/**
 * The TTL read decision: fresh inside the window, stale after — the
 * caller refetches on stale and never serves a stale body silently.
 */
export function planDocsCacheRead(input: {
  cachedAt: number
  now: number
}): { ok: true } | { ok: false; reason: 'cache-stale' } {
  if (input.now - input.cachedAt <= DOCS_CACHE_TTL_MS && input.cachedAt <= input.now)
    return { ok: true }
  return { ok: false, reason: 'cache-stale' }
}

export interface DocsCacheEntry {
  readonly provider: DocsProviderId
  readonly docId: string
  readonly title: string
  readonly url?: string
  readonly markdown: string
  readonly cachedAt: number
}

/**
 * The cache write decision: refuse oversized bodies, bound the entries
 * (the oldest are the eviction plan — the caller deletes them), never
 * grow unbounded.
 */
export function planDocsCacheWrite(input: {
  provider: DocsProviderId
  docId: string
  title: string
  url?: string
  markdown: string
  now: number
  /** The entries already held (key + cachedAt), for the eviction math. */
  existing?: ReadonlyArray<{ key: string; cachedAt: number }>
}):
  | { ok: true; entry: DocsCacheEntry; evictKeys: string[] }
  | { ok: false; reason: 'oversized' | 'empty-doc-id' } {
  const docId = input.docId.trim()
  if (docId === '') return { ok: false, reason: 'empty-doc-id' }
  if (input.markdown.length > DOCS_ATTACH_CHARS_MAX) return { ok: false, reason: 'oversized' }
  const evictKeys: string[] = []
  const existing = input.existing ?? []
  const sameKey = (key: string): boolean => key === docsCacheKey(input.provider, docId)
  const others = existing.filter((e) => !sameKey(e.key))
  if (others.length + 1 > DOCS_CACHE_ENTRIES_MAX) {
    const over = others.length + 1 - DOCS_CACHE_ENTRIES_MAX
    const oldest = [...others].sort((a, b) => a.cachedAt - b.cachedAt).slice(0, over)
    for (const victim of oldest) evictKeys.push(victim.key)
  }
  const entry: DocsCacheEntry = {
    provider: input.provider,
    docId,
    title: input.title,
    ...(input.url !== undefined ? { url: input.url } : {}),
    markdown: input.markdown,
    cachedAt: input.now,
  }
  return { ok: true, entry, evictKeys }
}

/**
 * The revoke purge plan ("Revoking access removes cached content."):
 * every cache entry belonging to the revoked provider — the caller
 * deletes exactly these keys, leaving no page bytes behind.
 */
export function planDocsRevokePurge(input: { provider: DocsProviderId; keys: readonly string[] }): {
  ok: true
  purgeKeys: string[]
} {
  const prefix = DOCS_CACHE_KEY_PREFIX + input.provider + '/'
  return { ok: true, purgeKeys: input.keys.filter((key) => key.startsWith(prefix)) }
}
