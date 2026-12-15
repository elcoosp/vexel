/**
 * M169 bench — the docs-provider engine under the plan's shapes.
 *
 *   M169 (milestones/M169.md): "Search and attach pages with extraction
 *   to Markdown." / "Caching with TTL."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the three providers' request planners, the search
 * parsers over real-shape payloads, the bounded storage-format extractions
 * and the cache decisions are µs-to-low-ms scale — everything below an
 * interactive search keystroke, so the provider can never be the
 * bottleneck of a palette query.
 * Run: `pnpm bench` (root) or `node packages/core/bench/docs-providers.bench.ts`.
 */
import {
  DOCS_EXTRACT_LINES_MAX,
  docsCacheKey,
  extractDocsMarkdown,
  parseDocsSearch,
  planDocsCacheRead,
  planDocsCacheWrite,
  planDocsContent,
  planDocsSearch,
  renderDocsAttachBlock,
} from '../src/docs-providers.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const NOW = 1_700_000_000_000

// --- request planners ------------------------------------------------------

const searchSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planDocsSearch({
    provider: 'confluence',
    tokenRef: 'keychain:confluence',
    query: 'deploy runbook',
    site: 'https://acme.atlassian.net',
    limit: 6,
  })
  if (!planned.ok) throw new Error('fixture must plan')
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('confluence search plan', p95(searchSamples), 0.05)

const contentSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planDocsContent({
    provider: 'google-docs',
    tokenRef: 'keychain:google-docs',
    docId: 'doc-' + String(i),
  })
  if (!planned.ok) throw new Error('fixture must plan')
  contentSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('google docs content plan', p95(contentSamples), 0.05)

// --- search parsers ---------------------------------------------------------

const CONFLUENCE_BODY = JSON.stringify({
  results: Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    title: 'Page ' + String(i),
    _links: { webui: '/spaces/ENG/pages/' + String(i) },
  })),
})
const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseDocsSearch({
    provider: 'confluence',
    body: CONFLUENCE_BODY,
    limit: 10,
    site: 'https://acme.atlassian.net',
  })
  if (!parsed.ok) throw new Error('fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('confluence search parse', p95(parseSamples), 0.05)

// --- extraction (the heavy path — full-cap worst case) -----------------------

const STORAGE_PAGE = Array.from(
  { length: 800 },
  (_, i) =>
    '<h2>Section ' +
    String(i) +
    '</h2><p>Paragraph <strong>' +
    String(i) +
    '</strong> with a ' +
    '<a href="https://acme.atlassian.net/wiki/x/' +
    String(i) +
    '">link</a> and a list:</p>' +
    '<ul><li>item one</li><li>item two</li></ul>' +
    '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter>' +
    '<ac:plain-code-body><![CDATA[deploy --env prod --step ' +
    String(i) +
    ']]></ac:plain-code-body></ac:structured-macro>'
).join('')
const extractSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const extracted = extractDocsMarkdown({ provider: 'confluence', body: STORAGE_PAGE })
  if (!extracted.ok) throw new Error('fixture must extract')
  extractSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('confluence storage extraction (800 sections)', p95(extractSamples), 15)

const NOTION_BLOCKS = JSON.stringify({
  results: Array.from({ length: DOCS_EXTRACT_LINES_MAX / 2 }, (_, i) => ({
    type: 'paragraph',
    paragraph: { rich_text: [{ plain_text: 'Line ' + String(i) + ' of the runbook body.' }] },
  })),
})
const notionSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const extracted = extractDocsMarkdown({ provider: 'notion', body: NOTION_BLOCKS })
  if (!extracted.ok) throw new Error('fixture must extract')
  notionSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('notion blocks extraction (2000 blocks)', p95(notionSamples), 15)

// --- attach renderer + cache decisions ---------------------------------------

const attachSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const block = renderDocsAttachBlock({
    provider: 'notion',
    title: 'Postmortems',
    url: 'https://notion.so/n1',
    fetchedAt: NOW,
    markdown: NOTION_BLOCKS.length > 60000 ? NOTION_BLOCKS.slice(0, 60000) : NOTION_BLOCKS,
  })
  if (block === '') throw new Error('fixture must render')
  attachSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('attach render', p95(attachSamples), 5)

const cacheSamples: number[] = []
const existing = Array.from({ length: 50 }, (_, i) => ({
  key: docsCacheKey('confluence', String(i)),
  cachedAt: NOW + i,
}))
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const read = planDocsCacheRead({ cachedAt: NOW - 1, now: NOW })
  if (!read.ok) throw new Error('fixture must read')
  const write = planDocsCacheWrite({
    provider: 'confluence',
    docId: 'fresh',
    title: 'Fresh',
    markdown: 'content',
    now: NOW,
    existing,
  })
  if (!write.ok) throw new Error('fixture must write')
  cacheSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('cache read+write (50 entries)', p95(cacheSamples), 0.1)

console.log(ok ? '  OK' : '  FAIL')
if (!ok) process.exit(1)
