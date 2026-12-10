/**
 * library-search — the M109 pure library search layer.
 *
 *   M109 (milestones/M109.md): "Search across the library with full-text
 *   (FTS in WASM SQLite or custom inverted index) and semantic ranking,
 *   with filters and keyboard-first UI via `>` in the palette."
 *   Acceptance criteria pinned here:
 *   - "Query p95 < 50 ms over 5k threads." → BM25 over a custom inverted
 *     index (stopwords + light multilingual stemming keep the posting
 *     lists short); measured by library-search.bench.ts.
 *   - "Semantic hits surface paraphrased matches in eval." → the hybrid
 *     ranker fuses the full-text ranking with the M106 embedding cosine
 *     (reciprocal rank fusion); the unit suite pins the eval where the
 *     word-family paraphrase the light stemmer cannot fold outranks the
 *     term-frequency distractor BM25 picks.
 *   - "Index rebuild < 30 s for 5k threads." → buildLibraryIndex, measured
 *     by the same bench.
 *
 * Pure logic only (no chrome.*, no DOM, no Worker — the thread-library.ts
 * discipline): the background route keeps the runtime index warm with
 * updateLibraryIndex (content-hash keyed, no re-tokenizing unchanged
 * docs) and the panel renders the snippet highlight ranges.
 *
 * Privacy model: the index is RUNTIME state built from the already-sealed
 * library (no new at-rest key — the M109 rebuild budget makes persistence
 * unnecessary); snippets ride the extension-internal rpc wire exactly like
 * the thread summaries, never leaving the device.
 */
import type { ExportBlock } from '@vexel/core'
import type { LibraryThreadV1 } from './thread-library.ts'
import { cosineQuantized, threadEmbeddingText, type CosineShape } from './embeddings.ts'

// ---------------------------------------------------------------------------
// Tokenizer: words + CJK bigrams + light multilingual stemming + stopwords
// ---------------------------------------------------------------------------

export const LIBRARY_INDEX_SCHEMA = 'vexel.library-index/v1'
export const LIBRARY_INDEX_TOKENIZER = 'library-search-v1'

const WORD_RE = /[\p{L}\p{N}]+/gu

function hasIdeograph(word: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)
}

/**
 * The shared stopword set (en + de/es/fr/it/pt essentials): dropped from
 * BOTH documents and queries so the high-df terms never dominate BM25.
 */
const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'to',
  'in',
  'for',
  'on',
  'with',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'this',
  'that',
  'it',
  'its',
  'as',
  'at',
  'by',
  'from',
  'not',
  'but',
  'we',
  'you',
  'your',
  'i',
  'me',
  'my',
  'they',
  'them',
  'their',
  'he',
  'she',
  'do',
  'does',
  'did',
  'how',
  'what',
  'why',
  'when',
  'which',
  'can',
  'will',
  'would',
  'should',
  'could',
  'if',
  'then',
  'than',
  'so',
  'there',
  'here',
  'has',
  'have',
  'had',
  'about',
  'into',
  'over',
  'der',
  'die',
  'das',
  'und',
  'oder',
  'ein',
  'eine',
  'ist',
  'sind',
  'war',
  'nicht',
  'mit',
  'auf',
  'f' + '\u00fc' + 'r', // the umlaut stopword via escape (M0.3 BUG-31: no accented literals)
  'von',
  'den',
  'dem',
  'des',
  'auch',
  'als',
  'wie',
  'aus',
  'bei',
  'nach',
  'vor',
  'zur',
  'zum',
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'y',
  'o',
  'de',
  'del',
  'por',
  'para',
  'con',
  'es',
  'son',
  'the',
  'le',
  'les',
  'un',
  'une',
  'et',
  'ou',
  'dans',
  'sur',
  'pour',
  'avec',
  'est',
  'pas',
  'qui',
  'que',
  'des',
  'du',
  'au',
  'aux',
  'ce',
  'cette',
  'il',
  'elle',
  'il',
  'o',
  'a',
  'e',
  'di',
  'da',
  'per',
  'con',
  'non',
  'che',
  'gli',
  'una',
  'os',
  'as',
  'dos',
  'das',
  'um',
  'uma',
  'e',
  'ou',
  'de',
  'para',
  'com',
  'por',
])

/**
 * The light suffix table (first match wins; guards keep stems ≥ 3-4 chars).
 * Conservative on purpose: BM25 covers exact stems, the M106 embedding's
 * boundary trigrams cover the word-family variants the table cannot fold
 * (optimization/optimizing, automatically/automated) — that split is the
 * honest division of labor the hybrid ranker fuses.
 */
const STEMS: Array<{
  suffix: string
  minWord: number
  replace: string
  minStem: number
  collapse?: boolean
}> = [
  { suffix: 'ingly', minWord: 8, replace: '', minStem: 4, collapse: true },
  { suffix: 'edly', minWord: 7, replace: '', minStem: 4, collapse: true },
  { suffix: 'ation', minWord: 8, replace: 'at', minStem: 4 },
  { suffix: 'ies', minWord: 5, replace: 'y', minStem: 3 },
  { suffix: 'sses', minWord: 6, replace: 'ss', minStem: 3 },
  { suffix: 'ing', minWord: 6, replace: '', minStem: 3, collapse: true },
  { suffix: 'ed', minWord: 5, replace: '', minStem: 3, collapse: true },
  { suffix: 'ly', minWord: 6, replace: '', minStem: 3 },
  { suffix: 'es', minWord: 5, replace: '', minStem: 3 },
  { suffix: 'ers', minWord: 6, replace: '', minStem: 4 },
  { suffix: 'en', minWord: 5, replace: '', minStem: 3 },
  { suffix: 'er', minWord: 6, replace: '', minStem: 4 },
  { suffix: 'st', minWord: 6, replace: '', minStem: 4 },
  { suffix: 'te', minWord: 5, replace: '', minStem: 4 },
  { suffix: 'n', minWord: 5, replace: '', minStem: 4 },
  { suffix: 'e', minWord: 5, replace: '', minStem: 4 },
  { suffix: 's', minWord: 4, replace: '', minStem: 3 },
]

function lightStem(word: string): string {
  for (const rule of STEMS) {
    if (word.length < rule.minWord || !word.endsWith(rule.suffix)) continue
    let stem = word.slice(0, word.length - rule.suffix.length) + rule.replace
    if (stem.length < rule.minStem) continue
    if (rule.collapse) {
      stem = stem.replace(/([bcdfghjklmnpqrstvwxz])\1$/, '$1')
    }
    return stem
  }
  return word
}

/**
 * The index-side tokenizer: lowercase words (Unicode), CJK runs as
 * overlapping bigrams, stopwords dropped, the light stemmer applied.
 */
export function tokenizeForSearch(text: string): string[] {
  const lowered = text.toLowerCase()
  const tokens: string[] = []
  for (const match of lowered.matchAll(WORD_RE)) {
    const word = match[0]
    if (word === undefined || STOPWORDS.has(word)) continue
    if (hasIdeograph(word)) {
      if (word.length === 1) {
        tokens.push(word)
        continue
      }
      for (let i = 0; i + 1 < word.length; i++) tokens.push(word.slice(i, i + 2))
      continue
    }
    tokens.push(lightStem(word))
  }
  return tokens
}

// ---------------------------------------------------------------------------
// The inverted index (BM25) with content-hash keyed incremental updates
// ---------------------------------------------------------------------------

export interface LibraryIndexDocV1 {
  id: string
  /** The thread's contentHash — the incremental-validity key. */
  hash: string
  /** Filtered token count (the BM25 length normalizer). */
  len: number
}

export interface LibraryIndexV1 {
  schema: typeof LIBRARY_INDEX_SCHEMA
  tokenizer: typeof LIBRARY_INDEX_TOKENIZER
  docs: LibraryIndexDocV1[]
  /** Per-doc stemmed term list — the update seam (no re-tokenizing). */
  docTerms: string[][]
  /** term → flat [docIdx, tf, docIdx, tf, …] pairs (doc indices sorted). */
  postings: Record<string, number[]>
  avgLen: number
}

export function createLibraryIndex(): LibraryIndexV1 {
  return {
    schema: LIBRARY_INDEX_SCHEMA,
    tokenizer: LIBRARY_INDEX_TOKENIZER,
    docs: [],
    docTerms: [],
    postings: {},
    avgLen: 0,
  }
}

function computeAvgLen(docs: readonly LibraryIndexDocV1[]): number {
  if (docs.length === 0) return 0
  let total = 0
  for (const doc of docs) total += doc.len
  return total / docs.length
}

/** One document's terms → postings pairs, appended to the index. */
function postDoc(index: LibraryIndexV1, docIdx: number, terms: readonly string[]): void {
  const tf = new Map<string, number>()
  for (const term of terms) tf.set(term, (tf.get(term) ?? 0) + 1)
  for (const [term, count] of tf) {
    const pairs = index.postings[term] ?? []
    pairs.push(docIdx, count)
    index.postings[term] = pairs
  }
}

/** Remove every posting pair of one docIdx (in-place, keeps order). */
function unpostDoc(index: LibraryIndexV1, docIdx: number, terms: readonly string[]): void {
  for (const term of new Set(terms)) {
    const pairs = index.postings[term]
    if (!pairs) continue
    const next: number[] = []
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      if (pairs[i] !== docIdx) {
        next.push(pairs[i]!, pairs[i + 1]!)
      }
    }
    if (next.length > 0) index.postings[term] = next
    else delete index.postings[term]
  }
}

/** Rebuild ALL postings from docTerms (removals shift doc indices). */
function rebuildPostings(index: LibraryIndexV1): void {
  index.postings = {}
  for (let docIdx = 0; docIdx < index.docs.length; docIdx++) {
    postDoc(index, docIdx, index.docTerms[docIdx] ?? [])
  }
}

export function buildLibraryIndex(threads: readonly LibraryThreadV1[]): LibraryIndexV1 {
  const index = createLibraryIndex()
  for (const thread of threads) {
    const terms = tokenizeForSearch(threadEmbeddingText(thread))
    index.docs.push({ id: thread.id, hash: thread.contentHash, len: terms.length })
    index.docTerms.push(terms)
  }
  rebuildPostings(index)
  index.avgLen = computeAvgLen(index.docs)
  return index
}

export interface LibraryIndexUpdate {
  index: LibraryIndexV1
  added: number
  updated: number
  removed: number
}

/**
 * Incremental indexing (M109 scope): content-hash keyed — unchanged docs
 * keep their slot untouched, changed docs are re-posted surgically from
 * their stored terms, removals trigger the cheap docTerms-based postings
 * rebuild (no re-tokenizing).
 */
export function updateLibraryIndex(
  index: LibraryIndexV1,
  threads: readonly LibraryThreadV1[]
): LibraryIndexUpdate {
  const next: LibraryIndexV1 = {
    schema: index.schema,
    tokenizer: index.tokenizer,
    docs: [...index.docs],
    docTerms: [...index.docTerms],
    postings: { ...index.postings },
    avgLen: index.avgLen,
  }
  const byId = new Map(next.docs.map((doc, docIdx) => [doc.id, docIdx]))
  let added = 0
  let updated = 0

  for (const thread of threads) {
    const docIdx = byId.get(thread.id)
    if (docIdx === undefined) {
      const terms = tokenizeForSearch(threadEmbeddingText(thread))
      next.docs.push({ id: thread.id, hash: thread.contentHash, len: terms.length })
      next.docTerms.push(terms)
      postDoc(next, next.docs.length - 1, terms)
      added += 1
      continue
    }
    if (next.docs[docIdx]!.hash !== thread.contentHash) {
      unpostDoc(next, docIdx, next.docTerms[docIdx] ?? [])
      const terms = tokenizeForSearch(threadEmbeddingText(thread))
      next.docs[docIdx] = { id: thread.id, hash: thread.contentHash, len: terms.length }
      next.docTerms[docIdx] = terms
      postDoc(next, docIdx, terms)
      updated += 1
    }
  }

  const liveIds = new Set(threads.map((t) => t.id))
  const removedIdx = next.docs
    .map((doc, docIdx) => (liveIds.has(doc.id) ? -1 : docIdx))
    .filter((i) => i >= 0)
  if (removedIdx.length > 0) {
    const keepDocs: LibraryIndexDocV1[] = []
    const keepTerms: string[][] = []
    for (let docIdx = 0; docIdx < next.docs.length; docIdx++) {
      if (!liveIds.has(next.docs[docIdx]!.id)) continue
      keepDocs.push(next.docs[docIdx]!)
      keepTerms.push(next.docTerms[docIdx] ?? [])
    }
    next.docs = keepDocs
    next.docTerms = keepTerms
    rebuildPostings(next)
  }
  next.avgLen = computeAvgLen(next.docs)
  return { index: next, added, updated, removed: removedIdx.length }
}

// ---------------------------------------------------------------------------
// BM25 scoring over the index
// ---------------------------------------------------------------------------

const BM25_K1 = 1.5
const BM25_B = 0.75

export interface FtsHit {
  docIdx: number
  id: string
  score: number
}

/**
 * BM25 over the inverted index, restricted to `allow` (the filtered
 * thread-id set) and capped at `limit` candidates.
 */
export function searchLibraryIndex(
  index: LibraryIndexV1,
  query: string,
  opts: { limit?: number; allow?: ReadonlySet<string> } = {}
): FtsHit[] {
  const limit = opts.limit ?? 200
  const terms = [...new Set(tokenizeForSearch(query))]
  if (terms.length === 0 || index.docs.length === 0) return []
  const total = index.docs.length
  const avgLen = index.avgLen > 0 ? index.avgLen : 1
  const scores = new Map<number, number>()
  for (const term of terms) {
    const pairs = index.postings[term]
    if (!pairs) continue
    const df = pairs.length / 2
    const idf = Math.log((total - df + 0.5) / (df + 0.5) + 1)
    if (idf <= 0) continue
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const docIdx = pairs[i]!
      const doc = index.docs[docIdx]!
      if (opts.allow && !opts.allow.has(doc.id)) continue
      const tf = pairs[i + 1]!
      const norm =
        (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * doc.len) / avgLen))
      scores.set(docIdx, (scores.get(docIdx) ?? 0) + idf * norm)
    }
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
  return ranked.map(([docIdx, score]) => ({ docIdx, id: index.docs[docIdx]!.id, score }))
}

// ---------------------------------------------------------------------------
// Hybrid ranking: reciprocal rank fusion over full-text + semantic
// ---------------------------------------------------------------------------

export const DEFAULT_HYBRID_WEIGHTS = { fts: 0.7, semantic: 0.3, rrfK: 60 } as const

export interface LibrarySearchFilters {
  view?: 'all' | 'pinned' | 'archived'
  tag?: string | null
  collection?: string | null
  codeLanguage?: string | null
  hasCode?: boolean
  capturedFrom?: number | null
  capturedTo?: number | null
  /**
   * M161 — the site dimension ("Unified search/filter by site."): an
   * exact AdapterId match; undefined = every site (the default view).
   */
  siteId?: string
}

export interface HybridWeights {
  fts: number
  semantic: number
  rrfK: number
}

export interface LibrarySearchHit {
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl: string | null
  modelLabel: string | null
  tags: string[]
  collection: string | null
  pinned: boolean
  archived: boolean
  turnCount: number
  /** The code-block languages (the language filter's dimension). */
  codeLanguages: string[]
  /** M161 — the captured site (the badge input on the hybrid path). */
  siteId?: string | null
  score: { fts: number; semantic: number; fused: number; ftsRank: number; semanticRank: number }
  snippet: { text: string; ranges: Array<{ start: number; end: number }> } | null
}

export interface LibrarySearchOutcome {
  hits: LibrarySearchHit[]
  candidates: number
}

export function librarySearchCodeLanguages(threads: readonly LibraryThreadV1[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const thread of threads) {
    for (const turn of thread.turns) {
      for (const block of turn.blocks) {
        if (block.kind === 'code' && block.language && !seen.has(block.language)) {
          seen.add(block.language)
          out.push(block.language)
        }
      }
    }
  }
  return out
}

function passesFilters(thread: LibraryThreadV1, filters: LibrarySearchFilters): boolean {
  if (filters.view === 'pinned' && !thread.pinned) return false
  if (filters.view === 'archived' && !thread.archived) return false
  if (filters.tag && !thread.tags.includes(filters.tag)) return false
  if (filters.collection && thread.collection !== filters.collection) return false
  // M161: the site dimension — exact AdapterId match, undefined = all.
  if (filters.siteId !== undefined && thread.siteId !== filters.siteId) return false
  if (
    filters.capturedFrom !== null &&
    filters.capturedFrom !== undefined &&
    thread.capturedAt < filters.capturedFrom
  )
    return false
  if (
    filters.capturedTo !== null &&
    filters.capturedTo !== undefined &&
    thread.capturedAt > filters.capturedTo
  )
    return false
  if (filters.hasCode === true || filters.codeLanguage) {
    const languages: string[] = []
    for (const turn of thread.turns) {
      for (const block of turn.blocks) {
        if (block.kind === 'code') {
          if (filters.hasCode === true) return true
          if (filters.codeLanguage && block.language === filters.codeLanguage) return true
          if (block.language) languages.push(block.language)
        }
      }
    }
    return false
  }
  return true
}

/**
 * Reciprocal-rank fusion (the robust way to fuse two rankings with
 * incomparable scales): fused = Σ w / (rrfK + rank). A doc absent from one
 * list simply gets no contribution from it.
 */
function rrfFuse(
  fts: FtsHit[],
  semantic: Array<{ id: string; score: number }>,
  weights: HybridWeights
): Map<string, { fused: number; ftsRank: number; semanticRank: number }> {
  const fusedMap = new Map<string, { fused: number; ftsRank: number; semanticRank: number }>()
  const bump = (
    id: string,
    weight: number,
    rank: number,
    which: 'ftsRank' | 'semanticRank'
  ): void => {
    const entry = fusedMap.get(id) ?? { fused: 0, ftsRank: 0, semanticRank: 0 }
    entry.fused += weight / (weights.rrfK + rank)
    entry[which] = rank
    fusedMap.set(id, entry)
  }
  fts.forEach((hit, idx) => bump(hit.id, weights.fts, idx + 1, 'ftsRank'))
  semantic.forEach((hit, idx) => bump(hit.id, weights.semantic, idx + 1, 'semanticRank'))
  return fusedMap
}

export interface LibrarySearchOptions {
  filters?: LibrarySearchFilters
  /** Thread id → stored vector record (the M106 store's entries). */
  semantic?: ReadonlyMap<string, CosineShape> | null
  /** The embedded query vector (null = full-text only). */
  semanticQuery?: CosineShape | null
  weights?: HybridWeights
  limit?: number
}

/**
 * The M109 search entry: filter → BM25 (top 200) → optional semantic rank
 * (cosine over the M106 vectors) → RRF fusion → summaries + snippets.
 * The hits carry NO turn bodies — the wire stays summary-shaped
 * (the M108 threadSummary discipline).
 */
export function searchLibrary(
  threads: readonly LibraryThreadV1[],
  index: LibraryIndexV1,
  query: string,
  opts: LibrarySearchOptions = {}
): LibrarySearchOutcome {
  const filters = opts.filters ?? {}
  const allowed = new Map<string, LibraryThreadV1>()
  for (const thread of threads) {
    if (passesFilters(thread, filters)) allowed.set(thread.id, thread)
  }
  const weights = opts.weights ?? DEFAULT_HYBRID_WEIGHTS
  const limit = opts.limit ?? 50
  if (query.trim() === '') {
    return { hits: [...allowed.values()].slice(0, limit).map(summaryHit), candidates: allowed.size }
  }

  const fts = searchLibraryIndex(index, query, { limit: 200, allow: new Set(allowed.keys()) })
  let semantic: Array<{ id: string; score: number }> = []
  if (opts.semanticQuery && opts.semantic) {
    const scored: Array<{ id: string; score: number }> = []
    for (const [id, vec] of opts.semantic) {
      if (!allowed.has(id)) continue
      const score = cosineOf(opts.semanticQuery, vec)
      if (score > 0) scored.push({ id, score })
    }
    scored.sort((a, b) => b.score - a.score)
    semantic = scored.slice(0, 200)
  }

  const fused = rrfFuse(fts, semantic, weights)
  const rankedIds = [...fused.entries()]
    .sort((a, b) => b[1].fused - a[1].fused || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id]) => id)

  const byId = new Map(fts.map((hit) => [hit.id, hit.score]))
  const semById = new Map(semantic.map((hit) => [hit.id, hit.score]))
  const queryStems = [...new Set(tokenizeForSearch(query))]
  const hits: LibrarySearchHit[] = []
  for (const id of rankedIds) {
    const thread = allowed.get(id)
    if (!thread) continue
    const ftsRank = fused.get(id)!.ftsRank
    const semanticRank = fused.get(id)!.semanticRank
    const snippet = queryStems.length > 0 ? snippetForQuery(thread, query) : null
    hits.push({
      id: thread.id,
      title: thread.title,
      capturedAt: thread.capturedAt,
      updatedAt: thread.updatedAt,
      sourceUrl: thread.sourceUrl,
      modelLabel: thread.modelLabel,
      tags: thread.tags,
      collection: thread.collection,
      pinned: thread.pinned,
      archived: thread.archived,
      turnCount: thread.turnCount,
      codeLanguages: threadCodeLanguages(thread),
      score: {
        fts: byId.get(id) ?? 0,
        semantic: semById.get(id) ?? 0,
        fused: fused.get(id)!.fused,
        ftsRank,
        semanticRank,
      },
      snippet,
    })
  }
  return { hits, candidates: allowed.size }
}

function summaryHit(thread: LibraryThreadV1): LibrarySearchHit {
  return {
    id: thread.id,
    title: thread.title,
    capturedAt: thread.capturedAt,
    updatedAt: thread.updatedAt,
    sourceUrl: thread.sourceUrl,
    modelLabel: thread.modelLabel,
    tags: thread.tags,
    collection: thread.collection,
    pinned: thread.pinned,
    archived: thread.archived,
    turnCount: thread.turnCount,
    codeLanguages: threadCodeLanguages(thread),
    ...(thread.siteId !== undefined ? { siteId: thread.siteId } : {}),
    score: { fts: 0, semantic: 0, fused: 0, ftsRank: 0, semanticRank: 0 },
    snippet: null,
  }
}

function threadCodeLanguages(thread: LibraryThreadV1): string[] {
  const out: string[] = []
  for (const turn of thread.turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'code' && block.language && !out.includes(block.language)) {
        out.push(block.language)
      }
    }
  }
  return out
}

function cosineOf(a: CosineShape, b: CosineShape): number {
  // The M106 cosineQuantized already answers 0 for zero-norm vectors.
  return cosineQuantized(a, b)
}

// ---------------------------------------------------------------------------
// Snippets with highlighted match ranges (the panel renders <mark>)
// ---------------------------------------------------------------------------

export const SNIPPET_MAX_CHARS = 200

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface Phrase {
  source: string
  regex: RegExp
}

/**
 * The highlight phrases: the query's raw words (len ≥ 3, not stopwords)
 * plus their stems — case-insensitive, word-boundary anchored. The raw
 * phrase keeps intra-word separators like `work_mem` matchable.
 */
function highlightPhrases(query: string): Phrase[] {
  const phrases: Phrase[] = []
  const seen = new Set<string>()
  const add = (source: string): void => {
    if (source.length < 3 || seen.has(source) || STOPWORDS.has(source.toLowerCase())) return
    seen.add(source)
    phrases.push({
      source,
      regex: new RegExp(
        '(?<![\\p{L}\\p{N}_])' + escapeRegExp(source) + '(?![\\p{L}\\p{N}_])',
        'giu'
      ),
    })
  }
  for (const raw of query.trim().split(/\s+/)) {
    add(raw)
    for (const word of raw.toLowerCase().matchAll(WORD_RE)) {
      if (word[0] && !hasIdeograph(word[0])) add(lightStem(word[0]))
    }
  }
  return phrases
}

/** The best block: most query stems present; else the first text block. */
function bestBlock(thread: LibraryThreadV1, stems: ReadonlySet<string>): ExportBlock | null {
  let best: ExportBlock | null = null
  let bestScore = 0
  for (const turn of thread.turns) {
    for (const block of turn.blocks) {
      let score = 0
      for (const term of tokenizeForSearch(block.text)) {
        if (stems.has(term)) score += 1
      }
      if (score > bestScore) {
        bestScore = score
        best = block
      }
    }
  }
  if (best === null) {
    for (const turn of thread.turns) {
      for (const block of turn.blocks) {
        if (block.kind !== 'code') return block
      }
    }
    for (const turn of thread.turns) {
      for (const block of turn.blocks) return block
    }
  }
  return best
}

export interface Snippet {
  text: string
  ranges: Array<{ start: number; end: number }>
}

/**
 * A bounded window around the first highlight match (or the block head),
 * with the match ranges INSIDE the window coordinates. Bounded at
 * SNIPPET_MAX_CHARS — the preview never carries the whole turn.
 */
export function snippetForQuery(
  thread: LibraryThreadV1,
  query: string,
  maxChars: number = SNIPPET_MAX_CHARS
): Snippet | null {
  const stems = new Set(tokenizeForSearch(query))
  const block = bestBlock(thread, stems)
  if (!block) return null
  const text = block.text
  const phrases = highlightPhrases(query)
  const ranges: Array<{ start: number; end: number }> = []
  for (const phrase of phrases) {
    phrase.regex.lastIndex = 0
    for (let m = phrase.regex.exec(text); m !== null; m = phrase.regex.exec(text)) {
      ranges.push({ start: m.index, end: m.index + m[0].length })
      if (ranges.length >= 24) break
    }
  }
  let windowStart = 0
  if (ranges.length > 0) {
    const first = ranges[0]!.start
    windowStart = Math.max(0, Math.min(first - Math.floor(maxChars / 3), text.length - maxChars))
  }
  const windowText = text.slice(windowStart, windowStart + maxChars)
  const windowRanges = ranges
    .filter((r) => r.end > windowStart && r.start < windowStart + windowText.length)
    .map((r) => ({ start: r.start - windowStart, end: r.end - windowStart }))
  return { text: windowText, ranges: windowRanges }
}
