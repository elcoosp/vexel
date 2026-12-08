/**
 * M52 (milestones/M52.md) — the highlighting Worker body.
 *
 * Scope line pinned here (quoted verbatim): "Worker tokenization with
 * incremental updates for streaming tails."
 *
 * The Worker owns no DOM and no policy: it runs the pure registry
 * tokenizer (the same function the main thread's fallback uses — one
 * opinion) over a per-id line cache, so a streaming card tokenizes its
 * head once and then pays only for the appended tail lines.
 *
 * Message protocol:
 * - `{ kind: 'token', id, code, lang }` → `{ kind: 'lines', id, lines }`
 *   (the full block, cached under `id`);
 * - `{ kind: 'appendTail', id, tail }` → only the NEW lines, appended to
 *   the cached block (the incremental streaming seam — the head is never
 *   re-scanned);
 * - unknown ids answer nothing for `appendTail` (the runner returns
 *   null, mirroring token-worker.ts).
 *
 * The cache is an LRU (16 ids): repair cards live and die with turns;
 * a bounded cache keeps a long thread from pinning every block.
 */
import { tokenizeCode, tokenizeLine, type HighlightLineTokens } from './tokenizer.ts'
import { resolveGrammar, type LanguageGrammar } from './grammar-registry.ts'

export type HighlightWorkerRequest =
  | { kind: 'token'; id: number; code: string; lang: string }
  | { kind: 'appendTail'; id: number; tail: string }

export type HighlightWorkerResponse = {
  kind: 'lines'
  id: number
  lines: HighlightLineTokens[]
}

export interface HighlightWorkerCacheEntry {
  lang: string
  grammar: LanguageGrammar
  lines: HighlightLineTokens[]
  /** Raw text of the last cached line (continuations append to it). */
  lastLineText: string
}

export type HighlightWorkerCache = Map<number, HighlightWorkerCacheEntry>

/** LRU cap: the streaming repair surface holds a handful of live cards. */
export const WORKER_CACHE_CAP = 16

function evict(cache: HighlightWorkerCache): void {
  while (cache.size > WORKER_CACHE_CAP) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/**
 * Pure request runner (headless-testable — token-worker.ts precedent).
 * Returns null when there is nothing to answer (unknown appendTail id).
 */
export function runHighlightWorkerRequest(
  request: HighlightWorkerRequest,
  cache: HighlightWorkerCache
): HighlightWorkerResponse | null {
  if (request.kind === 'token') {
    const lines = tokenizeCode(request.code, request.lang)
    cache.delete(request.id)
    cache.set(request.id, {
      lang: request.lang,
      grammar: resolveGrammar(request.lang),
      lines,
      lastLineText: request.code.endsWith('\n') ? '' : (request.code.split('\n').pop() ?? ''),
    })
    evict(cache)
    // Snapshot: the cache entry keeps growing on appendTail, while the
    // delivered answer must stay what the caller saw at token time.
    return { kind: 'lines', id: request.id, lines: lines.slice() }
  }
  const entry = cache.get(request.id)
  if (!entry) return null
  const grammar = entry.grammar
  const newLines: HighlightLineTokens[] = []
  if (request.tail.startsWith('\n') || entry.lines.length === 0) {
    // The leading '\n' is the head/tail joiner (the tail-render contract):
    // consume it, then tokenize the remaining lines fresh.
    const tailText = request.tail.startsWith('\n') ? request.tail.slice(1) : request.tail
    if (tailText.length > 0) {
      const tailLines = tailText.split('\n')
      for (let i = 0; i < tailLines.length; i += 1) {
        const tokens = tokenizeLine(tailLines[i] || '', grammar)
        const lineNo = entry.lines.length + i
        const lineTokens = { line: lineNo, tokens }
        entry.lines.push(lineTokens)
        newLines.push(lineTokens)
      }
      entry.lastLineText = tailLines[tailLines.length - 1] || ''
    }
  } else if (request.tail.length > 0) {
    // No joiner: the tail continues the last head line — re-tokenize that
    // merged line only (the head above it is never re-scanned).
    const merged = entry.lastLineText + request.tail
    const tokens = tokenizeLine(merged, grammar)
    const lineNo = entry.lines.length - 1
    const lineTokens = { line: lineNo, tokens }
    entry.lines[lineNo] = lineTokens
    newLines.push(lineTokens)
    entry.lastLineText = merged
  }
  return { kind: 'lines', id: request.id, lines: newLines }
}

if (typeof self !== 'undefined' && typeof self.onmessage !== 'undefined') {
  const cache: HighlightWorkerCache = new Map()
  self.onmessage = (ev: MessageEvent<HighlightWorkerRequest>): void => {
    const result = runHighlightWorkerRequest(ev.data, cache)
    if (result !== null) self.postMessage(result)
  }
}
