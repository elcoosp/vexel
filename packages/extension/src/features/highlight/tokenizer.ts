/**
 * M52 (milestones/M52.md) — the pure registry-driven tokenizer.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Worker tokenization with incremental updates for streaming tails."
 *
 * ONE scanning function is the single opinion: the Worker body
 * (./worker.ts), the main-thread fallback (./service.ts) and the
 * synchronous hot path in code-highlight.ts all run it, so a refined
 * rule lands everywhere at once (the M42 estimator precedent).
 *
 * Contract (pinned by tests):
 * - per-line scan: streaming tails never see future lines, so a rule can
 *   never depend on look-ahead across the newline boundary;
 * - spans carry exact offsets and tile the line exactly; plain gaps are
 *   `kind: null` tokens;
 * - consecutive plain characters coalesce into ONE token (AGENTS.md §3C
 *   zero-allocation invariant — no per-character nodes);
 * - never throws: unknown languages degrade to the default grammar.
 */
import {
  resolveGrammar,
  type HighlightTokenKind,
  type LanguageGrammar,
} from './grammar-registry.ts'

export type { HighlightTokenKind }

export interface HighlightToken {
  /** Inclusive start offset into the line. */
  start: number
  /** Exclusive end offset into the line. */
  end: number
  /** `null` = plain run (coalesced). */
  kind: HighlightTokenKind | null
}

export interface HighlightLineTokens {
  line: number
  tokens: HighlightToken[]
}

interface PreparedGrammar {
  keywords: Set<string>
  lineComments: readonly string[]
  longestLineComment: number
  blockComments: ReadonlyArray<{ open: string; close: string }>
  stringDelims: readonly string[]
  stringPrefixes: readonly string[]
  decorators: boolean
  caseInsensitive: boolean
  commentNeedsWhitespaceBefore: boolean
}

const prepared = new WeakMap<LanguageGrammar, PreparedGrammar>()

function prepare(grammar: LanguageGrammar): PreparedGrammar {
  let p = prepared.get(grammar)
  if (p) return p
  const keywords = new Set<string>(
    grammar.keywordsCaseInsensitive
      ? grammar.keywords.map((k) => k.toLowerCase())
      : grammar.keywords
  )
  p = {
    keywords,
    lineComments: grammar.lineComments,
    longestLineComment: grammar.lineComments.reduce((m, c) => Math.max(m, c.length), 0),
    blockComments: grammar.blockComments ?? [],
    stringDelims: grammar.stringDelims,
    stringPrefixes: grammar.stringPrefixes ?? [],
    decorators: grammar.decorators ?? false,
    caseInsensitive: grammar.keywordsCaseInsensitive ?? false,
    commentNeedsWhitespaceBefore: grammar.commentNeedsWhitespaceBefore ?? false,
  }
  prepared.set(grammar, p)
  return p
}

const WORD_START = /[A-Za-z_]/
const WORD = /[A-Za-z0-9_]/
const DIGIT = /[0-9]/
const NUM_CONT = /[0-9a-fA-FxXoObB._eE+-]/
const BACKSLASH = String.fromCharCode(92)

/** Tokenize one line against a grammar (exact offsets, coalesced plain runs). */
export function tokenizeLine(line: string, grammar: LanguageGrammar): HighlightToken[] {
  const p = prepare(grammar)
  const tokens: HighlightToken[] = []
  let plainStart = -1
  const openPlain = (at: number): void => {
    if (plainStart < 0) plainStart = at
  }
  const closePlain = (at: number): void => {
    if (plainStart >= 0) {
      tokens.push({ start: plainStart, end: at, kind: null })
      plainStart = -1
    }
  }

  let i = 0
  while (i < line.length) {
    const ch = line[i]
    const next = i + 1 < line.length ? line[i + 1] : ''

    // Line comments (longest marker wins; YAML/Bash need a boundary).
    let commentToken: string | null = null
    if (
      p.lineComments.length > 0 &&
      (!p.commentNeedsWhitespaceBefore || i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')
    ) {
      for (const marker of p.lineComments) {
        if (marker.length > 0 && line.startsWith(marker, i)) {
          commentToken = marker
          break
        }
      }
    }
    if (commentToken !== null) {
      closePlain(i)
      tokens.push({ start: i, end: line.length, kind: 'comment' })
      i = line.length
      continue
    }

    // Block comments, scoped to the visible line (streaming safety).
    let blockMatched = false
    for (const bc of p.blockComments) {
      if (line.startsWith(bc.open, i)) {
        closePlain(i)
        const closeAt = line.indexOf(bc.close, i + bc.open.length)
        const end = closeAt === -1 ? line.length : closeAt + bc.close.length
        tokens.push({ start: i, end, kind: 'comment' })
        i = end
        blockMatched = true
        break
      }
    }
    if (blockMatched) continue

    // Strings: prefixed first (f"…", $"…", @"…"), then bare delimiters.
    let strStart = 0
    let quote = ''
    let isString = false
    if (p.stringPrefixes.length > 0 && next !== '' && p.stringDelims.includes(next)) {
      // The prefix itself need not be a word char ($ in C#, f in Python).
      if (p.stringPrefixes.includes(ch)) {
        strStart = 2
        quote = next
        isString = true
      }
    }
    if (!isString && p.stringDelims.includes(ch)) {
      strStart = 1
      quote = ch
      isString = true
    }
    if (isString) {
      closePlain(i)
      let j = i + strStart
      while (j < line.length) {
        const c = line[j]
        if (c === BACKSLASH) {
          j += 2
          continue
        }
        j += 1
        if (c === quote) break
      }
      const end = Math.min(j, line.length)
      tokens.push({ start: i, end, kind: 'string' })
      i = end
      continue
    }

    // Decorators (@dataclass, @media).
    if (p.decorators && ch === '@' && WORD_START.test(next)) {
      closePlain(i)
      let j = i + 1
      while (j < line.length && /[A-Za-z0-9_.]/.test(line[j])) j += 1
      tokens.push({ start: i, end: j, kind: 'decorator' })
      i = j
      continue
    }

    // Numeric literals (not inside an identifier).
    if (DIGIT.test(ch) && (i === 0 || !WORD.test(line[i - 1]))) {
      closePlain(i)
      let j = i + 1
      while (j < line.length && NUM_CONT.test(line[j])) {
        const cur = line[j]
        if ((cur === '+' || cur === '-') && !/[eE]/.test(line[j - 1])) break
        j += 1
      }
      tokens.push({ start: i, end: j, kind: 'number' })
      i = j
      continue
    }

    // Identifiers → keyword / function / type / plain.
    if (WORD_START.test(ch)) {
      let j = i + 1
      while (j < line.length && WORD.test(line[j])) j += 1
      const word = line.slice(i, j)
      const probe = p.caseInsensitive ? word.toLowerCase() : word
      if (p.keywords.has(probe)) {
        closePlain(i)
        tokens.push({ start: i, end: j, kind: 'keyword' })
      } else {
        let k = j
        while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k += 1
        if (k < line.length && line[k] === '(') {
          closePlain(i)
          tokens.push({ start: i, end: j, kind: 'function' })
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          closePlain(i)
          tokens.push({ start: i, end: j, kind: 'type' })
        } else {
          // Plain identifier: merge into the surrounding plain run.
          openPlain(i)
        }
      }
      i = j
      continue
    }

    openPlain(i)
    i += 1
  }
  closePlain(line.length)
  return tokens
}

/** Tokenize a whole block, one entry per line (the Worker's unit of work). */
export function tokenizeCode(code: string, lang: string): HighlightLineTokens[] {
  const grammar = resolveGrammar(lang)
  const lines = code.split('\n')
  const out: HighlightLineTokens[] = []
  for (let i = 0; i < lines.length; i += 1) {
    out.push({ line: i, tokens: tokenizeLine(lines[i] || '', grammar) })
  }
  return out
}

/** Plain-run count for a block (the coalescing invariant's measure). */
export function countPlainRuns(code: string, lang: string): number {
  let runs = 0
  for (const line of tokenizeCode(code, lang)) {
    for (const tok of line.tokens) if (tok.kind === null) runs += 1
  }
  return runs
}
