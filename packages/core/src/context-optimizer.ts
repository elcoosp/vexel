/**
 * core/context-optimizer — the M112 context optimizer.
 *
 * M112 (milestones/M112.md): "Automatically fit selected context into a
 * token budget by ranking chunks, collapsing to signatures, removing
 * boilerplate, and explaining exactly what was changed."
 *
 * Acceptance criteria encoded here (milestones/M112.md, quoted verbatim):
 * - "Optimized context retains ≥ 90% of gold-relevant chunks in eval at
 *   50% budget." — scoreContextCandidate ranks query/symbol/semantic/
 *   recency relevance first, and the packer walks that order, so gold
 *   chunks win the budget race (the labeled eval pins ≥ 90%).
 * - "Explanation lists every change." — every demotion, exclusion and
 *   pinned overflow answers exactly one `changes`/`explanation` entry in
 *   pack order; nothing is silent.
 * - "Pinned items never dropped." — a pinned candidate always lands in
 *   `included` (ladder-compressed if needed); when even its summary rung
 *   cannot fit, the result is honestly marked `withinBudget: false` and
 *   the overflow is named — never a silent drop, never a silent exceed.
 *
 * Design decisions (ADR 0092):
 * - The compression ladder is `full → comments → signatures → summary`,
 *   applied per candidate: the highest-ranked candidates keep their full
 *   text until budget pressure appears, then each next candidate takes
 *   the highest rung that fits. Deterministic given the input set.
 * - Scoring weights: lexical 0.4, symbols 0.25, semantic 0.25, recency
 *   0.1. Recency uses the shared 14-day half-life (the M36 skill-usage
 *   decay convention); an unknown recency answers the neutral 0.25 —
 *   freshness is never invented.
 * - Semantic similarity rides the M107 seam shape (`semanticRanks`
 *   returning a 0..1 map per candidate id) — the companion's persisted
 *   vectors plug in without this module depending on it.
 * - "Deterministic output for caching": stable ordering (pinned, score
 *   desc, path, id), input-order independence, and a content-hash cache
 *   key (`co-<fnv1a64>`) over the pure inputs; semantic ranks are part of
 *   the environment, not the key (a caller caching across environments
 *   folds the io identity into its own key).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

import { estimateTokens } from './tokens.ts'
import { fnv1a64Hex } from './repo-map.ts'

/** Result schema version (bump when the output shape or ladder changes). */
export const CONTEXT_OPTIMIZER_VERSION = 'vexel.context-opt/v1'

/** The compression ladder, lowest fidelity last (the plan's ladder). */
export const COMPRESSION_LADDER = ['full', 'comments', 'signatures', 'summary'] as const

/** One ladder rung: full text → comments stripped → declarations only → summary. */
export type CompressionRung = (typeof COMPRESSION_LADDER)[number]

/** Recency decay — the shared 14-day half-life (the M36 convention). */
export const OPTIMIZER_RECENCY_HALF_LIFE_DAYS = 14

/** The scoring weights (the transparency surface — the panel shows them). */
export const CONTEXT_OPTIMIZER_WEIGHTS = {
  lexical: 0.4,
  symbols: 0.25,
  semantic: 0.25,
  recency: 0.1,
} as const

/** The summary rung's content cap (chars before the marker). */
export const SUMMARY_MAX_CHARS = 480

/** The signature rung's line cap (beyond it the marker names the omission). */
export const SIGNATURES_MAX_LINES = 200

/** The candidate cap (a planner, not a bulk indexer — fail closed above it). */
export const CONTEXT_OPTIMIZER_MAX_CANDIDATES = 512

// ---------------------------------------------------------------------------
// Input / output shapes
// ---------------------------------------------------------------------------

export interface OptimizerCandidate {
  /** Stable id (path or chunk id) — what pin/preview/exclusion address. */
  id: string
  /** Workspace-relative path (the display and lexical source). */
  path: string
  /** The full text at the `full` rung (the only content the caller holds). */
  content: string
  /** Pinned candidates are never dropped (AC) and pack first. */
  pinned?: boolean
  /** Exported symbol names (the M44 outline seam). */
  symbols?: readonly string[]
  /** Epoch ms of the last touch (git recency); null/absent = unknown. */
  lastTouchedAt?: number | null
}

/** The optional environment: semantic similarity per candidate id (0..1). */
export interface ContextOptimizerIo {
  semanticRanks?(query: string): ReadonlyMap<string, number>
}

export interface OptimizedItem {
  id: string
  path: string
  /** The rung whose text landed. */
  rung: CompressionRung
  /** Token estimate at the `full` rung (the preview's "before"). */
  tokensBefore: number
  /** Token estimate of the kept text (the preview's "after"). */
  tokensAfter: number
  /** The relevance score (0..1 scale) the pack order followed. */
  score: number
  pinned: boolean
  /** The kept text at the final rung (what actually attaches). */
  content: string
}

export interface OptimizerExclusion {
  id: string
  path: string
  /** Why it is out: `budget` (did not fit at any rung) or `empty`. */
  reason: 'budget' | 'empty'
  score: number
}

export interface OptimizerChange {
  id: string
  path: string
  kind: 'demoted' | 'excluded' | 'pinned-overflow'
  /** The rung left (demotions leave `full`). */
  from: CompressionRung | null
  /** The rung landed at (exclusions land nowhere). */
  to: CompressionRung | null
  /** The exact explanation line (explanation[i] === changes[i].detail). */
  detail: string
}

export interface OptimizationResult {
  version: typeof CONTEXT_OPTIMIZER_VERSION
  query: string
  included: readonly OptimizedItem[]
  excluded: readonly OptimizerExclusion[]
  /** Every change in pack order — AC: "Explanation lists every change." */
  changes: readonly OptimizerChange[]
  /** One line per change, same order (changes[i].detail). */
  explanation: readonly string[]
  totalTokensBefore: number
  totalTokensAfter: number
  budgetTokens: number
  withinBudget: boolean
  /** `co-<fnv1a64>` over the canonical pure inputs (caching). */
  cacheKey: string
}

// ---------------------------------------------------------------------------
// Compression rungs
// ---------------------------------------------------------------------------

const SIGNATURE_LINE =
  /^(export\s|export\sdefault\s|abstract\s|async\s|function\s|class\s|interface\s|type\s|enum\s|def\s|fn\s|pub(\([^)]*\))?\s|impl\s|struct\s|trait\s|const\s|let\s|var\s|public\s|private\s|protected\s|@)/

const SIGNATURES_MARKER = '[… signatures …]'
const SUMMARY_MARKER = '[… summarized …]'

/** Collapse runs of blank lines left behind by a stripped block comment. */
function collapseBlanks(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+$/gm, '')
}

/**
 * Strip comments outside strings: `//` line comments anywhere, block comments, and `#` comments only when the `#` opens the line at
 * column 0 — TS private fields (`  #count`) must survive, so an indented
 * `#` is code, never a comment. Best-effort and deterministic: regex
 * literals without escaped slashes round-trip.
 */
function stripComments(content: string): string {
  let out = ''
  let i = 0
  const n = content.length
  let quote: string | null = null
  while (i < n) {
    const ch = content[i] as string
    const next = i + 1 < n ? (content[i + 1] as string) : ''
    if (quote !== null) {
      out += ch
      if (ch === '\\') {
        out += next
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < n && content[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = content.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      continue
    }
    if (ch === '#' && (out === '' || out.endsWith('\n'))) {
      while (i < n && content[i] !== '\n') i += 1
      continue
    }
    out += ch
    i += 1
  }
  return collapseBlanks(out)
}

/** The `signatures` rung: column-0 declaration lines only, capped. */
function signaturesOnly(commentsOut: string): string {
  const lines = commentsOut.split('\n')
  const kept: string[] = []
  let truncated = false
  for (const line of lines) {
    if (SIGNATURE_LINE.test(line)) {
      if (kept.length >= SIGNATURES_MAX_LINES) {
        truncated = true
        break
      }
      kept.push(line)
    }
  }
  if (kept.length === 0) {
    // No declarations (prose/config) — keep the first non-empty line so
    // the rung still names the file's subject instead of erasing it.
    const first = lines.find((l) => l.trim() !== '')
    return first === undefined ? '' : first
  }
  return collapseBlanks(kept.join('\n')) + (truncated ? '\n' + SIGNATURES_MARKER : '')
}

/**
 * The `summary` rung: the leading lines of the signatures output up to
 * SUMMARY_MAX_CHARS (a too-long first line is truncated, never skipped),
 * plus the marker only when content was actually left behind — so the
 * ladder is monotonic by construction (each rung keeps a subset of the
 * previous rung's output).
 */
function summarize(signaturesOut: string): string {
  if (signaturesOut === '') return ''
  const lines = signaturesOut.split('\n')
  const kept: string[] = []
  let chars = 0
  for (const line of lines) {
    if (line.trim() === '') continue
    const room = SUMMARY_MAX_CHARS - chars
    if (room <= 0) break
    if (line.length > room) {
      kept.push(line.slice(0, room))
      chars = SUMMARY_MAX_CHARS
      break
    }
    kept.push(line)
    chars += line.length
  }
  const body = kept.join('\n')
  if (body.length >= signaturesOut.length) return body
  return body + '\n' + SUMMARY_MARKER
}

/**
 * Compress one text to a ladder rung (pure, deterministic). The rungs are
 * nested: signatures keeps declaration lines of the comment-stripped text
 * and summary keeps the head of the signatures output, so tokens never
 * grow down the ladder.
 */
export function compressToRung(content: string, rung: CompressionRung): string {
  if (rung === 'full') return content
  const commentsOut = stripComments(content)
  if (rung === 'comments') return commentsOut
  const signaturesOut = signaturesOnly(commentsOut)
  if (rung === 'signatures') return signaturesOut
  return summarize(signaturesOut)
}

// ---------------------------------------------------------------------------
// Relevance scoring
// ---------------------------------------------------------------------------

const WORD_RE = /[\p{L}\p{N}_]+/gu

function tokenize(text: string): Set<string> {
  const tokens = new Set<string>()
  for (const match of text.toLowerCase().matchAll(WORD_RE)) {
    const token = match[0] ?? ''
    if (token.length >= 2) tokens.add(token)
  }
  return tokens
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/**
 * Score one candidate for `query` on the 0..1 scale:
 * `0.4·lexical + 0.25·symbols + 0.25·semantic + 0.1·recency`.
 * - lexical: query terms token-found in path + content.
 * - symbols: query terms found in the M44 symbol names.
 * - semantic: the io rank (0 when absent).
 * - recency: `0.5^(ageDays / 14)` from `lastTouchedAt`; unknown recency
 *   answers the neutral 0.25 (`now` absent counts as unknown).
 */
export function scoreContextCandidate(
  candidate: OptimizerCandidate,
  query: string,
  semantic = 0,
  now?: number
): number {
  const terms = [...tokenize(query)].filter((t) => t.length >= 2)
  const w = CONTEXT_OPTIMIZER_WEIGHTS
  if (terms.length === 0) {
    return clamp01(w.semantic * clamp01(semantic) + w.recency * recencyScore(candidate, now))
  }
  const haystack = tokenize(candidate.path + '\n' + candidate.content)
  let lexicalHits = 0
  let symbolHits = 0
  const symbols = new Set((candidate.symbols ?? []).map((s) => s.toLowerCase()))
  for (const term of terms) {
    if (haystack.has(term)) lexicalHits += 1
    if (symbols.has(term)) symbolHits += 1
  }
  const lexical = lexicalHits / terms.length
  const symbolScore = symbolHits / terms.length
  const score =
    w.lexical * lexical +
    w.symbols * symbolScore +
    w.semantic * clamp01(semantic) +
    w.recency * recencyScore(candidate, now)
  return clamp01(score)
}

function recencyScore(candidate: OptimizerCandidate, now?: number): number {
  const touched = candidate.lastTouchedAt
  if (touched === null || touched === undefined || now === undefined) return 0.25
  const ageDays = Math.max(0, (now - touched) / 86_400_000)
  return Math.pow(0.5, ageDays / OPTIMIZER_RECENCY_HALF_LIFE_DAYS)
}

// ---------------------------------------------------------------------------
// The optimizer
// ---------------------------------------------------------------------------

function requireInt(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(name + ' must be a non-negative integer')
  }
  return value
}

function cacheKeyFor(
  query: string,
  budgetTokens: number,
  now: number | undefined,
  candidates: readonly OptimizerCandidate[]
): string {
  const canonical = [
    CONTEXT_OPTIMIZER_VERSION,
    query,
    String(budgetTokens),
    String(now ?? 0),
    ...[...candidates]
      .sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id))
      .map(
        (c) =>
          c.id +
          '\u001f' +
          c.path +
          '\u001f' +
          (c.pinned ? '1' : '0') +
          '\u001f' +
          (c.lastTouchedAt === null || c.lastTouchedAt === undefined
            ? '-'
            : String(c.lastTouchedAt)) +
          '\u001f' +
          fnv1a64Hex(c.content)
      ),
  ].join('\u001e')
  return 'co-' + fnv1a64Hex(canonical)
}

/**
 * Run the optimizer over the candidate set (pure, deterministic). The
 * pack order is pinned candidates first, then score desc, then path/id —
 * input order never matters. Each candidate takes the highest rung that
 * fits the remaining budget; a candidate that fits nowhere is excluded
 * (`budget`) unless pinned — a pinned candidate lands at its summary rung
 * even over budget and the result answers `withinBudget: false` with the
 * overflow named (AC: "Pinned items never dropped" + the budget property,
 * reconciled honestly rather than by dropping user-pinned work).
 */
export function optimizeContext(input: {
  query: string
  budgetTokens: number
  candidates: readonly OptimizerCandidate[]
  io?: ContextOptimizerIo
  now?: number
}): OptimizationResult {
  const budgetTokens = requireInt(input.budgetTokens, 'budgetTokens')
  if (input.now !== undefined) requireInt(input.now, 'now')
  if (input.candidates.length > CONTEXT_OPTIMIZER_MAX_CANDIDATES) {
    throw new RangeError('candidates exceed CONTEXT_OPTIMIZER_MAX_CANDIDATES')
  }
  const seen = new Set<string>()
  for (const candidate of input.candidates) {
    if (seen.has(candidate.id)) throw new Error('duplicate candidate id: ' + candidate.id)
    seen.add(candidate.id)
  }
  const semantic = input.io?.semanticRanks ? input.io.semanticRanks(input.query) : undefined
  const now = input.now
  const totalTokensBefore = input.candidates.reduce((sum, c) => sum + estimateTokens(c.content), 0)

  const scored = input.candidates.map((c) => ({
    candidate: c,
    score: scoreContextCandidate(c, input.query, semantic?.get(c.id) ?? 0, now),
  }))
  // Pinned first, then score desc, then stable path/id — deterministic.
  scored.sort(
    (a, b) =>
      Number(b.candidate.pinned ?? false) - Number(a.candidate.pinned ?? false) ||
      b.score - a.score ||
      a.candidate.path.localeCompare(b.candidate.path) ||
      a.candidate.id.localeCompare(b.candidate.id)
  )

  const included: OptimizedItem[] = []
  const excluded: OptimizerExclusion[] = []
  const changes: OptimizerChange[] = []
  let used = 0
  for (const { candidate: c, score } of scored) {
    if (c.content === '') {
      const detail = c.path + ': excluded (empty)'
      excluded.push({ id: c.id, path: c.path, reason: 'empty', score })
      changes.push({ id: c.id, path: c.path, kind: 'excluded', from: null, to: null, detail })
      continue
    }
    let chosen: CompressionRung | null = null
    let chosenText = ''
    let chosenCost = 0
    for (const rung of COMPRESSION_LADDER) {
      const text = compressToRung(c.content, rung)
      const cost = estimateTokens(text)
      if (used + cost <= budgetTokens) {
        chosen = rung
        chosenText = text
        chosenCost = cost
        break
      }
    }
    if (chosen !== null) {
      used += chosenCost
      included.push({
        id: c.id,
        path: c.path,
        rung: chosen,
        tokensBefore: estimateTokens(c.content),
        tokensAfter: chosenCost,
        score,
        pinned: c.pinned ?? false,
        content: chosenText,
      })
      if (chosen !== 'full') {
        const detail = c.path + ': full → ' + chosen + ' (budget)'
        changes.push({ id: c.id, path: c.path, kind: 'demoted', from: 'full', to: chosen, detail })
      }
      continue
    }
    if (c.pinned) {
      // The pin holds: land the summary rung even over budget, honestly.
      const text = compressToRung(c.content, 'summary')
      const cost = estimateTokens(text)
      used += cost
      included.push({
        id: c.id,
        path: c.path,
        rung: 'summary',
        tokensBefore: estimateTokens(c.content),
        tokensAfter: cost,
        score,
        pinned: true,
        content: text,
      })
      const detail = c.path + ': pinned kept at summary over budget (+' + String(cost) + ' tokens)'
      changes.push({
        id: c.id,
        path: c.path,
        kind: 'pinned-overflow',
        from: 'full',
        to: 'summary',
        detail,
      })
      continue
    }
    const detail = c.path + ': excluded (budget, score ' + score.toFixed(3) + ')'
    excluded.push({ id: c.id, path: c.path, reason: 'budget', score })
    changes.push({ id: c.id, path: c.path, kind: 'excluded', from: null, to: null, detail })
  }

  const totalTokensAfter = used
  return {
    version: CONTEXT_OPTIMIZER_VERSION,
    query: input.query,
    included,
    excluded,
    changes,
    explanation: changes.map((c) => c.detail),
    totalTokensBefore,
    totalTokensAfter,
    budgetTokens,
    withinBudget: totalTokensAfter <= budgetTokens,
    cacheKey: cacheKeyFor(input.query, budgetTokens, now, input.candidates),
  }
}
