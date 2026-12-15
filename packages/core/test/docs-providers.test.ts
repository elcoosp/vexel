/**
 * M169 — Docs providers: Confluence, Notion and Google Docs (the pure
 * half).
 *
 * milestones/M169.md scope, quoted verbatim:
 *   - "Providers via plugin API." — the plugin half lives in
 *     packages/plugin-docs; THIS module is the pure engine those plugins
 *     consume (every endpoint, header and parse decision is planned
 *     here, exactly the M166/M167/M168 discipline).
 *   - "Search and attach pages with extraction to Markdown." — the
 *     search/content request planners over the three providers' real
 *     API shapes plus the bounded extraction to Markdown.
 *   - "Citations back to source URLs." — every attach block ends with
 *     the page's source URL.
 *   - "Scopes minimized and documented." — the provider table carries
 *     the read-only scope strings.
 *   - "Caching with TTL." — the TTL cache decision table.
 *   - "OAuth handled by the companion." — the token exists ONLY as the
 *     M86 keychain REFERENCE (`keychain:<provider>`); request plans
 *     carry the reference, never bytes (the ADR 0117/0119 seam).
 *
 * ROADMAP.md §5 P5 milestone line pinned here (quoted verbatim):
 *   "Docs providers: Confluence, Notion, Google Docs"
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Read-only scopes only." — every documented scope is a read
 *     scope; no write scope exists anywhere in the table.
 *   - "Attached content includes provenance." — the attach block
 *     carries provider, source URL and the fetched-at stamp.
 *   - "Revoking access removes cached content." — the revoke purge
 *     plan returns every cache entry belonging to the revoked provider.
 */
import { describe, expect, it } from 'vitest'
import {
  DOCS_ATTACH_CHARS_MAX,
  DOCS_CACHE_ENTRIES_MAX,
  DOCS_CACHE_KEY_PREFIX,
  DOCS_CACHE_TTL_MS,
  DOCS_EXTRACT_LINES_MAX,
  DOCS_PROVIDER_IDS,
  DOCS_PROVIDER_ROWS_MAX,
  DOCS_PROVIDERS,
  docsCacheKey,
  extractDocsMarkdown,
  parseDocsSearch,
  planDocsCacheRead,
  planDocsCacheWrite,
  planDocsContent,
  planDocsRevokePurge,
  planDocsSearch,
  renderDocsAttachBlock,
} from '../src/docs-providers'

const NOW = 1_700_000_000_000

describe('M169 scope: the docs provider table', () => {
  it('registers exactly the three providers with their real API shapes', () => {
    expect(DOCS_PROVIDER_IDS).toEqual(['confluence', 'notion', 'google-docs'])
    expect(DOCS_PROVIDERS.notion?.apiBase).toBe('https://api.notion.com')
    // The per-user site origin (Confluence) and the two-host Google API
    // ride the planners, not a fixed base.
    expect(DOCS_PROVIDERS.confluence?.apiBase).toBe(null)
    expect(DOCS_PROVIDERS['google-docs']?.apiBase).toBe(null)
    expect(DOCS_PROVIDERS.notion?.extraHeaders?.['Notion-Version']).toBeTruthy()
  })

  it("pins the acceptance criterion 'Read-only scopes only.' — every documented scope is a read scope", () => {
    for (const id of DOCS_PROVIDER_IDS) {
      const provider = DOCS_PROVIDERS[id]
      for (const scope of provider.scopes) {
        expect(scope, id).toMatch(/read/i)
        expect(scope.toLowerCase(), id).not.toMatch(/write|create|update|delete|manage|admin/)
      }
    }
  })
})

describe("M169 scope: 'Search and attach pages with extraction to Markdown.' — request plans", () => {
  it('plans the search request per provider with the authorization value BY REFERENCE', () => {
    const confluence = planDocsSearch({
      provider: 'confluence',
      tokenRef: 'keychain:confluence',
      query: 'runbook deploy',
      site: 'https://acme.atlassian.net',
    })
    expect(confluence.ok).toBe(true)
    if (!confluence.ok) return
    expect(confluence.url.startsWith('https://acme.atlassian.net/wiki/')).toBe(true)
    expect(confluence.authorization).toBe('bearer keychain:confluence')
    expect(confluence.headers['authorization']).toBe('bearer keychain:confluence')
    expect(confluence.method).toBe('GET')

    const notion = planDocsSearch({
      provider: 'notion',
      tokenRef: 'keychain:notion',
      query: 'postmortem template',
    })
    expect(notion.ok).toBe(true)
    if (!notion.ok) return
    expect(notion.url).toBe('https://api.notion.com/v1/search')
    expect(notion.method).toBe('POST')
    expect(JSON.parse(notion.body ?? '{}')).toMatchObject({
      filter: { property: 'object', value: 'page' },
    })

    const google = planDocsSearch({
      provider: 'google-docs',
      tokenRef: 'keychain:google-docs',
      query: 'design doc',
    })
    expect(google.ok).toBe(true)
    if (!google.ok) return
    expect(google.url.startsWith('https://www.googleapis.com/drive/v3/files')).toBe(true)
    expect(google.url).toContain('design%20doc')
  })

  it('refuses an empty keychain reference with auth-required (no plan carries token bytes)', () => {
    const refused = planDocsSearch({
      provider: 'confluence',
      tokenRef: '',
      query: 'anything',
      site: 'https://acme.atlassian.net',
    })
    expect(refused).toEqual({ ok: false, reason: 'auth-required' })
    expect(JSON.stringify(refused)).not.toContain('token')
  })

  it('refuses a non-https Confluence site and a foreign site shape', () => {
    const http = planDocsSearch({
      provider: 'confluence',
      tokenRef: 'keychain:confluence',
      query: 'q',
      site: 'http://acme.atlassian.net',
    })
    expect(http).toEqual({ ok: false, reason: 'confluence-site-must-be-https' })
    const withPath = planDocsSearch({
      provider: 'confluence',
      tokenRef: 'keychain:confluence',
      query: 'q',
      site: 'https://acme.atlassian.net/wiki',
    })
    expect(withPath).toEqual({ ok: false, reason: 'confluence-site-invalid' })
  })

  it('plans the content request per provider (the attach fetch)', () => {
    const confluence = planDocsContent({
      provider: 'confluence',
      tokenRef: 'keychain:confluence',
      docId: '98765',
      site: 'https://acme.atlassian.net',
    })
    expect(confluence.ok).toBe(true)
    if (!confluence.ok) return
    expect(confluence.url).toBe(
      'https://acme.atlassian.net/wiki/api/v2/pages/98765?body-format=storage'
    )

    const notion = planDocsContent({
      provider: 'notion',
      tokenRef: 'keychain:notion',
      docId: 'page-id-1',
    })
    expect(notion.ok).toBe(true)
    if (!notion.ok) return
    expect(notion.url).toBe('https://api.notion.com/v1/blocks/page-id-1/children')

    const google = planDocsContent({
      provider: 'google-docs',
      tokenRef: 'keychain:google-docs',
      docId: 'doc-1',
    })
    expect(google.ok).toBe(true)
    if (!google.ok) return
    expect(google.url).toBe('https://docs.googleapis.com/v1/documents/doc-1')
  })
})

describe("M169 scope: 'Search and attach pages with extraction to Markdown.' — parsers and extractors", () => {
  it('parses the three search responses into page items with source URLs', () => {
    const confluence = parseDocsSearch({
      provider: 'confluence',
      body: JSON.stringify({
        results: [
          { id: '1', title: 'Deploy runbook', _links: { webui: '/spaces/ENG/pages/1' } },
          { id: '2', title: 'Onboarding', _links: { webui: '/spaces/ENG/pages/2' } },
        ],
      }),
      site: 'https://acme.atlassian.net',
    })
    expect(confluence.ok).toBe(true)
    if (!confluence.ok) return
    expect(confluence.items[0]).toEqual({
      id: '1',
      title: 'Deploy runbook',
      url: 'https://acme.atlassian.net/spaces/ENG/pages/1',
    })

    const notion = parseDocsSearch({
      provider: 'notion',
      body: JSON.stringify({
        results: [
          {
            id: 'n1',
            url: 'https://notion.so/n1',
            properties: { Name: { type: 'title', title: [{ plain_text: 'Postmortems' }] } },
          },
        ],
      }),
    })
    expect(notion.ok).toBe(true)
    if (!notion.ok) return
    expect(notion.items[0]).toMatchObject({ id: 'n1', title: 'Postmortems' })

    const google = parseDocsSearch({
      provider: 'google-docs',
      body: JSON.stringify({
        files: [{ id: 'g1', name: 'Design doc', webViewLink: 'https://docs.google.com/g1' }],
      }),
    })
    expect(google.ok).toBe(true)
    if (!google.ok) return
    expect(google.items[0]).toEqual({
      id: 'g1',
      title: 'Design doc',
      url: 'https://docs.google.com/g1',
    })
  })

  it('extracts Confluence storage XHTML to Markdown (headings, code, links, lists)', () => {
    const storage = [
      '<h2>Deploy</h2>',
      '<p>Run the <strong>blue-green</strong> switch, see <a href="https://acme.atlassian.net/wiki/x/A">the runbook</a>.</p>',
      '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter>',
      '<ac:plain-code-body><![CDATA[deploy --env prod]]></ac:plain-code-body></ac:structured-macro>',
      '<ul><li>check dashboards</li><li>page on-call</li></ul>',
    ].join('')
    const extracted = extractDocsMarkdown({ provider: 'confluence', body: storage })
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.markdown).toContain('## Deploy')
    expect(extracted.markdown).toContain('**blue-green**')
    expect(extracted.markdown).toContain('[the runbook](https://acme.atlassian.net/wiki/x/A)')
    expect(extracted.markdown).toContain('```bash')
    expect(extracted.markdown).toContain('deploy --env prod')
    expect(extracted.markdown).toContain('- check dashboards')
    expect(extracted.markdown).toContain('- page on-call')
  })

  it('extracts Notion blocks to Markdown (headings, bullets, code, quote)', () => {
    const blocks = JSON.stringify({
      results: [
        {
          type: 'heading_1',
          heading_1: { rich_text: [{ plain_text: 'Incident process' }] },
        },
        {
          type: 'paragraph',
          paragraph: { rich_text: [{ plain_text: 'Sev1 pages the on-call.' }] },
        },
        {
          type: 'bulleted_list_item',
          bulleted_list_item: { rich_text: [{ plain_text: 'declare first' }] },
        },
        {
          type: 'code',
          code: { language: 'sql', rich_text: [{ plain_text: 'select 1' }] },
        },
        { type: 'quote', quote: { rich_text: [{ plain_text: 'blameless' }] } },
      ],
    })
    const extracted = extractDocsMarkdown({ provider: 'notion', body: blocks })
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.markdown).toContain('# Incident process')
    expect(extracted.markdown).toContain('Sev1 pages the on-call.')
    expect(extracted.markdown).toContain('- declare first')
    expect(extracted.markdown).toContain('```sql')
    expect(extracted.markdown).toContain('> blameless')
  })

  it('extracts the Google Docs document JSON to Markdown (headings, paragraphs, links)', () => {
    const doc = JSON.stringify({
      body: {
        content: [
          {
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ textRun: { content: 'Architecture' } }],
            },
          },
          {
            paragraph: {
              elements: [
                { textRun: { content: 'The ' } },
                {
                  textRun: {
                    content: 'diagram',
                    textStyle: { link: { url: 'https://example.com/d' } },
                  },
                },
                { textRun: { content: ' lives in Drive.' } },
              ],
            },
          },
        ],
      },
    })
    const extracted = extractDocsMarkdown({ provider: 'google-docs', body: doc })
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.markdown).toContain('# Architecture')
    expect(extracted.markdown).toContain('[diagram](https://example.com/d)')
    expect(extracted.markdown).toContain(' lives in Drive.')
  })

  it('refuses malformed bodies and flags extraction truncation honestly', () => {
    expect(extractDocsMarkdown({ provider: 'confluence', body: '' })).toEqual({
      ok: false,
      reason: 'empty-body',
    })
    expect(extractDocsMarkdown({ provider: 'notion', body: 'not json' })).toEqual({
      ok: false,
      reason: 'invalid-json',
    })
    expect(extractDocsMarkdown({ provider: 'google-docs', body: '{}' })).toEqual({
      ok: false,
      reason: 'unexpected-shape',
    })
    const manyLines = Array.from(
      { length: DOCS_EXTRACT_LINES_MAX + 10 },
      (_, i) => `<p>line ${String(i)}</p>`
    ).join('')
    const truncated = extractDocsMarkdown({ provider: 'confluence', body: manyLines })
    expect(truncated.ok).toBe(true)
    if (!truncated.ok) return
    expect(truncated.truncated).toBe(true)
  })
})

describe("M169 acceptance: 'Attached content includes provenance.'", () => {
  it('renders the attach block with provider, source URL citation and fetched-at stamp', () => {
    const block = renderDocsAttachBlock({
      provider: 'confluence',
      title: 'Deploy runbook',
      url: 'https://acme.atlassian.net/spaces/ENG/pages/1',
      fetchedAt: NOW,
      markdown: '## Deploy\n\nRun the switch.',
    })
    expect(block).toContain('Deploy runbook')
    expect(block).toContain('https://acme.atlassian.net/spaces/ENG/pages/1')
    expect(block).toContain('Confluence')
    expect(block).toContain(new Date(NOW).toISOString())
    expect(block).toContain('## Deploy')
    // "Citations back to source URLs." — the citation line closes the
    // fenced content (the literal block ends with the fence run).
    expect(block).toContain('\n\n> Source: https://acme.atlassian.net/spaces/ENG/pages/1\n')
    expect(block).toContain('```markdown')
  })

  it('keeps the block collision-safe when the extracted markdown contains fences', () => {
    const block = renderDocsAttachBlock({
      provider: 'notion',
      title: 'Code-heavy page',
      url: 'https://notion.so/n1',
      fetchedAt: NOW,
      markdown: '````\nalready fenced\n````',
    })
    // The fence run must exceed any backtick run inside the payload.
    expect(block).toContain('`````')
    expect(block).toContain('already fenced')
  })

  it('caps the attach payload and flags the truncation', () => {
    const huge = 'x'.repeat(DOCS_ATTACH_CHARS_MAX + 1)
    const block = renderDocsAttachBlock({
      provider: 'google-docs',
      title: 'Big doc',
      url: 'https://docs.google.com/g1',
      fetchedAt: NOW,
      markdown: huge,
    })
    expect(block.length).toBeLessThan(DOCS_ATTACH_CHARS_MAX + 2000)
    expect(block).toContain('omitted')
  })
})

describe("M169 scope: 'Caching with TTL.'", () => {
  it('answers fresh inside the TTL and stale after it', () => {
    const fresh = planDocsCacheRead({ cachedAt: NOW - DOCS_CACHE_TTL_MS + 1000, now: NOW })
    expect(fresh).toEqual({ ok: true })
    const stale = planDocsCacheRead({ cachedAt: NOW - DOCS_CACHE_TTL_MS - 1, now: NOW })
    expect(stale).toEqual({ ok: false, reason: 'cache-stale' })
  })

  it('keys entries per provider and refuses oversized bodies', () => {
    expect(docsCacheKey('confluence', '98765')).toBe('docs-cache/confluence/98765')
    expect(DOCS_CACHE_KEY_PREFIX).toBe('docs-cache/')
    const entry = planDocsCacheWrite({
      provider: 'notion',
      docId: 'n1',
      title: 'Postmortems',
      url: 'https://notion.so/n1',
      markdown: 'x'.repeat(DOCS_ATTACH_CHARS_MAX + 1),
      now: NOW,
    })
    expect(entry).toEqual({ ok: false, reason: 'oversized' })
    const okEntry = planDocsCacheWrite({
      provider: 'notion',
      docId: 'n1',
      title: 'Postmortems',
      url: 'https://notion.so/n1',
      markdown: 'content',
      now: NOW,
    })
    expect(okEntry.ok).toBe(true)
  })

  it('evicts the oldest entries beyond the cache cap', () => {
    const entries = Array.from({ length: DOCS_CACHE_ENTRIES_MAX + 2 }, (_, i) => ({
      key: docsCacheKey('confluence', String(i)),
      cachedAt: NOW + i,
    }))
    const evicted = planDocsCacheWrite({
      provider: 'confluence',
      docId: 'new',
      title: 'New',
      markdown: 'content',
      now: NOW + DOCS_CACHE_ENTRIES_MAX + 5,
      existing: entries.map((e) => ({ key: e.key, cachedAt: e.cachedAt })),
    })
    expect(evicted.ok).toBe(true)
    if (!evicted.ok) return
    expect(evicted.evictKeys).toContain(docsCacheKey('confluence', '0'))
    expect(evicted.evictKeys).toContain(docsCacheKey('confluence', '1'))
    expect(evicted.evictKeys).not.toContain(docsCacheKey('confluence', 'new'))
  })
})

describe("M169 acceptance: 'Revoking access removes cached content.'", () => {
  it('purges exactly the revoked provider cache entries', () => {
    const keys = [
      docsCacheKey('confluence', '1'),
      docsCacheKey('confluence', '2'),
      docsCacheKey('notion', 'n1'),
      'unrelated-key',
    ]
    const purge = planDocsRevokePurge({ provider: 'confluence', keys })
    expect(purge).toEqual({
      ok: true,
      purgeKeys: [docsCacheKey('confluence', '1'), docsCacheKey('confluence', '2')],
    })
    const empty = planDocsRevokePurge({ provider: 'google-docs', keys })
    expect(empty).toEqual({ ok: true, purgeKeys: [] })
  })

  it('bounds the rows a provider fetches content for (explicit selection, budgeted)', () => {
    expect(DOCS_PROVIDER_ROWS_MAX).toBeGreaterThanOrEqual(1)
    expect(DOCS_PROVIDER_ROWS_MAX).toBeLessThanOrEqual(5)
  })
})
