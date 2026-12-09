/**
 * M127 example — the snippet library without a browser.
 *
 * Drives the pure seam the toolbar, the panel, the palette and the
 * background share: the save decision table with the content-hash dedupe
 * ("Duplicates flagged." — the verdict answers the EXISTING id), the
 * language/content auto-tagging, the {{name}} variable seam with the
 * all-or-nothing expansion ("Insert preserves exact content."), the
 * scored search over the store cap ("Search p95 < 30 ms." — measured by
 * packages/extension/bench/snippet-library.bench.ts) and the fail-closed
 * vexel.snippets/v1 round-trip.
 *
 * Run: node examples/snippet-library.mts
 */
import {
  expandSnippet,
  parseSnippetsJson,
  planSaveSnippet,
  planSnippetAct,
  searchSnippets,
  serializeSnippetsJson,
  snippetVariables,
  type SnippetV1,
} from '../packages/extension/src/features/snippet-library.ts'

const NOW = 1_700_000_000_000

console.log('== M127 snippet library ==')
let store: SnippetV1[] = []

// 1. Saves: auto-tags, titles, and the duplicate verdict.
const first = planSaveSnippet(
  store,
  {
    content:
      'const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };',
    kind: 'code',
    language: 'ts',
    now: NOW,
  },
  { now: NOW }
)
if ('refused' in first) throw new Error('unexpected refusal')
store = first.snippets
console.log('  saved:', first.added[0]!.title, '· auto-tags:', first.added[0]!.autoTags.join(', '))

const dupe = planSaveSnippet(
  store,
  { content: store[0]!.content, kind: 'code', language: 'ts', now: NOW + 1 },
  { now: NOW + 1 }
)
if ('refused' in dupe) throw new Error('unexpected refusal')
console.log(
  '  re-save of identical bytes → duplicates:',
  dupe.duplicates.map((d) => d.existingId).join(', '),
  '· store still',
  dupe.snippets.length,
  'row(s)'
)

const prompt = planSaveSnippet(
  store,
  {
    content: 'Review {{file}} for race conditions and summarize the findings in {{language}}.',
    kind: 'prompt',
    now: NOW + 2,
  },
  { now: NOW + 2 }
)
if ('refused' in prompt) throw new Error('unexpected refusal')
store = prompt.snippets
console.log(
  '  saved:',
  prompt.added[0]!.title,
  '· variables:',
  snippetVariables(prompt.added[0]!.content).join(', ')
)

// 2. The all-or-nothing expansion ("Insert preserves exact content.").
const partial = expandSnippet(store[1]!.content, { file: 'src/auth.ts' })
console.log(
  '  partial expansion refused:',
  partial.ok === false,
  '· missing:',
  partial.ok === false ? partial.missing.join(', ') : '—'
)
const full = expandSnippet(store[1]!.content, { file: 'src/auth.ts', language: 'German' })
console.log('  full expansion:', full.ok ? full.text : '—')
console.log('  unexpanded insert stays byte-verbatim:', expandSnippet(store[0]!.content, {}).ok)

// 3. The scored search ("Search p95 < 30 ms." — correctness half).
const hits = searchSnippets(store, 'debounce')
console.log('  search "debounce" →', hits.map((s) => s.title).join(' | '))
const used = planSnippetAct(store, store[0]!.id, 'use', undefined, NOW + 3)
console.log(
  '  after one insert, usageCount:',
  used[0]!.usageCount,
  '· recency ledger drives the empty-query ranking'
)

// 4. The fail-closed bundle round-trip.
const doc = serializeSnippetsJson(used, NOW + 4)
const parsed = parseSnippetsJson(JSON.parse(JSON.stringify(doc)))
console.log(
  '  round-trip ok:',
  parsed.ok,
  parsed.ok ? '· rows preserved:' + parsed.snippets.length : '· reason: ' + parsed.reason
)
console.log(
  '  corrupt row refused:',
  parseSnippetsJson({ schema: doc.schema, snippets: [{ broken: true }] }).ok === false
)
