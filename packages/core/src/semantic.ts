/**
 * core/semantic — the hybrid semantic code-search engine (M107).
 *
 * M107 (milestones/M107.md): "Add semantic search over the workspace in
 * the companion, fused with trigram/BM25 using reciprocal rank fusion."
 * One engine serves every transport (PAT-09 with core/search.ts): the
 * companion `search.code` route fuses its M71 trigram ranks with the
 * persistent SQLite vector index (io.semanticRanks), the bridge route
 * /v1/search/code fuses path-fuzzy ranks with a bounded in-process
 * embedding scan (io.embed). Snippets ride the M72 planMatchSnippets
 * line-grid and the M18 secret policy; explanations name each source's
 * rank and the best chunk ("snippet display with explanations").
 *
 * Acceptance criteria encoded here (milestones/M107.md):
 * - "Hybrid ranking beats lexical-only by ≥ 20% MRR on the eval set." —
 *   pinned by packages/core/test/semantic.test.ts over its corpus with the
 *   real engine (measured numbers printed).
 * - "Respect deny rules." — deny globs filter the candidate list before
 *   any rank list is consulted, and the M71 index itself never derives
 *   vector rows for an excluded path (defense in depth).
 * - "Index update < 1 s per changed file." — the companion derive rides
 *   the same content-hash dedupe as the M71 rows; measured by
 *   packages/companion/bench/semantic-search.bench.ts.
 *
 * Privacy (M107 task 5): embeddings are DERIVED user content stored
 * locally only — the companion keeps vectors inside the per-workspace
 * SQLite database (`<ws>/.vexel/index.sqlite3`, the M45 local precedent),
 * the bridge keeps a bounded in-process cache that dies with the process;
 * neither store leaves the device and no network primitive exists here.
 *
 * No `node:` imports, no DOM.
 */

import { BINARY_EXT, compileGitignore } from './ignore.ts'
import { planMatchSnippets, SEARCH_REFINEMENT_HINT } from './search.ts'
import {
  redactSecrets,
  scanSecrets,
  type SecretAllowEntry,
  type SecretFinding,
  type SecretMode,
} from './secrets.ts'

// ---------------------------------------------------------------------------
// Syntax-aware chunking ("Chunking by syntax (functions/classes) using the
// symbol index" — M107 task 1)
// ---------------------------------------------------------------------------

/** The default symbol-less split granularity (lines per chunk). */
export const SEMANTIC_CHUNK_MAX_LINES = 120

/** Chunk cap per file (the tail merges into the last chunk, never dropped). */
export const SEMANTIC_CHUNKS_MAX = 64

/** One chunk reference: 1-based inclusive line range + owning symbol. */
export interface SemanticChunkRef {
  startLine: number
  endLine: number
  symbol: string | null
  kind: string | null
}

/** One embedded chunk (a reference plus its text). */
export interface SemanticChunk extends SemanticChunkRef {
  index: number
  text: string
}

/**
 * Cut a file into chunks at symbol start lines (the M44 outline seam):
 * a content-bearing preamble before the first symbol becomes its own
 * chunk, the last chunk runs to EOF, and a file with no usable outline
 * falls back to a fixed line grid. Blank-only preambles are skipped and
 * overlapping/unordered symbol lines are tolerated (sorted, deduped).
 */
export function chunkByOutline(
  content: string,
  symbols?: ReadonlyArray<{ name: string; kind: string; line: number }>,
  opts: { maxChunkLines?: number; maxChunks?: number } = {}
): SemanticChunk[] {
  const lines = content.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const total = lines.length
  if (total === 0) return []
  const maxChunkLines = Math.max(1, opts.maxChunkLines ?? SEMANTIC_CHUNK_MAX_LINES)
  const maxChunks = Math.max(1, opts.maxChunks ?? SEMANTIC_CHUNKS_MAX)
  const clean = (s: string): string => s.split('\u0000').join('')

  const boundaries: Array<{ line: number; symbol: string; kind: string }> = []
  const seen = new Set<number>()
  for (const sym of symbols ?? []) {
    const line = Math.round(sym.line)
    if (!Number.isFinite(line) || line < 1 || line > total || seen.has(line)) continue
    seen.add(line)
    boundaries.push({ line, symbol: sym.name, kind: sym.kind })
  }
  boundaries.sort((a, b) => a.line - b.line)

  const chunks: SemanticChunk[] = []
  let prev = 1 // first line of the chunk being built
  let cursor = 0 // index into boundaries
  const pushChunk = (
    start: number,
    end: number,
    symbol: string | null,
    kind: string | null
  ): void => {
    if (chunks.length >= maxChunks) {
      // Cap reached: fold the remaining extent into the last chunk so the
      // line grid stays covered (nothing silently dropped).
      const last = chunks[chunks.length - 1]
      if (last) last.endLine = Math.max(last.endLine, end)
      return
    }
    const text = lines.slice(start - 1, end).join('\n')
    if (symbol === null && text.trim() === '') return // blank-only preamble
    chunks.push({
      index: chunks.length,
      startLine: start,
      endLine: end,
      symbol,
      kind,
      text: clean(text),
    })
  }

  if (boundaries.length === 0) {
    for (let start = 1; start <= total; start += maxChunkLines) {
      pushChunk(start, Math.min(total, start + maxChunkLines - 1), null, null)
    }
    return chunks
  }

  while (cursor < boundaries.length) {
    const b = boundaries[cursor]
    if (b.line > prev) {
      const preambleEnd = Math.min(total, b.line - 1)
      pushChunk(prev, preambleEnd, null, null)
    }
    // The symbol chunk ends where the next symbol begins (or EOF).
    const nextLine = cursor + 1 < boundaries.length ? boundaries[cursor + 1]!.line : total + 1
    let end = Math.min(total, nextLine - 1)
    // A symbol chunk longer than the grid cap splits into grid pieces
    // sharing the symbol attribution (the last piece absorbs the tail).
    let start = b.line
    while (start <= end) {
      const pieceEnd = Math.min(end, start + maxChunkLines - 1)
      pushChunk(start, pieceEnd, b.symbol, b.kind)
      start = pieceEnd + 1
    }
    prev = end + 1
    cursor += 1
  }
  if (prev <= total) pushChunk(prev, total, null, null)
  return chunks
}

// ---------------------------------------------------------------------------
// Reciprocal rank fusion ("fused with trigram/BM25 using reciprocal rank
// fusion" — M107 goal; Cormack et al. 2009, k = 60)
// ---------------------------------------------------------------------------

/** The standard RRF constant. */
export const RRF_K = 60

/** One transport-supplied rank entry (pre-sorted, best first). */
export interface RankEntry {
  relPath: string
  score: number
}

/** A semantic rank entry may carry its best chunk (the persisted index). */
export interface SemanticRankEntry extends RankEntry {
  chunk?: SemanticChunkRef
}

/** One per-source contribution inside a fused hit. */
export interface FusedPart {
  source: 'lexical' | 'semantic'
  rank: number
  score: number
}

export interface FusedRank {
  relPath: string
  score: number
  parts: FusedPart[]
}

export interface FusionOptions {
  /** The RRF constant (default 60). */
  k?: number
  /** Hit cap (default 20). */
  limit?: number
}

/**
 * Fuse pre-sorted rank lists by reciprocal rank: score(h) = Σ 1/(k + rank).
 * Each list contributes at most one part per hit; ties break by best
 * single-source rank, then by path — deterministic.
 */
export function reciprocalRankFusion(
  lists: ReadonlyArray<readonly RankEntry[]>,
  opts: FusionOptions = {}
): FusedRank[] {
  const k = Math.max(1, opts.k ?? RRF_K)
  const limit = Math.max(1, opts.limit ?? 20)
  const byPath = new Map<string, { score: number; parts: FusedPart[]; best: number }>()
  for (let li = 0; li < lists.length; li++) {
    const source: FusedPart['source'] = li === 0 ? 'lexical' : 'semantic'
    const list = lists[li]
    if (!list) continue
    for (let rank = 1; rank <= list.length; rank++) {
      const entry = list[rank - 1]
      if (!entry) continue
      const relPath = entry.relPath
      const existing = byPath.get(relPath)
      const contribution = 1 / (k + rank)
      if (existing) {
        existing.score += contribution
        existing.parts.push({ source, rank, score: entry.score })
        existing.best = Math.min(existing.best, rank)
      } else {
        byPath.set(relPath, {
          score: contribution,
          parts: [{ source, rank, score: entry.score }],
          best: rank,
        })
      }
    }
  }
  const fused = [...byPath.entries()].map(([relPath, v]) => ({
    relPath,
    score: v.score,
    parts: v.parts,
    best: v.best,
  }))
  fused.sort((a, b) => b.score - a.score || a.best - b.best || a.relPath.localeCompare(b.relPath))
  return fused.slice(0, limit).map((h) => ({ relPath: h.relPath, score: h.score, parts: h.parts }))
}

/**
 * The human-facing explanation ("snippet display with explanations"):
 * per-source ranks in list order plus the best chunk window. Deterministic.
 */
export function describeHybridHit(hit: FusedRank, chunk?: SemanticChunkRef | null): string {
  const parts = hit.parts
    .map((p) => (p.source === 'lexical' ? 'lex #' : 'sem #') + String(p.rank))
    .join(' · ')
  let text = (parts === '' ? 'fused' : parts) + ' — best chunk'
  if (chunk?.symbol) text += ' `' + chunk.symbol + '`'
  if (chunk) text += ' L' + String(chunk.startLine) + '–L' + String(chunk.endLine)
  return text
}

// ---------------------------------------------------------------------------
// The MRR metric (the eval harness behind the acceptance criterion)
// ---------------------------------------------------------------------------

/**
 * Mean reciprocal rank over per-case ranked path lists: for each case,
 * 1/rank of the FIRST relevant path (0 on a miss), averaged. Empty case
 * pairs answer 0.
 */
export function meanReciprocalRank(
  rankings: ReadonlyArray<readonly string[]>,
  relevant: ReadonlyArray<readonly string[]>
): number {
  let sum = 0
  let cases = 0
  for (let i = 0; i < rankings.length; i++) {
    const wanted = new Set(relevant[i] ?? [])
    cases += 1
    const ranking = rankings[i] ?? []
    for (let rank = 1; rank <= ranking.length; rank++) {
      if (wanted.has(ranking[rank - 1] ?? '')) {
        sum += 1 / rank
        break
      }
    }
  }
  return cases === 0 ? 0 : sum / cases
}

// ---------------------------------------------------------------------------
// The engine (one seam, two transports)
// ---------------------------------------------------------------------------

export interface SemanticSearchInput {
  q: string
  /**
   * The transport's lexical ranks, best first (the companion: M71 trigram
   * searchText; the bridge: M36 path fuzzy). Filtered to the allowed
   * candidates before fusion.
   */
  lexicalRanks?: readonly RankEntry[]
  /** gitignore-style globs; only matching paths are searched. */
  includeGlobs?: readonly string[]
  /** gitignore-style globs; matching paths are skipped. */
  excludeGlobs?: readonly string[]
  /** Policy deny globs — removed before any rank list is consulted. */
  denyGlobs?: readonly string[]
  /** Hit cap (default 10). */
  limit?: number
  /** Snippet context lines (0–10, default 3). */
  contextLines?: number
  /** Read cap for the embedding scan (default 512). */
  maxScans?: number
  /** M18 outbound mode; defaults to `warn` (findings attach, never block). */
  secretMode?: SecretMode
  /** M18 allowlist entries honored by the scan (scoped by relPath). */
  secretAllowlist?: readonly SecretAllowEntry[]
  /** Clock for the M18 allowlist (epoch ms). */
  now?: number
}

/** Structural outline subset the engine needs (the M44 seam). */
export interface SemanticOutlineLike {
  symbols: ReadonlyArray<{ name: string; kind: string; line: number }>
}

/**
 * The IO seam. `embed` returns an L2-normalized float vector (the core
 * engine's contract; a transport may route it through its own model id).
 * `semanticRanks` is the persisted-index bypass: when present the engine
 * skips the read-and-embed scan entirely and fuses the returned ranks
 * (the companion's SQLite vectors); entries may carry their best chunk.
 */
export interface SemanticSearchIo {
  candidates(): readonly string[] | Promise<readonly string[]>
  /** File content; null (or empty) when unreadable — never throws. */
  read(relPath: string): Promise<string | null> | string | null
  outline(relPath: string, content: string): SemanticOutlineLike | null
  embed(text: string): Float32Array
  semanticRanks?(q: string): readonly SemanticRankEntry[] | Promise<readonly SemanticRankEntry[]>
}

export interface SemanticSearchHit {
  relPath: string
  /** The raw per-source scores plus the fused score. */
  score: { lexical: number; semantic: number; fused: number }
  chunk: SemanticChunkRef
  /** First line of the best chunk (1-based). */
  line: number
  /** Last line of the best chunk (1-based inclusive). */
  endLine: number
  /** The exact snippet window text (M72 line grid, no markers). */
  snippet: string
  omittedBefore?: number
  omittedAfter?: number
  /** The hybrid explanation (per-source ranks + the best chunk). */
  explanation: string
  /** M18 findings on lines inside the snippet window (warn/redact). */
  secretFindings?: readonly SecretFinding[]
}

export interface SemanticSearchResult {
  q: string
  hits: SemanticSearchHit[]
  /** True when the scan cap or the hit cap bounded the answer. */
  truncated: boolean
  /** Files read for the embedding scan (0 on the persisted-rank path). */
  scanned: number
  refinementHint: string | null
}

/** The stable cap hint (the M72 wording — the same giant-result rule). */

function requireInt(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(name + ' must be an integer in [' + min + ', ' + max + ']')
  }
  return value
}

/** Cosine of two L2-normalized float vectors (the io.embed contract) —
 * a plain dot product. Zero vectors answer 0, never NaN. */
function dotVectors(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length)
  let dot = 0
  for (let i = 0; i < len; i++) dot += (a[i] ?? 0) * (b[i] ?? 0)
  return dot
}

interface ScanCacheEntry {
  content: string
  chunks: SemanticChunk[]
  vectors: Float32Array[]
}

/**
 * Run one hybrid semantic search over the IO seam. Deterministic given
 * the candidate order; abort-aware between files; every cap raises
 * `truncated` and the stable refinement hint.
 */
export async function runSemanticSearch(
  input: SemanticSearchInput,
  io: SemanticSearchIo,
  signal?: AbortSignal
): Promise<SemanticSearchResult> {
  const q = input.q
  if (q.trim().length === 0) throw new Error('query must not be empty')
  const limit = requireInt(input.limit ?? 10, 1, 100, 'limit')
  const contextLines = requireInt(input.contextLines ?? 3, 0, 10, 'contextLines')
  const maxScans = requireInt(input.maxScans ?? 512, 1, 100_000, 'maxScans')

  const allCandidates = await io.candidates()
  const deny =
    input.denyGlobs && input.denyGlobs.length > 0 ? compileGitignore(input.denyGlobs) : null
  const include =
    input.includeGlobs && input.includeGlobs.length > 0
      ? compileGitignore(input.includeGlobs)
      : null
  const exclude =
    input.excludeGlobs && input.excludeGlobs.length > 0
      ? compileGitignore(input.excludeGlobs)
      : null
  // Deny first: a denied path never enters any rank list (acceptance
  // criterion — "Respect deny rules").
  const allowedSet = new Set(
    allCandidates.filter((rel) => {
      if (deny?.matches(rel)) return false
      if (include && !include.matches(rel)) return false
      if (exclude?.matches(rel)) return false
      return true
    })
  )

  const lexicalRanks = (input.lexicalRanks ?? []).filter((h) => allowedSet.has(h.relPath))

  // ---- Semantic ranks ----------------------------------------------------
  let truncated = false
  let scanned = 0
  const scanCache = new Map<string, ScanCacheEntry>()
  const readCache = new Map<string, string>()

  const readOne = async (rel: string): Promise<string | null> => {
    const cached = readCache.get(rel)
    if (cached !== undefined) return cached
    const raw = await io.read(rel)
    const content = raw === null || raw === '' || raw.includes('\u0000') ? null : raw
    if (content !== null) readCache.set(rel, content)
    return content
  }

  let semanticRanks: SemanticRankEntry[]
  const persisted = io.semanticRanks ? await io.semanticRanks(q) : null
  if (persisted !== null) {
    semanticRanks = persisted.filter((h) => allowedSet.has(h.relPath))
    scanned = 0
  } else {
    const qVec = io.embed(q)
    const ranked: SemanticRankEntry[] = []
    for (const rel of allowedSet) {
      if (signal?.aborted) break
      if (scanned >= maxScans) {
        truncated = true
        break
      }
      const base = rel.slice(rel.lastIndexOf('/') + 1)
      const dot = base.lastIndexOf('.')
      if (dot > 0 && BINARY_EXT.has(base.slice(dot).toLowerCase())) continue
      const content = await readOne(rel)
      if (content === null) continue
      scanned += 1
      const outline = safeOutline(io, rel, content)
      const chunks = chunkByOutline(content, outline?.symbols)
      if (chunks.length === 0) continue
      const vectors = chunks.map((c) => io.embed(c.text))
      scanCache.set(rel, { content, chunks, vectors })
      let bestIdx = 0
      let bestScore = -1
      for (let i = 0; i < vectors.length; i++) {
        const score = dotVectors(qVec, vectors[i] ?? new Float32Array(qVec.length))
        if (score > bestScore) {
          bestScore = score
          bestIdx = i
        }
      }
      const best = chunks[bestIdx]
      if (!best || bestScore <= 0) continue
      ranked.push({
        relPath: rel,
        score: bestScore,
        chunk: {
          startLine: best.startLine,
          endLine: best.endLine,
          symbol: best.symbol,
          kind: best.kind,
        },
      })
    }
    ranked.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
    semanticRanks = ranked
  }

  // ---- Fusion ------------------------------------------------------------
  const fused = reciprocalRankFusion([lexicalRanks, semanticRanks], { limit })

  // ---- Snippets + explanations ------------------------------------------
  const secretMode: SecretMode = input.secretMode ?? 'warn'
  const hits: SemanticSearchHit[] = []
  for (const hit of fused) {
    if (hits.length >= limit) {
      truncated = true
      break
    }
    const rel = hit.relPath
    const content = await readOne(rel)
    if (content === null) continue
    let chunkRef: SemanticChunkRef | undefined = semanticRanks.find((r) => r.relPath === rel)?.chunk
    const lexicalScore = hit.parts.find((p) => p.source === 'lexical')?.score ?? 0
    const semanticScore = hit.parts.find((p) => p.source === 'semantic')?.score ?? 0
    if (chunkRef === undefined) {
      // Derive the best chunk for a rank entry that carries none (the
      // lexical-only hit path): read → outline → chunk → embed.
      const outline = safeOutline(io, rel, content)
      const chunks = chunkByOutline(content, outline?.symbols)
      if (chunks.length === 0) continue
      const qVec = io.embed(q)
      let best = chunks[0]
      let bestScore = -1
      for (const c of chunks) {
        const score = dotVectors(qVec, io.embed(c.text))
        if (score > bestScore) {
          bestScore = score
          best = c
        }
      }
      if (!best) continue
      chunkRef = {
        startLine: best.startLine,
        endLine: best.endLine,
        symbol: best.symbol,
        kind: best.kind,
      }
    }
    const snip = planMatchSnippets(content, [chunkRef.startLine], contextLines)[0]
    if (!snip) continue
    let snippet = snip.text
    let findings: readonly SecretFinding[] = []
    if (secretMode !== 'off') {
      const scanOpts = {
        relPath: rel,
        now: input.now,
        ...(input.secretAllowlist ? { allowlist: input.secretAllowlist } : {}),
      }
      const scan = scanSecrets(snippet, scanOpts)
      findings = scan.findings
      if (secretMode === 'block' && findings.length > 0) {
        continue // the hit never reaches any result group
      }
      if (secretMode === 'redact' && findings.length > 0) {
        snippet = redactSecrets(snippet, scanOpts).content
      }
    }
    const windowFindings = findings.filter(
      (f) => f.line >= snip.startLine && f.line <= snip.endLine
    )
    hits.push({
      relPath: rel,
      score: { lexical: lexicalScore, semantic: semanticScore, fused: hit.score },
      chunk: chunkRef,
      line: chunkRef.startLine,
      endLine: chunkRef.endLine,
      snippet,
      omittedBefore: snip.omittedBefore,
      omittedAfter: snip.omittedAfter,
      explanation: describeHybridHit(hit, chunkRef),
      ...(windowFindings.length > 0 ? { secretFindings: windowFindings } : {}),
    })
  }

  return {
    q,
    hits,
    truncated,
    scanned,
    refinementHint: truncated ? SEARCH_REFINEMENT_HINT : null,
  }
}

function safeOutline(
  io: SemanticSearchIo,
  rel: string,
  content: string
): SemanticOutlineLike | null {
  try {
    return io.outline(rel, content)
  } catch {
    return null // a hostile file degrades to no symbols, never an error
  }
}
