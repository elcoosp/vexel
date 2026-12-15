/**
 * M169 example — the docs providers without a browser.
 *
 * Walks the milestone the plan scopes ("Provide read-only providers for
 * knowledge bases with OAuth handled by the companion." with the
 * acceptance bar "Read-only scopes only." / "Attached content includes
 * provenance." / "Revoking access removes cached content."):
 *
 *   1. the provider table — real API bases, the documented read-only
 *      scopes and Notion's honest capability note;
 *   2. the per-provider request plans (search + page body) with the
 *      authorization value BY REFERENCE (the M86 keychain never rides);
 *   3. the search parsers turning canned responses into page items;
 *   4. the bounded extractions to Markdown (Confluence storage XHTML,
 *      Notion blocks, the Google Docs document JSON);
 *   5. the provenance attach block with the trailing Source citation;
 *   6. the TTL cache decisions and the revoke purge plan.
 *
 * Run: node examples/docs-providers.mts
 */
import {
  DOCS_PROVIDERS,
  docsCacheKey,
  docsContentPayload,
  extractDocsMarkdown,
  parseDocsSearch,
  planDocsCacheRead,
  planDocsCacheWrite,
  planDocsContent,
  planDocsRevokePurge,
  planDocsSearch,
  renderDocsAttachBlock,
} from '../packages/core/src/docs-providers.ts'

const NOW = Date.parse('2026-12-15T12:00:00Z')

// 1. The provider table.
console.log('1. the provider table')
for (const id of ['confluence', 'notion', 'google-docs'] as const) {
  const provider = DOCS_PROVIDERS[id]
  console.log(
    '   ' +
      id.padEnd(12) +
      (provider.apiBase ?? '(per-user site / two hosts)').padEnd(28) +
      'scopes: ' +
      (provider.scopes.length > 0 ? provider.scopes.join(', ') : (provider.scopeNote ?? ''))
  )
}

// 2. The request plans — reference auth, never token bytes.
console.log('2. the request plans (search + page body, authorization BY REFERENCE)')
const confluenceSearch = planDocsSearch({
  provider: 'confluence',
  tokenRef: 'keychain:confluence',
  query: 'deploy runbook',
  site: 'https://acme.atlassian.net',
})
if (!confluenceSearch.ok) throw new Error('fixture must plan')
console.log('   confluence search : ' + confluenceSearch.method + ' ' + confluenceSearch.url)
const confluenceBody = planDocsContent({
  provider: 'confluence',
  tokenRef: 'keychain:confluence',
  docId: '98765',
  site: 'https://acme.atlassian.net',
})
if (!confluenceBody.ok) throw new Error('fixture must plan')
console.log('   confluence page   : GET ' + confluenceBody.url)
const notionContent = planDocsContent({
  provider: 'notion',
  tokenRef: 'keychain:notion',
  docId: 'page-1',
})
if (!notionContent.ok) throw new Error('fixture must plan')
console.log('   notion page       : GET ' + notionContent.url)
console.log('   authorization     : ' + confluenceSearch.authorization)

// 3. The search parser over a canned Confluence response.
console.log('3. the search parser')
const searchBody = JSON.stringify({
  results: [
    { id: '98765', title: 'Deploy runbook', _links: { webui: '/spaces/ENG/pages/98765' } },
    { id: '98766', title: 'Onboarding', _links: { webui: '/spaces/ENG/pages/98766' } },
  ],
})
const parsed = parseDocsSearch({
  provider: 'confluence',
  body: searchBody,
  site: 'https://acme.atlassian.net',
})
if (!parsed.ok) throw new Error('fixture must parse')
for (const item of parsed.items) {
  console.log('   ' + item.id.padEnd(8) + item.title.padEnd(16) + (item.url ?? '(no url)'))
}

// 4. The bounded extraction (Confluence storage XHTML → Markdown).
console.log('4. the bounded extraction (storage XHTML → Markdown)')
const storageBody =
  '<h2>Deploy</h2><p>Run the <strong>blue-green</strong> switch, see ' +
  '<a href="https://acme.atlassian.net/wiki/x/A">the runbook</a>.</p>' +
  '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter>' +
  '<ac:plain-code-body><![CDATA[deploy --env prod]]></ac:plain-code-body></ac:structured-macro>' +
  '<ul><li>check dashboards</li></ul>'
const content = docsContentPayload(
  'confluence',
  JSON.stringify({ body: { storage: { value: storageBody } } })
)
if (!content.ok) throw new Error('fixture must select the payload')
const extracted = extractDocsMarkdown({ provider: 'confluence', body: content.payload })
if (!extracted.ok) throw new Error('fixture must extract')
console.log(
  extracted.markdown
    .split('\n')
    .map((line) => '   | ' + line)
    .join('\n')
)

// 5. The provenance attach block (citation back to the source URL).
console.log('5. the provenance attach block')
const block = renderDocsAttachBlock({
  provider: 'confluence',
  title: 'Deploy runbook',
  url: 'https://acme.atlassian.net/spaces/ENG/pages/98765',
  fetchedAt: NOW,
  markdown: extracted.markdown,
})
console.log(
  block
    .split('\n')
    .map((line) => '   | ' + line)
    .join('\n')
)

// 6. The TTL cache + the revoke purge.
console.log('6. the TTL cache and the revoke purge')
const write = planDocsCacheWrite({
  provider: 'confluence',
  docId: '98765',
  title: 'Deploy runbook',
  url: 'https://acme.atlassian.net/spaces/ENG/pages/98765',
  markdown: extracted.markdown,
  now: NOW,
  existing: [{ key: docsCacheKey('confluence', '1'), cachedAt: NOW - 1 }],
})
if (!write.ok) throw new Error('fixture must write')
console.log('   cache key    : ' + docsCacheKey('confluence', '98765'))
console.log(
  '   fresh read   : ' + JSON.stringify(planDocsCacheRead({ cachedAt: NOW, now: NOW + 1 }))
)
console.log(
  '   stale read   : ' + JSON.stringify(planDocsCacheRead({ cachedAt: NOW - 601_000, now: NOW }))
)
console.log('   evicts       : ' + JSON.stringify(write.evictKeys))
const purge = planDocsRevokePurge({
  provider: 'confluence',
  keys: [docsCacheKey('confluence', '98765'), docsCacheKey('notion', 'page-1'), 'unrelated'],
})
console.log('   revoke purge : ' + JSON.stringify(purge.purgeKeys))
