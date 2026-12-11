/**
 * core/trigram — the pure trigram text-search layer (M71).
 *
 * M71 (milestones/M71.md): "Query API: path fuzzy search, symbol search,
 * trigram text search with scoring." The scoring half lives in core so the
 * companion index and the later semantic features (M107) share one
 * definition: tokenize on non-alphanumeric runs, lowercase, extract n-grams
 * from tokens of at least three characters, and score a document by how
 * much of the query's trigram set it contains (containment, not Jaccard —
 * a short query against a long document stays comparable).
 *
 * Pure string logic only: no `node:` imports, no DOM.
 */

/** The n-gram width. Three grams balance selectivity against index size. */
export const TRIGRAM_N = 3

/** Tokens shorter than this carry no trigram and are dropped. */
export const TRIGRAM_MIN_TOKEN_LENGTH = 3

export interface TrigramOptions {
  /** Gram width; defaults to {@link TRIGRAM_N}. */
  n?: number
  /** Minimum token length; defaults to {@link TRIGRAM_MIN_TOKEN_LENGTH}. */
  minTokenLength?: number
}

/** Split content into lowercase alphanumeric tokens (runs of [a-z0-9]+). */
function tokenize(content: string): string[] {
  return content
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== '')
}

/**
 * Extract the deduplicated trigram set of a document. Tokens shorter than
 * `minTokenLength` are skipped (they cannot fill an n-gram); every token
 * contributes its sliding windows.
 */
export function trigramSet(content: string, opts: TrigramOptions = {}): Set<string> {
  const n = opts.n ?? TRIGRAM_N
  const min = opts.minTokenLength ?? TRIGRAM_MIN_TOKEN_LENGTH
  const grams = new Set<string>()
  for (const token of tokenize(content)) {
    if (token.length < min) continue
    for (let i = 0; i + n <= token.length; i++) {
      grams.add(token.slice(i, i + n))
    }
  }
  return grams
}

/**
 * Score one document against a query: the share of the query's trigram set
 * the document contains (0 when the query yields no grams — never NaN).
 */
export function trigramOverlapScore(query: ReadonlySet<string>, doc: ReadonlySet<string>): number {
  if (query.size === 0) return 0
  let hits = 0
  for (const gram of query) {
    if (doc.has(gram)) hits += 1
  }
  return hits / query.size
}
