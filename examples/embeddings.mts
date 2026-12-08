/**
 * M106 example — the local embedding layer without a browser.
 *
 * Drives the pure decision tables the background routes and the model
 * manager share: the hashing embedder (tokenizer → feature hashing → L2
 * norm), int8 quantization with the scale-cancelling cosine, the versioned
 * `vexel.embeddings/v1` store, and the re-embed migration planner
 * ("Model upgrade triggers background re-embed with progress" — M106
 * acceptance criterion 3), plus the retrieval-quality harness
 * ("Retrieval recall@10 ≥ target on the eval set" — acceptance criterion 2).
 *
 * The bundled engine is pure arithmetic — no model weights, no network
 * (the neural tier stays a maintainer-gated dependency decision per
 * ROADMAP §11.7). A real deployment embeds inside a Worker
 * (embeddings-worker.ts) driven by the manager (embeddings-manager.ts);
 * this example runs the identical pure path inline.
 *
 * Run: node examples/embeddings.mts
 */
import {
  chunkText,
  cosineQuantized,
  embedChunks,
  emptyEmbeddingStore,
  parseEmbeddingsJson,
  planEmbedRun,
  planReEmbedBatch,
  quantizeEmbedding,
  runRetrievalEval,
  threadEmbeddingText,
  tokenizeForEmbedding,
  upsertEmbedding,
} from '../packages/extension/src/features/embeddings.ts'

// 1. The tokenizer: words + boundary trigrams + CJK bigrams.
const tokens = tokenizeForEmbedding('Postgres index tuning')
console.log('tokens for "Postgres index tuning":')
console.log(' ', tokens.slice(0, 8).join(', '), '… (' + tokens.length + ' features)')

// 2. The sync gate: opt-in off → refused; battery-low → governor blocks.
const off = planEmbedRun({
  enabled: false,
  texts: ['x'],
  governor: { battery: null, saveData: false },
})
const governed = planEmbedRun({
  enabled: true,
  texts: ['x'],
  governor: { battery: { level: 0.15, charging: false }, saveData: false },
})
const okRun = planEmbedRun({
  enabled: true,
  texts: ['x'],
  governor: { battery: null, saveData: false },
})
console.log(
  'planEmbedRun off/governed/ok:',
  JSON.stringify(off),
  JSON.stringify(governed),
  JSON.stringify(okRun)
)

// 3. Embed + quantize + cosine: related texts rank above unrelated ones.
const doc = 'Postgres partial index tuning for JSONB queries with GIN indexes.'
const related = 'Tuning Postgres indexes: partial and GIN for JSONB queries.'
const unrelated = 'Chrome MV3 service worker alarms and idle lifecycle.'
const vecOf = (text: string) => quantizeEmbedding(embedChunks(chunkText(text)), 'bundled-hashed-v1')
const vDoc = vecOf(doc)
const vRelated = vecOf(related)
const vUnrelated = vecOf(unrelated)
console.log(
  'cosine(doc, related) =',
  cosineQuantized(vDoc, vRelated).toFixed(3),
  '> cosine(doc, unrelated) =',
  cosineQuantized(vDoc, vUnrelated).toFixed(3)
)
console.log('vector bytes at rest (int8 base64):', vDoc.vec.length)

// 4. The versioned store: upsert, round-trip, re-embed migration.
let store = emptyEmbeddingStore('bundled-hashed-v0')
const ids = ['lib-0', 'lib-1', 'lib-2']
for (const id of ids) {
  store = upsertEmbedding(store, {
    id,
    source: 'library',
    ...vDoc,
    // The store was built by the PREVIOUS model version — the migration
    // case the re-embed planner exists for.
    model: 'bundled-hashed-v0',
    chunks: 1,
    updatedAt: 0,
  })
}
const parsed = parseEmbeddingsJson(JSON.parse(JSON.stringify(store)))
console.log(
  'store round-trip:',
  parsed.ok ? 'ok' : 'refused',
  '· model tag:',
  parsed.ok ? parsed.store.model : '—'
)

// Acceptance 3: a model upgrade flips EVERY entry to todo and hands out
// bounded batches with progress; progress is derived from the store, so it
// marches across calls (the manager persists each batch).
const TARGET = { model: 'bundled-hashed-v1', sourceIds: ids }
const batchSize = 2
for (let round = 1; ; round++) {
  const plan = planReEmbedBatch(store, TARGET, batchSize)
  console.log(
    're-embed round',
    round + ':',
    'batch [' + plan.batch.join(', ') + ']',
    '·',
    plan.done + '/' + plan.total,
    '(' + Math.round(plan.percent * 100) + '%)'
  )
  if (plan.complete) break
  for (const id of plan.batch) {
    store = upsertEmbedding(store, {
      id: id!,
      source: 'library',
      ...vDoc,
      model: TARGET.model,
      chunks: 1,
      updatedAt: 1,
    })
  }
}

// 5. The retrieval harness (acceptance 2): recall@10 over a topical corpus.
const corpus = [
  { id: 'db-1', text: 'Postgres partial index tuning for JSONB queries with GIN indexes' },
  { id: 'db-2', text: 'SQLite WAL checkpoint tuning and page cache sizing' },
  { id: 'net-1', text: 'TCP congestion control: cubic vs bbr window growth' },
  { id: 'ts-1', text: 'TypeScript conditional types and template literal inference' },
  { id: 'css-1', text: 'CSS cascade layers and specificity conflict resolution' },
  { id: 'sec-1', text: 'Content Security Policy nonce-based script allowlists' },
  { id: 'git-1', text: 'Git rebase vs merge workflows and conflict resolution' },
  { id: 'perf-1', text: 'Benchmark methodology: p95 latency and warmup iterations' },
  { id: 'mv3-1', text: 'Chrome MV3 service worker lifecycle and event-driven wakeups' },
  { id: 'mv3-2', text: 'Chrome extension content script isolation and world types' },
]
const cases = [
  { query: 'tuning indexes for json queries', relevantIds: ['db-1'] },
  { query: 'congestion control algorithms compared', relevantIds: ['net-1'] },
  { query: 'conditional types inference rules', relevantIds: ['ts-1'] },
  { query: 'cascade layers specificity', relevantIds: ['css-1'] },
  { query: 'rebase merge conflicts', relevantIds: ['git-1'] },
  { query: 'latency benchmark warmup', relevantIds: ['perf-1'] },
  { query: 'service worker lifecycle wakeups', relevantIds: ['mv3-1'] },
]
const report = runRetrievalEval(cases, corpus, 10)
console.log(
  'retrieval recall@' + report.k + ' =',
  report.recall.toFixed(2),
  '(' + report.hits + '/' + report.possible + ' relevant hits)'
)

// 6. The thread → text seam (library threads are the first source kind).
const text = threadEmbeddingText({
  title: 'Fix the flaky integration suite',
  turns: [
    {
      prompt: 'Why does the integration suite flake on CI?',
      blocks: [{ text: 'The suite shares a database between workers.' }],
    },
  ],
})
console.log('threadEmbeddingText bytes:', text.length)
