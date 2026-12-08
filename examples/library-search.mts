/**
 * M109 example — the library search engine without a browser.
 *
 * Drives the pure tables the background route and the library panel share:
 * the inverted-index tokenizer (light multilingual stemming + stopwords +
 * CJK bigrams), the BM25 ranking over the runtime index, the incremental
 * content-hash update, the filter set, the hybrid fusion with the M106
 * embeddings ("Semantic hits surface paraphrased matches in eval" — M109
 * acceptance criterion 2), and the bounded snippet with highlight ranges
 * ("Result previews with highlighted matches" — the panel renders the
 * ranges as <mark>).
 *
 * A real deployment keeps the index warm in the background service worker
 * (updateLibraryIndex per call) and reads the semantic vectors from the
 * sealed `vexel:embeddings:v1` store; this example runs the identical pure
 * path over an in-memory corpus.
 *
 * Run: node examples/library-search.mts
 */
import {
  buildLibraryIndex,
  searchLibrary,
  snippetForQuery,
  tokenizeForSearch,
  updateLibraryIndex,
  type LibraryThreadV1,
} from '../packages/extension/src/features/library-search.ts'
import {
  embedChunks,
  chunkText,
  quantizeEmbedding,
} from '../packages/extension/src/features/embeddings.ts'

// 1. The tokenizer: inflections fold, stopwords drop, CJK runs become
// overlapping bigrams.
console.log(
  'stems for "Running failed tests quickly":',
  tokenizeForSearch('Running failed tests quickly').join(', ')
)
console.log('stems for "索引优化":', tokenizeForSearch('索引优化').join(', '))

// 2. A small corpus of library threads (id, title, capturedAt).
const CORPUS: Array<{
  id: string
  title: string
  capturedAt: number
  tags?: string[]
  code?: boolean
}> = [
  { id: 'lib-1', title: 'database restore: optimizing the recovery pipeline', capturedAt: 100 },
  { id: 'lib-2', title: 'optimization tips for the query planner', capturedAt: 200 },
  { id: 'lib-3', title: 'automate the backups before deploys', capturedAt: 300, code: true },
  { id: 'lib-4', title: 'backup job checklist and retention', capturedAt: 400 },
  { id: 'lib-5', title: 'css cascade layers and specificity conflicts', capturedAt: 500 },
]

const threads: LibraryThreadV1[] = CORPUS.map((entry) => ({
  id: entry.id,
  title: entry.title,
  capturedAt: entry.capturedAt,
  updatedAt: entry.capturedAt,
  sourceUrl: null,
  modelLabel: null,
  turns: [
    {
      id: entry.id + '-turn-0',
      prompt: entry.title,
      blocks: [
        { kind: 'text', text: entry.title + ' — the thread walks through the details.' },
        ...(entry.code
          ? [{ kind: 'code' as const, language: 'sql', text: 'SELECT id FROM backups;' }]
          : []),
      ],
      attachments: [],
    },
  ],
  tags: entry.tags ?? [],
  collection: null,
  pinned: false,
  archived: false,
  contentHash: 'hash-' + entry.id,
  turnCount: 1,
  sizeBytes: 500,
}))

// 3. The index + BM25 full-text search over the filter set.
const index = buildLibraryIndex(threads)
const fts = searchLibrary(threads, index, 'restore checklist', {
  filters: { view: 'all' },
  limit: 5,
})
console.log('BM25 "restore checklist":')
for (const hit of fts.hits) {
  console.log('  ' + hit.id, '· fts', hit.score.fts.toFixed(2), '·', hit.title)
}

// 4. The incremental update (content-hash keyed — only changed docs
// re-post; unchanged docs keep their slot).
const renamed = threads.map((t) =>
  t.id === 'lib-4'
    ? {
        ...t,
        title: 'backup job checklist with the retention schedule',
        contentHash: 'hash-lib-4-v2',
      }
    : t
)
const update = updateLibraryIndex(index, renamed)
console.log(
  'incremental update: added',
  update.added,
  '· updated',
  update.updated,
  '· removed',
  update.removed
)

// 5. The hybrid fusion: the paraphrase the light stemmer cannot fold
// (optimization/optimizing) is invisible to BM25 and surfaces through the
// M106 embeddings ("Semantic hits surface paraphrased matches in eval").
const semantic = new Map(
  threads.map((t) => [
    t.id,
    quantizeEmbedding(embedChunks(chunkText(t.title)), 'bundled-hashed-v1'),
  ])
)
const hybrid = searchLibrary(threads, update.index, 'optimization', {
  semantic,
  semanticQuery: quantizeEmbedding(embedChunks(chunkText('optimization')), 'bundled-hashed-v1'),
  limit: 5,
})
console.log('hybrid "optimization" (BM25 + M106 cosine):')
for (const hit of hybrid.hits) {
  console.log(
    '  ' + hit.id,
    '· fts',
    hit.score.fts.toFixed(2),
    '· sem',
    hit.score.semantic.toFixed(3),
    '·',
    hit.title
  )
}

// 6. The snippet with highlight ranges (the panel renders <mark>).
const target = threads[0]!
const snippet = snippetForQuery(target, 'restore recovery')
if (snippet) {
  console.log('snippet:', JSON.stringify(snippet.text))
  console.log('ranges:', JSON.stringify(snippet.ranges))
}
