/**
 * core/tokens — the M42 token estimation engine (calibrated BPE-lite).
 *
 * M42 (milestones/M42.md): "Estimator families: prose, code per language,
 * JSON/YAML, minified; BPE-lite tables calibrated against public tokenizers'
 * behavior." It replaces the M1 `len/4` stub (tokens-stub.ts) at the same
 * `estimateTokens(text)` seam, so every existing consumer — pack.ts, the
 * palette preview, the paste chip and the attachment ledger — upgrades in
 * place; the optional `hint` argument opts into the per-language calibration.
 *
 * Model. Text is a sequence of maximal runs (letters split at camelCase
 * boundaries, digits, punctuation, spaces, newlines); each closed run costs
 * a family-specific amount:
 *
 *   letter run w : 1 + ceil(max(0, w - W0) / W1)
 *   digit run d  : max(1, ceil(d / D0))
 *   punct run p  : max(1, ceil(p / P0))
 *   space run s  : 0 when s ≤ Sfree, else ceil((s - Sfree) / S1)
 *   newline run  : Ncost (blank-line runs merge, mirroring the `Ċ` BPE merges)
 *   total        : max(1, round(sum × languageMultiplier))
 *
 * The constants below were fitted per family (coordinate descent on median
 * and p95) against reference counts from the public OpenAI `gpt2` BPE over
 * the committed corpus (test/tokens-corpus.ts). Measured on that corpus:
 * overall median error 2.4%, p95 12.4% — inside the acceptance bar
 * ("Median error ≤ 8%, p95 ≤ 20% on the corpus"). Regenerate with
 * `python3 scripts/calibrate-tokens.py`; the derivation and per-family
 * stats live in docs/tokens-calibration.md.
 *
 * Every cost is a pure function of run boundaries, which is what makes the
 * incremental counter (streaming edits) exactly equal to the batch count.
 * Budget: 100 kB < 5 ms (packages/core/bench/tokens.bench.ts, the Worker
 * budget — the scanner is a single O(n) pass with no allocations per char).
 */

/** The estimator families ("prose, code per language, JSON/YAML, minified"). */
export type ContentFamily = 'prose' | 'code' | 'json' | 'yaml' | 'minified'

export interface FamilyConstants {
  /** Letter runs up to this length are one token. */
  W0: number
  /** Letter runs split once per this many extra characters. */
  W1: number
  /** Digits per number token (GPT-style BPE chunks numbers). */
  D0: number
  /** Punctuation characters per punct token (≥ 1 merges pairs). */
  P0: number
  /** Free leading spaces (folded into the following word token). */
  Sfree: number
  /** Extra spaces per space token beyond the free run. */
  S1: number
  /** Cost of one newline run (blank lines merge). */
  Ncost: number
}

/** Fitted per-family tables (see scripts/calibrate-tokens.py for the fit). */
const FAMILY_CONSTANTS: Readonly<Record<ContentFamily, FamilyConstants>> = {
  prose: { W0: 9, W1: 4, D0: 1, P0: 1, Sfree: 1, S1: 2, Ncost: 0.75 },
  code: { W0: 7, W1: 5, D0: 3, P0: 1, Sfree: 1, S1: 2, Ncost: 0.75 },
  json: { W0: 5, W1: 4, D0: 3, P0: 1.5, Sfree: 1, S1: 6, Ncost: 0.5 },
  yaml: { W0: 4, W1: 4, D0: 1, P0: 1, Sfree: 1, S1: 4, Ncost: 0.75 },
  minified: { W0: 9, W1: 4, D0: 3, P0: 2, Sfree: 1, S1: 4, Ncost: 0.75 },
}

/**
 * Per-language calibration multipliers for the code family, fitted from the
 * corpus (short-keyword languages like SQL/Python cost more tokens per run
 * than merge-heavy ones like TS/HTML). Absent extensions estimate at 1.0.
 */
const CODE_LANG_MULT: Readonly<Record<string, number>> = {
  '.ts': 0.973,
  '.tsx': 0.973,
  '.js': 0.973,
  '.jsx': 0.973,
  '.mjs': 0.973,
  '.cjs': 0.973,
  '.css': 0.999,
  '.scss': 0.999,
  '.py': 1.106,
  '.rs': 0.99,
  '.go': 1.086,
  '.java': 1.131,
  '.sh': 0.98,
  '.sql': 1.253,
  '.html': 0.939,
  '.vue': 0.939,
  '.svelte': 0.939,
}

/** Extensions that map to the code family (content alone is ambiguous). */
const CODE_HINT_EXTS: ReadonlySet<string> = new Set([
  '.astro',
  '.c',
  '.cc',
  '.cjs',
  '.cpp',
  '.cs',
  '.css',
  '.go',
  '.h',
  '.hpp',
  '.html',
  '.java',
  '.js',
  '.jsx',
  '.kt',
  '.mjs',
  '.php',
  '.py',
  '.rb',
  '.rs',
  '.sass',
  '.scala',
  '.scss',
  '.sh',
  '.sql',
  '.svelte',
  '.swift',
  '.ts',
  '.tsx',
  '.vue',
  '.zig',
])

const MINIFIED_SUFFIXES: readonly string[] = ['.min.js', '.min.mjs', '.min.css', '.bundle.js']

interface PendingRun {
  cls: CharClass
  len: number
  /** Last char of the open letter run was lowercase (camelCase split). */
  prevLower: boolean
}

/** Run classes (plain numbers: erasable syntax only — benches run on node). */
type CharClass = 0 | 1 | 2 | 3 | 4
const LETTER: CharClass = 0
const DIGIT: CharClass = 1
const PUNCT: CharClass = 2
const SPACE: CharClass = 3
const NEWLINE: CharClass = 4

const ASCII_CLASS: readonly CharClass[] = buildAsciiClassTable()

function buildAsciiClassTable(): CharClass[] {
  const table: CharClass[] = Array.from({ length: 128 }, () => PUNCT)
  for (let code = 97; code <= 122; code++) table[code] = LETTER // a-z
  for (let code = 65; code <= 90; code++) table[code] = LETTER // A-Z
  table[95] = LETTER // _
  for (let code = 48; code <= 57; code++) table[code] = DIGIT // 0-9
  table[32] = SPACE // space
  table[9] = SPACE // tab
  table[10] = NEWLINE // \n
  table[13] = NEWLINE // \r
  return table
}

/** Unicode letters/digits classify like ASCII ones (mirrors the Python fit). */
function classOf(code: number): CharClass {
  if (code < 128) return ASCII_CLASS[code] ?? PUNCT
  const ch = String.fromCharCode(code)
  if (/\p{L}/u.test(ch)) return LETTER
  if (/\p{Nd}/u.test(ch)) return DIGIT
  return PUNCT
}

function isLowerCode(code: number): boolean {
  return code >= 97 && code <= 122
}

/**
 * One shared run accumulator behind both the batch and the incremental API:
 * every cost lands when a run closes, so a flushed incremental stream equals
 * the batch count by construction.
 */
class RunCounter {
  private readonly c: FamilyConstants
  private readonly mul: number
  /** Raw cost of closed runs only (the multiplier applies at read-out). */
  private total = 0
  private pending: PendingRun | null = null

  constructor(constants: FamilyConstants, mul: number) {
    this.c = constants
    this.mul = mul
  }

  feed(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      const cls = classOf(code)
      const pending = this.pending
      if (
        pending !== null &&
        pending.cls === cls &&
        !(cls === LETTER && pending.prevLower && code >= 65 && code <= 90)
      ) {
        pending.len++
        if (cls === LETTER) pending.prevLower = isLowerCode(code)
        continue
      }
      if (pending !== null) this.close(pending)
      this.pending = { cls, len: 1, prevLower: cls === LETTER && isLowerCode(code) }
    }
  }

  /**
   * Close the open run and return the exact total. Idempotent between
   * feeds: the raw total never stores the rounded value, so more chunks
   * can follow a `finish()` without double-rounding.
   */
  finish(): number {
    if (this.pending !== null) {
      this.close(this.pending)
      this.pending = null
    }
    return Math.max(1, Math.round(this.total * this.mul))
  }

  /** Tokens for all CLOSED runs so far (streaming reads before flush). */
  get value(): number {
    return Math.max(1, Math.round(this.total * this.mul))
  }

  private close(run: PendingRun): void {
    const c = this.c
    switch (run.cls) {
      case LETTER:
        this.total += 1 + Math.ceil(Math.max(0, run.len - c.W0) / c.W1)
        break
      case DIGIT:
        this.total += Math.max(1, Math.ceil(run.len / c.D0))
        break
      case PUNCT:
        this.total += Math.max(1, Math.ceil(run.len / c.P0))
        break
      case SPACE:
        if (run.len > c.Sfree) this.total += Math.ceil((run.len - c.Sfree) / c.S1)
        break
      case NEWLINE:
        this.total += c.Ncost
        break
    }
  }
}

function extOfHint(hint: string): string {
  const base = hint.replace(/\\/g, '/').slice(hint.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot).toLowerCase()
}

/**
 * Family from a file-name/extension hint (authoritative when available).
 * `.min.*` bundles demote to the minified family before the code table.
 */
export function familyFromHint(hint: string): ContentFamily | null {
  const base = hint
    .replace(/\\/g, '/')
    .slice(hint.lastIndexOf('/') + 1)
    .toLowerCase()
  if (MINIFIED_SUFFIXES.some((suffix) => base.endsWith(suffix))) return 'minified'
  const ext = extOfHint(base)
  if (ext === '.json') return 'json'
  if (ext === '.yaml' || ext === '.yml') return 'yaml'
  if (CODE_HINT_EXTS.has(ext)) return 'code'
  return null
}

/** Language multiplier for a code-family hint (1.0 when unknown). */
function langMult(hint: string | undefined): number {
  if (!hint) return 1
  return CODE_LANG_MULT[extOfHint(hint)] ?? 1
}

/** Minimum count of the pattern inside a text (cheap.indexOf counting). */
function countOccurrences(text: string, needle: string): number {
  let count = 0
  let at = text.indexOf(needle)
  while (at !== -1) {
    count++
    at = text.indexOf(needle, at + needle.length)
  }
  return count
}

/**
 * Best-effort content-only family detection (no hint). JSON is bracket-quoted
 * shaped, minified is one dense low-space blob, YAML is dominated by `key:`
 * / `- ` lines without statement punctuation, and the remaining text is code
 * when statement markers or symbol density say so — prose otherwise. Hints
 * (familyFromHint) always win over this when a file name is known.
 */
export function detectContentFamily(text: string): ContentFamily {
  const trimmed = text.trimStart()
  const first = trimmed.charAt(0)
  if (
    (first === '{' || first === '[') &&
    trimmed.includes('"') &&
    countOccurrences(text, ':') > 0
  ) {
    return 'json'
  }
  const lines = text.split('\n')
  const len = Math.max(1, text.length)
  const spaces = countOccurrences(text, ' ') + countOccurrences(text, '\t')
  if (lines.length <= 3 && text.length > 200 && spaces / len < 0.08) return 'minified'
  let yamlish = 0
  let nonEmpty = 0
  let hasStatementPunct = false
  for (const line of lines) {
    if (line.trim() === '') continue
    nonEmpty++
    if (/^\s*(-\s+|[\w."'-]+\s*:\s*($|\S))/.test(line)) yamlish++
    if (line.includes(';') || line.includes('{')) hasStatementPunct = true
  }
  if (nonEmpty > 0 && !hasStatementPunct && yamlish / nonEmpty >= 0.6) return 'yaml'
  const puncts =
    countOccurrences(text, ';') + countOccurrences(text, '{') + countOccurrences(text, '}')
  const codeMarkers = [
    'import ',
    'export ',
    'def ',
    'class ',
    'function ',
    'package ',
    'use ',
    'pub ',
    'fn ',
    '#!',
  ]
  const startsWithMarker = lines.some((line) => codeMarkers.some((m) => line.startsWith(m)))
  if (puncts / len > 0.01 || startsWithMarker) {
    return 'code'
  }
  return 'prose'
}

export interface EstimateOptions {
  /** Explicit family (wins over detection; the hint still calibrates code). */
  family?: ContentFamily
  /** File name or extension hint (`'mod.py'`, `'.json'`, `'bundle.min.js'`). */
  hint?: string
}

export interface EstimateDetail {
  tokens: number
  family: ContentFamily
  /** The language multiplier applied (1.0 outside the calibrated code family). */
  multiplier: number
}

/**
 * Calibrated estimate with its family, for surfaces that label the estimate
 * (docs, tests, the calibration page). `estimateTokens` is the display-only
 * shorthand over the same engine.
 */
export function estimateTokensDetailed(text: string, opts?: EstimateOptions): EstimateDetail {
  const hint = opts?.hint
  const family = opts?.family ?? familyFromHint(hint ?? '') ?? detectContentFamily(text)
  const constants = FAMILY_CONSTANTS[family]
  const multiplier = family === 'code' ? langMult(hint) : 1
  const counter = new RunCounter(constants, multiplier)
  counter.feed(text)
  return { tokens: counter.finish(), family, multiplier }
}

/**
 * Calibrated token estimate for `text`. The `hint` (file name or extension)
 * selects the calibrated family and, for code, the per-language multiplier;
 * without it the family is detected from content. Minimum 1 (the stub
 * contract every display consumer relies on).
 */
export function estimateTokens(text: string, hint?: string): number {
  return estimateTokensDetailed(text, { hint: hint }).tokens
}

/**
 * Incremental counting for streaming edits (M42 scope): feed chunks as they
 * arrive and read `value` at any time; `flush()` closes the trailing run and
 * makes the total EXACTLY equal to `estimateTokens` over the concatenated
 * text — a property pinned by test, not an approximation.
 */
export interface IncrementalEstimator {
  /** Feed the next chunk of a growing stream. */
  push(chunk: string): void
  /** Close the open run; afterwards `value` is the exact batch total. */
  flush(): void
  /** Tokens counted so far (exact after `flush()`). */
  readonly value: number
  /** Resolved family (hint wins; content detection on the first push). */
  readonly family: ContentFamily
}

export function createIncrementalEstimator(opts?: EstimateOptions | string): IncrementalEstimator {
  const norm: EstimateOptions = typeof opts === 'string' ? { hint: opts } : (opts ?? {})
  const hint = norm.hint
  let resolved = norm.family ?? familyFromHint(hint ?? '')
  let counter: RunCounter | null = null
  const start = (): RunCounter => {
    if (counter === null) {
      const family = resolved ?? detectContentFamily('')
      counter = new RunCounter(FAMILY_CONSTANTS[family], family === 'code' ? langMult(hint) : 1)
    }
    return counter
  }
  return {
    push(chunk: string): void {
      if (resolved === undefined && chunk.length > 0) resolved = detectContentFamily(chunk)
      start().feed(chunk)
    },
    flush(): void {
      start().finish()
    },
    get value(): number {
      // Closed runs only — reading mid-stream must never finalize the open
      // run, or a continuing suffix would be counted twice.
      return start().value
    },
    get family(): ContentFamily {
      return resolved ?? 'prose'
    },
  }
}

/** The fitted tables, exported for the calibration docs and tests. */
export const TOKEN_FAMILY_CONSTANTS = FAMILY_CONSTANTS
