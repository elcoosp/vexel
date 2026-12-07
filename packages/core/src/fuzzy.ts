/**
 * core/fuzzy — the M36 fuzzy search engine with frecency ranking.
 *
 * M36 (milestones/M36.md): "Provide a fast fuzzy matcher (fzf-v2 style
 * scoring, path-aware boundaries) running in a Worker over large file lists,
 * combined with frecency from usage history." Scope pins: "consecutive
 * bonus, boundary/camelCase bonus, path-segment weighting, penalty for gaps"
 * + "Typed-array index of paths; incremental updates" + "Highlight ranges
 * returned for rendering" + "Frecency model (exponential decay)".
 *
 * Design (ADR 0020):
 * - Pure TypeScript, zero dependencies, no DOM/node imports: the same module
 *   runs in the extension Worker, the bridge (Node) and examples.
 * - One deterministic alignment per pass; the better of an earliest-greedy
 *   and a boundary-preferring greedy alignment wins (O(n) per pass, no DP
 *   table — the 100k-path query budget forbids per-path quadratic work).
 * - The typed-array index stores UTF-16 code units in one flat
 *   `Uint16Array` with an `Int32Array` offset table plus a per-path 32-bit
 *   character mask: queries missing a character class reject in O(1)
 *   without touching the path text (the p95 < 16 ms / 100k budget).
 * - The hot matcher allocates nothing: case folding is arithmetic on code
 *   units, positions live in scratch buffers, and highlight ranges are
 *   materialized only for the ranked hits that leave `search`.
 * - Smart case: a query without uppercase matches case-insensitively; any
 *   uppercase demands exact case (fzf convention).
 * - Frecency is the classic exponential-decay hits model
 *   (`hits * 2^(-ageDays / halfLife)`), blended as a bounded multiplier so
 *   usage history can promote but never manufacture matches.
 */

/** Half-open `[start, end)` slice of the ORIGINAL path string. */
export interface FuzzyRange {
  start: number
  end: number
}

export interface FuzzyMatchResult {
  /** Higher is better; raw structural score without frecency blending. */
  score: number
  /** Matched character ranges for rendering (ordered, non-overlapping). */
  ranges: FuzzyRange[]
}

export interface FuzzySearchHit {
  path: string
  /** Insertion index in the index — the stable tie-break. */
  index: number
  /** Blended score (raw score × frecency multiplier). */
  score: number
  ranges: FuzzyRange[]
}

/** Per-path usage record backing the frecency model (persisted shape). */
export interface FrecencyEntry {
  hits: number
  lastUsed: number
}

export type FrecencyRecords = Record<string, FrecencyEntry>

const MATCH_BASE = 16
const CONSECUTIVE_BONUS = 12
const SEPARATOR_BONUS = 14
const CAMEL_BONUS = 14
const GAP_PENALTY = -4
const BASENAME_BONUS = 10
/** Frecency multiplier ceiling: usage history promotes, never dominates. */
export const FRECENCY_BOOST_CAP = 4
/** Exponential-decay half-life for frecency weights (days). */
export const FRECENCY_HALF_LIFE_DAYS = 7
/** Weight below which a decayed frecency entry is pruned. */
const FRECENCY_PRUNE_WEIGHT = 0.01
const DAY_MS = 24 * 60 * 60 * 1000
/** Scratch position-buffer capacity: queries longer than this are padded. */
const MAX_QUERY = 64
/** Stage-1 shortlist size: full two-pass scoring for the top K entries. */
const SHORTLIST_FACTOR = 5
const SHORTLIST_MIN = 200

const SEP_TABLE = new Uint8Array(128)
for (const ch of ['/', '-', '_', '.', ' ', '\\']) SEP_TABLE[ch.charCodeAt(0)] = 1

const fold = (code: number): number => (code >= 65 && code <= 90 ? code + 32 : code)
const isLowerLetter = (code: number): boolean => code >= 97 && code <= 122
const isUpperLetter = (code: number): boolean => code >= 65 && code <= 90

function isBoundaryBefore(path: string, pos: number): boolean {
  if (pos === 0) return true
  const prev = path.charCodeAt(pos - 1)
  if (prev < 128 && SEP_TABLE[prev] === 1) return true
  // camelCase hump: lowercase letter directly followed by an uppercase one.
  return isLowerLetter(prev) && isUpperLetter(path.charCodeAt(pos))
}

/** Character-class mask bit for one (folded) code unit. */
function maskBit(code: number): number {
  if (code >= 97 && code <= 122) return 1 << (code - 97)
  if (code >= 48 && code <= 57) return 1 << 26
  if (code === 46) return 1 << 27 // '.'
  if (code === 45) return 1 << 28 // '-'
  if (code === 95) return 1 << 29 // '_'
  if (code === 47) return 1 << 30 // '/'
  if (code === 32) return 1 << 31 // ' '
  return 0
}

function pathMask(path: string): number {
  let mask = 0
  for (let i = 0; i < path.length; i++) mask |= maskBit(fold(path.charCodeAt(i)))
  return mask
}

function queryMask(query: string): number {
  let mask = 0
  for (let i = 0; i < query.length; i++) mask |= maskBit(fold(query.charCodeAt(i)))
  return mask
}

/** Next occurrence of `ch` (either case unless strict) at or after `from`. */
function nextOccurrence(path: string, lower: string, upper: string | null, from: number): number {
  if (upper === null) return path.indexOf(lower, from)
  const a = path.indexOf(lower, from)
  const b = path.indexOf(upper, from)
  if (a === -1) return b
  if (b === -1) return a
  return a < b ? a : b
}

/**
 * Fused scan+score of one alignment into `out`: every query char takes its
 * first (folded, per `strict`) match when `boundaryPreferring` is false,
 * or the consecutive/boundary-preferred match when true. Bonus/gap scoring
 * happens inline; the scans ride native `indexOf`. One pass per alignment,
 * zero allocations.
 * Returns the alignment score, or Number.NEGATIVE_INFINITY when the query
 * cannot align.
 */
function scanScore(
  path: string,
  qLen: number,
  qCodes: Uint16Array,
  qChars: string[],
  qUpper: Array<string | null>,
  strict: boolean,
  boundaryPreferring: boolean,
  out: Int32Array,
  basenameStart: number
): number {
  const len = path.length
  let score = 0
  let touchesBasename = false
  let prev = -1
  let cursor = 0
  for (let i = 0; i < qLen; i++) {
    const ch = qCodes[i]
    let pos = -1
    if (boundaryPreferring && prev >= 0 && prev + 1 < len) {
      const next = path.charCodeAt(prev + 1)
      if (next === ch || (!strict && next === ch - 32)) {
        pos = prev + 1
      }
    }
    if (pos === -1) {
      if (boundaryPreferring) {
        let from = cursor
        let plain = -1
        while (true) {
          const found = nextOccurrence(path, qChars[i], qUpper[i], from)
          if (found === -1) break
          if (plain === -1) plain = found
          if (isBoundaryBefore(path, found)) {
            pos = found
            break
          }
          from = found + 1
        }
        if (pos === -1) pos = plain
      } else {
        pos = nextOccurrence(path, qChars[i], qUpper[i], cursor)
      }
      if (pos === -1) return Number.NEGATIVE_INFINITY
    }
    let bonus = 0
    if (i === 0) {
      if (isBoundaryBefore(path, pos)) bonus = SEPARATOR_BONUS
    } else if (pos === prev + 1) {
      bonus = CONSECUTIVE_BONUS
      if (isLowerLetter(path.charCodeAt(pos - 1)) && isUpperLetter(path.charCodeAt(pos))) {
        bonus = CAMEL_BONUS
      }
    } else {
      score += GAP_PENALTY * (pos - prev - 1)
      if (isBoundaryBefore(path, pos)) bonus = SEPARATOR_BONUS
      else if (isLowerLetter(path.charCodeAt(pos - 1)) && isUpperLetter(path.charCodeAt(pos))) {
        bonus = CAMEL_BONUS
      }
    }
    score += MATCH_BASE + bonus
    if (pos >= basenameStart) touchesBasename = true
    out[i] = pos
    prev = pos
    cursor = pos + 1
  }
  if (touchesBasename) score += BASENAME_BONUS
  return score
}

/** Re-derive highlight ranges from the winning alignment's positions. */
function rangesFrom(positions: Int32Array, qLen: number): FuzzyRange[] {
  const ranges: FuzzyRange[] = []
  for (let i = 0; i < qLen; i++) {
    const pos = positions[i]
    const last = ranges[ranges.length - 1]
    if (last && last.end === pos) last.end = pos + 1
    else ranges.push({ start: pos, end: pos + 1 })
  }
  return ranges
}

// Shared scratch: single-threaded per module instance (Worker / Node / page).
const bufA = new Int32Array(MAX_QUERY)
const bufB = new Int32Array(MAX_QUERY)

/** Per-query prepared match input: folded codes + cached char strings. */
interface QueryPrep {
  qLen: number
  strict: boolean
  qCodes: Uint16Array
  qChars: string[]
  qUpper: Array<string | null>
}

function prepareQuery(query: string): QueryPrep | null {
  const qLen = query.length
  if (qLen === 0 || qLen > MAX_QUERY) return null
  const strict = /[A-Z]/.test(query)
  const qCodes = new Uint16Array(qLen)
  const qChars: string[] = Array.from({ length: qLen }, () => '')
  const qUpper: Array<string | null> = Array.from({ length: qLen }, () => null)
  for (let i = 0; i < qLen; i++) {
    const raw = query.charCodeAt(i)
    const code = strict ? raw : fold(raw)
    qCodes[i] = code
    qChars[i] = String.fromCharCode(code)
    const isLetter = code >= 97 && code <= 122
    qUpper[i] = !strict && isLetter ? String.fromCharCode(code - 32) : null
  }
  return { qLen, strict, qCodes, qChars, qUpper }
}

/**
 * Score one `query` against one `path`. Returns `null` when the query cannot
 * match (missing characters, empty query, longer query than path). Smart
 * case: uppercase anywhere in the query makes the match case-sensitive.
 * The result carries the better of the earliest-greedy and the
 * boundary-preferring alignment, so `tokenEstimator` style camelCase humps
 * outrank mid-word hits while plain consecutive runs stay cheapest.
 */
export function scoreFuzzyPath(query: string, path: string): FuzzyMatchResult | null {
  if (query.length > path.length) return null
  const prep = prepareQuery(query)
  if (!prep) return null
  const basenameStart = path.lastIndexOf('/') + 1
  const scoreA = scanScore(
    path,
    prep.qLen,
    prep.qCodes,
    prep.qChars,
    prep.qUpper,
    prep.strict,
    false,
    bufA,
    basenameStart
  )
  if (scoreA === Number.NEGATIVE_INFINITY) return null
  let bestBuf = bufA
  let bestScore = scoreA
  const scoreB = scanScore(
    path,
    prep.qLen,
    prep.qCodes,
    prep.qChars,
    prep.qUpper,
    prep.strict,
    true,
    bufB,
    basenameStart
  )
  if (scoreB > bestScore) {
    bestBuf = bufB
    bestScore = scoreB
  }
  return { score: bestScore, ranges: rangesFrom(bestBuf, prep.qLen) }
}

/** Frecency weight of one path: hits decayed exponentially by age. */
export function frecencyBoost(
  records: FrecencyRecords,
  path: string,
  now: number,
  halfLifeDays: number = FRECENCY_HALF_LIFE_DAYS
): number {
  const entry = records[path]
  if (!entry) return 0
  const ageDays = Math.max(0, (now - entry.lastUsed) / DAY_MS)
  const weight = entry.hits * Math.pow(2, -ageDays / halfLifeDays)
  return Math.min(weight, FRECENCY_BOOST_CAP)
}

/**
 * Record one use of `path`: bump hits, move `lastUsed` to `now`, keep at
 * most `maxEntries` entries (lowest decayed weight evicted first). Pure —
 * returns the next records object.
 */
export function recordFrecencyUse(
  records: FrecencyRecords,
  path: string,
  now: number,
  maxEntries: number = 256
): FrecencyRecords {
  const next: FrecencyRecords = { ...records }
  const old = next[path]
  next[path] = { hits: (old?.hits ?? 0) + 1, lastUsed: now }
  const keys = Object.keys(next)
  if (keys.length <= maxEntries) return next
  const weights = keys.map((key) => ({
    key,
    weight: frecencyBoost(next, key, now, FRECENCY_HALF_LIFE_DAYS),
  }))
  weights.sort((a, b) => a.weight - b.weight)
  const excess = keys.length - maxEntries
  for (let i = 0; i < excess; i++) delete next[weights[i].key]
  return next
}

/**
 * Renormalize the frecency ledger against `now`: every entry's weight is
 * re-expressed as hits at age zero, fully-decayed entries are pruned. Pure.
 */
export function decayFrecency(
  records: FrecencyRecords,
  now: number,
  halfLifeDays: number = FRECENCY_HALF_LIFE_DAYS
): FrecencyRecords {
  const next: FrecencyRecords = {}
  for (const [key, entry] of Object.entries(records)) {
    const ageDays = Math.max(0, (now - entry.lastUsed) / DAY_MS)
    const weight = entry.hits * Math.pow(2, -ageDays / halfLifeDays)
    if (weight < FRECENCY_PRUNE_WEIGHT) continue
    next[key] = { hits: weight, lastUsed: now }
  }
  return next
}

export interface FuzzySearchOptions {
  /** Maximum number of hits (mirrors the shipped searchEntries cap). */
  limit?: number
  /** Usage ledger blended into the ranking (see frecencyBoost). */
  frecency?: FrecencyRecords
  /** Clock for the frecency decay (defaults to record ages as-is). */
  now?: number
}

/**
 * Typed-array index of paths (M36: "Typed-array index of paths; incremental
 * updates"). Paths are unique keys; `add` is O(len(path)) amortized,
 * `remove` keeps insertion order stable so equal scores always tie-break to
 * the same winner (property-pinned).
 *
 * Search is two-stage so the hot loop stays single-pass: stage 1 scores the
 * earliest alignment of every mask-passing path into a bounded shortlist
 * (SHORTLIST_FACTOR x limit); stage 2 re-scores the shortlist with both
 * alignments (boundary-preferred included) and materializes ranges for the
 * final hits. The shortlist margin keeps boundary-heavy alignments in play;
 * below the shortlist capacity the result is identical to a full two-pass
 * ranking, which the corpus tests pin.
 */
export class FuzzyIndex {
  private pathsList: string[] = []
  private positionOf = new Map<string, number>()
  private codes: Uint16Array = new Uint16Array(1024)
  private offsets: Int32Array = new Int32Array(1025)
  private masks: Uint32Array = new Uint32Array(1025)
  private basenames: Int32Array = new Int32Array(1025)
  private codesLength = 0
  private count = 0

  get size(): number {
    return this.count
  }

  has(path: string): boolean {
    return this.positionOf.has(path)
  }

  paths(): readonly string[] {
    return this.pathsList
  }

  /** Add one path; returns false when the path is already indexed. */
  add(path: string): boolean {
    if (path.length === 0 || this.positionOf.has(path)) return false
    if (this.count + 1 >= this.offsets.length) {
      const grown = Math.max(this.offsets.length * 2, this.count + 2)
      const grownOffsets = new Int32Array(grown)
      grownOffsets.set(this.offsets.subarray(0, this.count + 1))
      this.offsets = grownOffsets
      const grownMasks = new Uint32Array(grown)
      grownMasks.set(this.masks.subarray(0, this.count))
      this.masks = grownMasks
      const grownBasenames = new Int32Array(grown)
      grownBasenames.set(this.basenames.subarray(0, this.count))
      this.basenames = grownBasenames
    }
    if (this.codesLength + path.length > this.codes.length) {
      let capacity = this.codes.length
      while (this.codesLength + path.length > capacity) capacity *= 2
      const grownCodes = new Uint16Array(capacity)
      grownCodes.set(this.codes.subarray(0, this.codesLength))
      this.codes = grownCodes
    }
    for (let i = 0; i < path.length; i++) {
      this.codes[this.codesLength + i] = path.charCodeAt(i)
    }
    this.codesLength += path.length
    this.offsets[this.count + 1] = this.codesLength
    this.masks[this.count] = pathMask(path)
    this.basenames[this.count] = path.lastIndexOf('/') + 1
    this.pathsList.push(path)
    this.positionOf.set(path, this.count)
    this.count++
    return true
  }

  /** Remove one path; returns false when it was not indexed. O(n) memmove. */
  remove(path: string): boolean {
    const index = this.positionOf.get(path)
    if (index === undefined) return false
    const start = this.offsets[index]
    const end = this.offsets[index + 1]
    const length = end - start
    this.codes.copyWithin(start, end, this.codesLength)
    this.codesLength -= length
    this.pathsList.splice(index, 1)
    this.positionOf.delete(path)
    this.count--
    // Rebuild the compacted offset/mask/position tables (order-stable).
    let acc = 0
    for (let i = 0; i < this.count; i++) {
      this.offsets[i] = acc
      const p = this.pathsList[i]
      acc += p.length
      this.offsets[i + 1] = acc
      this.masks[i] = pathMask(p)
      this.basenames[i] = p.lastIndexOf('/') + 1
      this.positionOf.set(p, i)
    }
    return true
  }

  /** Rank every indexed path against `query` (score desc, insertion asc). */
  search(query: string, opts: FuzzySearchOptions = {}): FuzzySearchHit[] {
    const limit = Math.max(1, opts.limit ?? 40)
    if (query.length === 0 || this.count === 0) return []
    if (query.length > MAX_QUERY) return []
    const prep = prepareQuery(query)
    if (!prep) return []
    const { qLen, strict, qCodes, qChars, qUpper } = prep
    const qMask = queryMask(query)
    const frecency = opts.frecency
    const now = opts.now ?? 0
    const shortlistCap = Math.max(limit * SHORTLIST_FACTOR, SHORTLIST_MIN)
    // Bounded top-K selection: the hot loop never sorts or allocates per
    // candidate — a candidate only lands in the tables when it beats the
    // current K-th score (equal scores keep the earlier insertion index).
    const scores = new Float64Array(shortlistCap)
    const indexes = new Int32Array(shortlistCap)
    let filled = 0
    let worst = Number.NEGATIVE_INFINITY
    for (let i = 0; i < this.count; i++) {
      // O(1) prefilter: every query character class must exist in the path.
      if ((qMask & ~this.masks[i]) !== 0) continue
      const path = this.pathsList[i]
      const score = scanScore(
        path,
        qLen,
        qCodes,
        qChars,
        qUpper,
        strict,
        false,
        bufA,
        this.basenames[i]
      )
      if (score === Number.NEGATIVE_INFINITY) continue
      if (filled < shortlistCap) {
        scores[filled] = score
        indexes[filled] = i
        filled++
        if (filled === shortlistCap) {
          worst = scores[0]
          for (let k = 1; k < shortlistCap; k++) if (scores[k] < worst) worst = scores[k]
        }
      } else if (score > worst) {
        let slot = 0
        for (let k = 1; k < shortlistCap; k++) if (scores[k] < scores[slot]) slot = k
        scores[slot] = score
        indexes[slot] = i
        worst = scores[0]
        for (let k = 1; k < shortlistCap; k++) if (scores[k] < worst) worst = scores[k]
      }
    }
    // Stage 2: full two-alignment scoring + frecency over the shortlist.
    const ranked: Array<{ index: number; score: number }> = []
    for (let k = 0; k < filled; k++) {
      const i = indexes[k]
      const path = this.pathsList[i]
      const scoreA = scanScore(
        path,
        qLen,
        qCodes,
        qChars,
        qUpper,
        strict,
        false,
        bufA,
        this.basenames[i]
      )
      let raw = scoreA
      const scoreB = scanScore(
        path,
        qLen,
        qCodes,
        qChars,
        qUpper,
        strict,
        true,
        bufB,
        this.basenames[i]
      )
      if (scoreB > raw) raw = scoreB
      const boost = frecency ? frecencyBoost(frecency, path, now) : 0
      ranked.push({ index: i, score: raw * (1 + boost) })
    }
    ranked.sort((a, b) => b.score - a.score || a.index - b.index)
    const top = ranked.length > limit ? ranked.slice(0, limit) : ranked
    return top.map((r) => {
      // Re-derive the winning alignment to materialize highlight ranges.
      const path = this.pathsList[r.index]
      const base = this.basenames[r.index]
      const scoreA = scanScore(path, qLen, qCodes, qChars, qUpper, strict, false, bufA, base)
      let bestBuf = bufA
      const scoreB = scanScore(path, qLen, qCodes, qChars, qUpper, strict, true, bufB, base)
      if (scoreB > scoreA) bestBuf = bufB
      return { path, index: r.index, score: r.score, ranges: rangesFrom(bestBuf, qLen) }
    })
  }
}
