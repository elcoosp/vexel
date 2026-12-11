/**
 * docs-platform/search — the site search index (M175).
 *
 * M175.md scope: "Static site (…) with versioning and search" and the
 * acceptance criterion "Search finds API items." The index is a plain
 * token → document inverted index with idf-weighted scoring, serialized
 * to `assets/search-index.json` and answered client-side by the same
 * scoring rule the tests pin — no search dependency, no server.
 */

export interface SearchDocument {
  /** Stable document id, also the site-relative page anchor. */
  id: string
  title: string
  section: string
  body: string
  url: string
}

export interface SearchHit {
  id: string
  title: string
  url: string
  score: number
}

/** The serialized index the site ships (token → document ids). */
export interface SearchIndex {
  documents: Record<string, { title: string; section: string; url: string; tokens: number }>
  index: Record<string, string[]>
}

/** Lowercase word tokenizer shared by indexing and querying. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.:]+/)
    .filter((token) => token.length > 0)
}

export function buildSearchIndex(documents: readonly SearchDocument[]): SearchIndex {
  const index: Record<string, string[]> = {}
  const serialized: SearchIndex['documents'] = {}
  for (const doc of documents) {
    const tokens = tokenize(`${doc.title} ${doc.section} ${doc.body}`)
    serialized[doc.id] = {
      title: doc.title,
      section: doc.section,
      url: doc.url,
      tokens: tokens.length,
    }
    for (const token of new Set(tokens)) {
      ;(index[token] ??= []).push(doc.id)
    }
  }
  return { documents: serialized, index }
}

/**
 * idf-weighted AND-then-OR scoring: documents matching more query tokens
 * rank first, rarer tokens weigh more. Pure — the client replays it.
 */
export function searchIndex(index: SearchIndex, query: string, limit = 10): SearchHit[] {
  const tokens = [...new Set(tokenize(query))]
  if (tokens.length === 0) return []
  const total = Object.keys(index.documents).length
  const scores = new Map<string, { score: number; hits: number }>()
  for (const token of tokens) {
    const postings = index.index[token] ?? []
    const idf = postings.length === 0 ? 0 : Math.log(1 + total / postings.length)
    for (const id of postings) {
      const current = scores.get(id) ?? { score: 0, hits: 0 }
      current.score += idf
      current.hits += 1
      scores.set(id, current)
    }
  }
  return [...scores.entries()]
    .filter(([, value]) => value.hits > 0)
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, value]) => ({
      id,
      title: index.documents[id]?.title ?? id,
      url: index.documents[id]?.url ?? '/',
      score: Math.round(value.score * 1000) / 1000,
    }))
}
