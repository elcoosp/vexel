/**
 * M50 (milestones/M50.md) — Code repair v2, the PURE stage pipeline.
 *
 *   Scope task 1: "Split into pure stages: detect → assemble → validate →
 *   render; each stage unit-tested; no DOM in assemble/validate."
 *   Scope task 2: "Authoritative path: replace head with payload code;
 *   reconstructed path: current sibling absorption logic ported behind
 *   `Assembler` interface."
 *   Scope task 4: "Loop guard: signature includes content hash; max 3
 *   re-scans per card per stream."
 *
 * This module holds the first three stages plus the pure text classifiers
 * the decision table needs (moved verbatim from `code-repair.ts`, which
 * re-exports them for API compatibility). The DOM walker in code-repair.ts
 * collects `RepairCandidate`s and executes the plan; nothing below touches
 * the DOM, so the stages are unit-testable headless (the M50 mandate) and
 * the corpus runner can replay repairs without a page.
 */

/**
 * Head length at or above which a card is treated as potentially truncated
 * even when its delimiters look closed (the long-output case).
 */
export const TRUNCATION_MIN_CHARS = 3500

// ---------------------------------------------------------------------------
// Pure text classifiers (moved verbatim from code-repair.ts — the unit
// invariants suite pins their exact behavior; keep them byte-identical).
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function countBraces(code: string): { open: number; close: number } {
  let open = 0
  let close = 0
  let quote: string | null = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') open++
    else if (ch === '}') close++
  }
  return { open, close }
}

/**
 * Build local `vexel-repair` diagnostics for a repaired code block when the
 * bridge did not provide any (the fallback path). Currently detects a structural
 * brace imbalance — the exact `delta != 0` symptom every captured debug report
 * carried as `Diagnostics: []`. Returns an empty array for balanced code so the
 * debug report stays clean for valid output (zero false positives).
 */
export function buildLocalRepairDiagnostics(code: string): BridgeFormatDiagnostic[] {
  const diags: BridgeFormatDiagnostic[] = []
  const { open, close } = countBraces(code)
  const delta = open - close
  if (delta !== 0) {
    diags.push({
      tool: 'vexel-repair',
      message:
        'Repaired code has unbalanced braces ({=' +
        String(open) +
        ', }=' +
        String(close) +
        ', delta=' +
        String(delta) +
        '); the card was likely truncated mid-expression',
    })
  }
  return diags
}

export function hasUnclosedBlockComment(code: string): boolean {
  let inBlock = false
  let inLine = false
  let quote: string | null = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    const next = code[i + 1]
    if (inLine) {
      if (ch === '\n') inLine = false
      continue
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false
        i += 1
      }
      continue
    }
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      inLine = true
      i += 1
    } else if (ch === '/' && next === '*') {
      inBlock = true
      i += 1
    } else if (ch === '"' || ch === "'" || ch === String.fromCharCode(96)) {
      quote = ch
    }
  }
  return inBlock
}

export function hasUnclosedCodeDelimiter(code: string): boolean {
  // Find every heredoc opener (`<< 'EOF'`, `<<-EOF`, `<<"X"` …). For each, decide
  // whether its body is closed by a later line equal to the marker. A body that
  // never closes makes the whole block open (return true). A body that DOES close
  // is string-literal content: braces/brackets/quotes inside it must NOT be
  // counted as code structure by the scan below. We record the [start, end) index
  // range of every closed heredoc body and skip those ranges while scanning.
  //
  // This is the root fix for the false-positive where a closed bash heredoc whose
  // body contained unbalanced braces (an HTML/SVG/CSS/JSON sheet) was mis-flagged
  // "still open" — which then cascaded into prose absorption, separate-card
  // merging and runaway indentation (see repair-debug reports 18-35 / 18-37).
  const heredocOpenRe = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g
  const closedHeredocRanges: Array<[number, number]> = []
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    // The closer is a line whose entire content is the marker (optionally indented
    // for `<<-`), mirroring the original closedRe semantics.
    const closerRe = new RegExp('(?:^|\\n)(\\s*)(' + marker + ')(\\s*)(?:\\n|$)')
    const closerMatch = closerRe.exec(code.slice(bodyStart))
    if (!closerMatch) return true // marker never closes -> genuinely open
    const bodyEnd = bodyStart + closerMatch.index + closerMatch[0].length
    closedHeredocRanges.push([bodyStart, bodyEnd])
  }

  const inClosedHeredoc = (i: number): boolean => {
    for (const [s, e] of closedHeredocRanges) {
      if (i >= s && i < e) return true
    }
    return false
  }

  let braceBalance = 0
  let quote: '"' | "'" | '`' | '"""' | "'''" | null = null
  let rawRustHashes = -1
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    const next = code[i + 1]

    // A closed heredoc body is opaque string content: skip every structural
    // character (quotes, comments, braces) inside it. Only the closing-marker
    // line itself is meaningful, and it has already been accounted for above.
    if (inClosedHeredoc(i)) continue

    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (rawRustHashes >= 0) {
      if (ch === '"') {
        let hashes = 0
        while (code[i + 1 + hashes] === '#') hashes += 1
        if (hashes >= rawRustHashes) {
          i += rawRustHashes
          rawRustHashes = -1
        }
      }
      continue
    }
    if (quote) {
      if (quote === '"""' || quote === "'''") {
        if (code.slice(i, i + 3) === quote) {
          quote = null
          i += 2
        }
        continue
      }
      if (ch === '\\' && quote !== '`') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }

    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(code[i - 1]))) {
      inLineComment = true
      continue
    }
    if (
      (ch === 'r' || (ch === 'b' && next === 'r')) &&
      (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]))
    ) {
      let scan = ch === 'b' ? i + 2 : i + 1
      let hashes = 0
      while (code[scan] === '#') {
        hashes += 1
        scan += 1
      }
      if (code[scan] === '"') {
        rawRustHashes = hashes
        i = scan
        continue
      }
    }
    if (code.slice(i, i + 3) === '"""') {
      quote = '"""'
      i += 2
      continue
    }
    if (code.slice(i, i + 3) === "'''") {
      quote = "'''"
      i += 2
      continue
    }
    if (ch === '`') {
      quote = '`'
      continue
    }
    if (ch === '"') {
      quote = '"'
      continue
    }
    if (ch === "'") {
      const nextNl = code.indexOf('\n', i + 1)
      const restOfLine = code.slice(i + 1, nextNl === -1 ? code.length : nextNl)
      if (/^[a-zA-Z_][a-zA-Z0-9_]*\b/.test(restOfLine) && !restOfLine.includes("'")) {
        continue
      }
      quote = "'"
      continue
    }
    if (ch === '{' || ch === '[') braceBalance += 1
    else if (ch === '}' || ch === ']') braceBalance -= 1
  }

  if (inBlockComment || rawRustHashes >= 0 || quote === '"""' || quote === "'''" || quote === '`')
    return true
  if (braceBalance >= 1) return true

  const nonEmptyLines = code
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trimEnd())
    .filter((l) => l.trim().length > 0)
  const lastCodeLine = nonEmptyLines[nonEmptyLines.length - 1] || ''
  if (
    /[,]\s*$/.test(lastCodeLine) ||
    /^\s*(?:async\s+def|def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*$/.test(
      lastCodeLine
    )
  ) {
    return true
  }

  return false
}

/**
 * Reports whether `code` ends inside a genuinely-open STRING-LIKE delimiter: an
 * unclosed single/double/triple quote, a template-literal backtick, a Rust raw
 * string, an open block comment, or an unclosed heredoc body.
 *
 * Unlike {@link hasUnclosedCodeDelimiter} this deliberately does NOT treat a bare
 * unbalanced `{`/`[`/`(` (or a trailing comma / `def:` line) as "open". A truncated
 * brace-delimited expression such as `{paretoPoints.length > 0 ? (` leaves braces
 * unbalanced, but no string literal is open — so prose appearing after it is a
 * sibling boundary, NOT the content of an open string. Using the coarse
 * `hasUnclosedCodeDelimiter` for the prose-absorption guard force-absorbed such
 * prose as code (repair-debug ts 12-56 / 13-57 / tsx 12-53 / 12-58, all delta=1).
 *
 * The absorption loop uses this to decide whether prose may be the content of an
 * open span (only true when a string-like delimiter is actually open) versus a
 * real sibling boundary.
 */
export function hasOpenStringOrCommentDelimiter(code: string): boolean {
  const heredocOpenRe = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    const closerRe = new RegExp('(?:^|\\n)\\s*' + marker + '\\s*(?:\\n|$)')
    if (!closerRe.test(code.slice(bodyStart))) return true
  }

  let quote: '"' | "'" | '`' | '"""' | "'''" | null = null
  let rawRustHashes = -1
  let inLineComment = false
  let inBlockComment = false

  // Closed heredoc bodies are opaque string content: skip them so a `{` inside an
  // HTML/JSON heredoc body is not mistaken for code structure.
  const closedHeredocRanges: Array<[number, number]> = []
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    const closerRe = new RegExp('(?:^|\\n)(\\s*)(' + marker + ')(\\s*)(?:\\n|$)')
    const closerMatch = closerRe.exec(code.slice(bodyStart))
    if (!closerMatch) continue
    closedHeredocRanges.push([bodyStart, bodyStart + closerMatch.index + closerMatch[0].length])
  }
  const inClosedHeredoc = (i: number): boolean => {
    for (const [s, e] of closedHeredocRanges) {
      if (i >= s && i < e) return true
    }
    return false
  }

  for (let i = 0; i < code.length; i++) {
    if (inClosedHeredoc(i)) continue
    const ch = code[i]
    const next = code[i + 1]
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (rawRustHashes >= 0) {
      if (ch === '"') {
        let hashes = 0
        while (code[i + 1 + hashes] === '#') hashes += 1
        if (hashes >= rawRustHashes) {
          i += rawRustHashes
          rawRustHashes = -1
        }
      }
      continue
    }
    if (quote) {
      if (quote === '"""' || quote === "'''") {
        if (code.slice(i, i + 3) === quote) {
          quote = null
          i += 2
        }
        continue
      }
      if (ch === '\\' && quote !== '`') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(code[i - 1]))) {
      inLineComment = true
      continue
    }
    if (
      (ch === 'r' || (ch === 'b' && next === 'r')) &&
      (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]))
    ) {
      let scan = ch === 'b' ? i + 2 : i + 1
      let hashes = 0
      while (code[scan] === '#') {
        hashes += 1
        scan += 1
      }
      if (code[scan] === '"') {
        rawRustHashes = hashes
        i = scan
        continue
      }
    }
    if (code.slice(i, i + 3) === '"""') {
      quote = '"""'
      i += 2
      continue
    }
    if (code.slice(i, i + 3) === "'''") {
      quote = "'''"
      i += 2
      continue
    }
    if (ch === '`') {
      quote = '`'
      continue
    }
    if (ch === '"') {
      quote = '"'
      continue
    }
    if (ch === "'") {
      const nextNl = code.indexOf('\n', i + 1)
      const restOfLine = code.slice(i + 1, nextNl === -1 ? code.length : nextNl)
      if (/^[a-zA-Z_][a-zA-Z0-9_]*\b/.test(restOfLine) && !restOfLine.includes("'")) {
        continue
      }
      quote = "'"
      continue
    }
  }

  return inBlockComment || rawRustHashes >= 0 || quote !== null
}

export function looksLikeCodeFragment(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return false
  if (
    /^(?:@[a-zA-Z_][a-zA-Z0-9_.]*|#\[(?:cfg|derive|allow|test|tokio|async_trait)|#(?:include|define|ifdef|ifndef|pragma)\b|(?:pub(?:\s*\([^)]*\))?\s+|public\s+|private\s+|protected\s+|internal\s+|final\s+|sealed\s+|abstract\s+|open\s+|override\s+|static\s+|async\s+|unsafe\s+|extern\s+(?:"[^"]*"\s+)?)*(?:fn|struct|enum|trait|impl|mod|type|const|static|macro_rules!|function|class|data\s+class|interface|protocol|extension|actor|object|namespace|template\s*<|typedef|export|import|from\s+\S+\s+import|def|func|package|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|INDEX|TRIGGER)|SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE)\b)/.test(
      lines[0]
    ) ||
    /^(?:"""|'''|r#*["']|`|EOF)\s*(?:;|\)|\]|\})?\s*$/.test(lines[lines.length - 1])
  ) {
    return true
  }
  let hits = 0
  let codeLines = 0
  let commentLines = 0
  for (const line of lines) {
    if (/^(?:\/\/|#|\/\*|\*(?:\/|$|\s)|--(?:\s|$))/.test(line)) {
      commentLines += 1
      continue
    }
    codeLines += 1
    if (
      /^(?:if|elif|else|fi|then|for|while|do|done|case|esac|switch|return|const|let|var|function|async|await|class|interface|type|enum|export|import|from|try|catch|finally|throw|new|readonly|public|private|protected|static|abstract|override|declare|namespace|module|this\.|self\.|def|assert|print|raise|yield|del|pass|break|continue|global|nonlocal|fn|pub|struct|impl|match|func|package|WITH|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|BEGIN|COMMIT|ROLLBACK|DECLARE|RETURN|RETURNS|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|GROUP|ORDER|HAVING|LIMIT|VALUES|RETURNING|PARTITION|ROWS|RANGE|UNION|EXCEPT|INTERSECT|CASE|WHEN|THEN|END|set|unset|source|sudo|cd|mkdir|cp|mv|rm|chmod|chown|touch|ln|echo|printf|cat|grep|rg|sed|awk|find|xargs|curl|wget|git|cargo|rustc|rustup|pnpm|npm|yarn|npx|node|deno|bun|python3?|pip|uv|go|make|cmake|docker|kubectl|codesign|launchctl)\b/.test(
        line
      ) ||
      /^(?:--|\/\*)/.test(line) ||
      /^!\s*[a-zA-Z0-9_./-]+/.test(line) ||
      /^\(\s*\d+\s*,/.test(line) ||
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b/.test(
        line
      ) ||
      /[{};=]$/.test(line) ||
      line.endsWith(';') ||
      /^[\])}][;,]?$/.test(line) ||
      /^['"][^'"\n]*['"]\s*[,)\]]*$/.test(line) ||
      /^[a-zA-Z_$][a-zA-Z0-9_$.]*\s*\(/.test(line) ||
      /^[a-zA-Z_$][a-zA-Z0-9_$?]*\s*:\s*\S+/.test(line) ||
      /^@[a-zA-Z_][a-zA-Z0-9_.]*/.test(line) ||
      /^[a-zA-Z_][a-zA-Z0-9_.,[\]]*\s*(?:\+=|-=|\*=|\/=|=)\s*[^=]/.test(line)
    ) {
      hits += 1
    }
  }
  if (codeLines === 0) return commentLines > 0
  if (lines.length === 1 && /:\s*$/.test(lines[0])) {
    // A single-line "label:" is ambiguous. Accept it as code when it carries any
    // code signal already detected by the hits metric (an ISO-8601 log line, a
    // keyword, a function call, an assignment, etc.) or when it is a real Python
    // compound-statement header (else:/except:/finally:/elif x:/case x:). Only
    // reject the pure "YAML key" / capitalized prose lead-in with no code signal.
    const isCompoundHeader = /^\s*(?:elif\b|else\b|except\b|finally\b|case\b)[^:]*:\s*$/.test(
      lines[0]
    )
    return isCompoundHeader || hits > 0
  }
  return hits / codeLines >= 0.45
}

/**
 * M11 (milestones/M11.md): "Replace `franc-min` (language-ID for prose
 * detection in repair) with a targeted heuristic or lazy-load it only when
 * the ambiguity branch is reached." The walker calls this synchronously on
 * the streaming hot path, so the targeted heuristic wins: the ambiguity
 * branch only ever answers "does this candidate read as written language or
 * as symbol soup", and two statistics decide that without a 40 kB trigram
 * table:
 * - any non-Latin script letter (Greek, Cyrillic, Hebrew, Arabic, Indic,
 *   Thai, CJK, Hangul, Kana...) is written language — no script ships code
 *   in that corpus;
 * - Latin candidates are judged by their vowel share, which sits around
 *   30–50% for EVERY Latin-script language and collapses for identifiers,
 *   hashes and base64 blobs. The band is deliberately wide so accented
 *   prose (FR/PT/DE...) and vowel-poor but real prose still pass.
 * Locale-independent by construction — no EN/FR literal anywhere (the M0
 * BUG class this replaces).
 */
const LATIN_VOWELS = /[aeiouyàâäãéèêëíìîïóòôõùúûüÿæœAEIOUYÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÕÙÚÛÜŸÆŒ]/
const LATIN_LETTER = /[a-zA-Z\u00C0-\u024F]/

function looksLikeWrittenLanguage(candidate: string): boolean {
  for (const ch of candidate) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 0x0250) continue // Latin-1/Latin Extended/IPA/diacritics
    if ((cp >= 0x2000 && cp <= 0x206f) || (cp >= 0x00a0 && cp <= 0x00bf)) continue
    // general punctuation (dashes, quotes, ellipsis) and Latin punctuation
    if (cp >= 0x0370) return true // Greek/Cyrillic/Hebrew/Arabic/Indic/Thai/CJK/Hangul/Kana and beyond
    // 0x0250–0x036F (IPA extensions, combining marks): stays Latin-script
  }
  let letters = 0
  let vowels = 0
  for (const ch of candidate) {
    if (LATIN_LETTER.test(ch)) {
      letters++
      if (LATIN_VOWELS.test(ch)) vowels++
    }
  }
  if (letters < 6) return false
  const share = vowels / letters
  return share >= 0.15 && share <= 0.85
}

export function isNaturalLanguageProseBlock(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const openFollowUp = String.fromCharCode(60) + 'FollowUp>'
  if (trimmed.includes(openFollowUp)) return true
  if (/^(?:--|–|—|\/\/|\/\*|#)/.test(trimmed)) return false
  const firstLine = (trimmed.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim()
  if (!firstLine) return false
  if (
    /^(?:[{}()[\];#<>/\\$@]|import\b|from\b|export\b|const\b|let\b|var\b|function\b|def\b|class\b|for\b|while\b|if\b|elif\b|else\b|return\b|cat\b|pnpm\b|npm\b|yarn\b|node\b|python3?\b|git\b|cd\b|rm\b|mkdir\b|EOF\b|["'`])/.test(
      firstLine
    )
  ) {
    return false
  }
  const words = firstLine.split(/\s+/).filter(Boolean)
  if (words.length < 4) return false
  // Strip inline code spans / paths before trigram natural-language detection
  const proseCandidate = firstLine
    .replace(/`[^`]+`/g, ' ')
    .replace(/(?:\.?\/)?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const isNaturalLang =
    proseCandidate.length >= 18 ? looksLikeWrittenLanguage(proseCandidate) : false
  const startsCapitalizedSentence = /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][a-zàâäéèêëîïôöùûüç]+/.test(firstLine)
  const isLeadInColonSentence =
    startsCapitalizedSentence &&
    words.length >= 3 &&
    firstLine.endsWith(':') &&
    !/[={};()]/.test(firstLine)
  return (
    isLeadInColonSentence || (startsCapitalizedSentence && (isNaturalLang || words.length >= 6))
  )
}

// ---------------------------------------------------------------------------
// M50 stage: candidates. The DOM walker hands the assembler pre-classified,
// pre-cleaned candidates — no DOM below this line.
// ---------------------------------------------------------------------------

/** One walker-extracted sibling, cleaned and classified (no DOM handles). */
export interface RepairCandidate {
  /**
   * - `text`: a bare text node between blocks;
   * - `chunk`: a response-chunk / parent-sibling element cleaned by
   *   `extractCleanSiblingCode` (the absorption loop's main branch);
   * - `code-sibling`: a distinct single-`pre>code` card (merged only when
   *   the assembled code is open or chunks already exist);
   * - `poisoned`: a poisoned markdown/FollowUp card (terminal);
   * - `footer`: a Google legal footer (terminal).
   */
  kind: 'text' | 'chunk' | 'code-sibling' | 'poisoned' | 'footer'
  /** Cleaned text (nbsp-normalized + trimmed) the decision table reads. */
  text: string
  /** `code-sibling` only: the sibling card's own code text. */
  secText?: string
  /** `chunk` only: the element is a semantic heading (restore `# ` prefix). */
  isSemanticHeading?: boolean
  /** `poisoned` only: the extracted raw markdown for the follow-up card. */
  poisonedMarkdown?: string
}

const INTRO_COLON_RE =
  /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][a-zàâäéèêëîïôöùûüç]+(?:\s+[a-zàâäéèêëîïôöùûüçA-Z0-9_-]+){2,}:$/
const FOLLOWUP_TAG = String.fromCharCode(60) + 'FollowUp>'

// ---------------------------------------------------------------------------
// M50 stage: detect.
// ---------------------------------------------------------------------------

export interface DetectInput {
  headCode: string
  /** The payload carrier's full code ('' when the card carries no payload). */
  payloadFullCode: string
  /** The turn is finished (adapter turnState + completion anchors). */
  turnFinished: boolean
}

export type DetectVerdict =
  | { action: 'none'; reason: 'short-and-closed'; finalize: boolean }
  | {
      action: 'assemble'
      reason: 'payload' | 'long-head' | 'open-delimiter'
      finalize: false
    }

/**
 * Stage 1 — decide whether the card needs assembly at all. Verbatim port of
 * the early-bail rule: "no payload AND short AND closed" repairs nothing
 * (a finished turn is finalized instead); any of payload / long head /
 * open delimiter sends the card into assembly.
 */
export function detectTruncation(input: DetectInput): DetectVerdict {
  if (input.payloadFullCode) {
    return { action: 'assemble', reason: 'payload', finalize: false }
  }
  if (input.headCode.length >= TRUNCATION_MIN_CHARS) {
    return { action: 'assemble', reason: 'long-head', finalize: false }
  }
  if (hasUnclosedCodeDelimiter(input.headCode)) {
    return { action: 'assemble', reason: 'open-delimiter', finalize: false }
  }
  return { action: 'none', reason: 'short-and-closed', finalize: input.turnFinished }
}

// ---------------------------------------------------------------------------
// M50 stage: assemble (the Assembler seam).
// ---------------------------------------------------------------------------

export interface AssembleContext {
  /**
   * Expected spill budget from the payload (0 when absent): while the
   * absorbed text is below this budget, otherwise-rejected fragments are
   * still absorbed (verbatim `withinWizBudget` semantics).
   */
  expectedSpillChars: number
}

export type AssembleStopReason =
  | 'exhausted'
  | 'prose-boundary'
  | 'footer'
  | 'poisoned'
  | 'fragment-boundary'
  | 'payload'

export interface AssembleOutcome {
  /** The absorbed text chunks, in order (the assembled tail). */
  chunks: string[]
  /** Indices into the candidate array absorbed as spilled code. */
  absorbed: number[]
  /**
   * A terminal boundary was reached (poisoned card, legal footer, or a
   * prose/natural-intro boundary in the chunk branch). Mirrors the original
   * `reachedTerminalBoundary` flag: a plain fragment boundary or a bare
   * text-node prose stop does NOT set it.
   */
  terminal: boolean
  /** Index of the poisoned candidate, when the stop happened there. */
  poisonedIndex: number | null
  /** Why assembly stopped (observability seam). */
  stopReason: AssembleStopReason
}

/**
 * The assembler seam (M50 scope task 2): "reconstructed path: current
 * sibling absorption logic ported behind `Assembler` interface."
 */
export interface RepairAssembler {
  readonly id: 'authoritative' | 'reconstructed'
  /**
   * Decide which candidates to absorb after `head` (+ `previousTail`).
   * Pure: reads only the candidate list and the delimiter state of the
   * assembled-so-far text; never touches the DOM.
   */
  assemble(
    head: string,
    previousTail: string,
    candidates: readonly RepairCandidate[],
    ctx: AssembleContext
  ): AssembleOutcome
}

/**
 * The reconstructed assembler: the sibling absorption decision table from
 * `repairBrokenSequenceFromCodeCard`, ported verbatim (B2/B3 semantics
 * preserved — prose-break guards, string-like-open absorption, heredoc
 * bodies, semantic headings, legal footers, poisoned cards, the payload
 * spill budget).
 */
export function createReconstructedAssembler(): RepairAssembler {
  const assemble = (
    headCode: string,
    previousTail: string,
    candidates: readonly RepairCandidate[],
    ctx: AssembleContext
  ): AssembleOutcome => {
    const spilledChunks: string[] = []
    const absorbed: number[] = []
    let absorbedChars = previousTail.length
    let terminal = false
    let poisonedIndex: number | null = null
    let stopReason: AssembleStopReason = 'exhausted'

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]
      const withinWizBudget =
        ctx.expectedSpillChars > 0 && absorbedChars < ctx.expectedSpillChars + 64
      const assembledSoFar = [headCode, previousTail, ...spilledChunks].filter(Boolean).join('\n')

      if (candidate.kind === 'text') {
        const rawTextNode = candidate.text.replace(/\u00a0/g, ' ').trim()
        if (!rawTextNode) continue
        // A prose break must not fire while a STRING-LIKE delimiter is open: the
        // prose is then the content of the open string/template literal/heredoc
        // (e.g. French email greetings inside `return html\`…Bonjour ${…}`), not a
        // sibling boundary. But a bare unbalanced brace (a truncated expression
        // like `{paretoPoints.length > 0 ? (`) is NOT an open string — prose after
        // it is a sibling boundary and must break, otherwise it is force-absorbed
        // as code and leaves the repaired code structurally unbalanced
        // (repair-debug ts 12-56 / 13-57 / tsx 12-53 / 12-58, all delta=1).
        const stringLikeOpen = hasOpenStringOrCommentDelimiter(assembledSoFar)
        if (isNaturalLanguageProseBlock(rawTextNode) && !stringLikeOpen) {
          stopReason = 'prose-boundary'
          break
        }
        if (withinWizBudget || stringLikeOpen || looksLikeCodeFragment(rawTextNode)) {
          absorbed.push(i)
          spilledChunks.push(rawTextNode)
          absorbedChars += rawTextNode.length + 1
        } else {
          stopReason = 'fragment-boundary'
          break
        }
        continue
      }

      if (candidate.kind === 'code-sibling') {
        const assembledOpen = hasUnclosedCodeDelimiter(assembledSoFar)
        const secText = (candidate.secText || '').replace(/\n$/, '')
        if ((spilledChunks.length > 0 || assembledOpen) && secText.trim().length > 0) {
          absorbed.push(i)
          spilledChunks.push(secText)
          continue
        }
        stopReason = 'fragment-boundary'
        break
      }

      if (candidate.kind === 'poisoned') {
        poisonedIndex = i
        terminal = true
        stopReason = 'poisoned'
        break
      }

      if (candidate.kind === 'footer') {
        terminal = true
        stopReason = 'footer'
        break
      }

      // kind === 'chunk' — the response-chunk / parent-sibling branch.
      const cleaned = candidate.text.replace(/\u00a0/g, ' ').trim()
      if (!cleaned) continue
      const stillOpen = hasUnclosedCodeDelimiter(assembledSoFar)
      const stringLikeOpen = hasOpenStringOrCommentDelimiter(assembledSoFar)
      if ((stillOpen || withinWizBudget) && candidate.isSemanticHeading) {
        absorbed.push(i)
        spilledChunks.push('# ' + cleaned)
        absorbedChars += cleaned.length + 3
        continue
      }
      const isNaturalIntroColon = INTRO_COLON_RE.test(cleaned)
      const inOpenBlockComment = hasUnclosedBlockComment(assembledSoFar)
      const hasFollowUpTag = cleaned.includes(FOLLOWUP_TAG)
      const isProse =
        !hasFollowUpTag && inOpenBlockComment ? false : isNaturalLanguageProseBlock(cleaned)

      // Same invariant as the text branch: a prose break is only a terminal
      // boundary when NO string-like delimiter is open. A bare unbalanced brace
      // (truncated expression) is not an open string, so prose after it is a
      // real sibling boundary and must terminate the spill rather than be
      // force-absorbed as code (B2: ts/tsx delta=1 reports).
      if (
        (isProse || (!withinWizBudget && !inOpenBlockComment && isNaturalIntroColon)) &&
        !stringLikeOpen
      ) {
        terminal = true
        stopReason = 'prose-boundary'
        break
      }
      if (
        !withinWizBudget &&
        !stringLikeOpen &&
        spilledChunks.length === 0 &&
        INTRO_COLON_RE.test(cleaned)
      ) {
        stopReason = 'fragment-boundary'
        break
      }
      const looksLike = looksLikeCodeFragment(cleaned)

      if (withinWizBudget || stringLikeOpen || looksLike) {
        absorbed.push(i)
        spilledChunks.push(cleaned)
        absorbedChars += cleaned.length + 1
      } else {
        stopReason = 'fragment-boundary'
        break
      }
    }

    return { chunks: spilledChunks, absorbed, terminal, poisonedIndex, stopReason }
  }

  return { id: 'reconstructed', assemble }
}

/**
 * The authoritative assembler (M50 scope task 2, first half): "replace head
 * with payload code." The carrier's full code IS the assembled result — no
 * sibling absorption, nothing deleted.
 */
export function createPayloadAssembler(payload: { lang: string; code: string }): RepairAssembler {
  return {
    id: 'authoritative',
    assemble: (): AssembleOutcome => ({
      chunks: [payload.code],
      absorbed: [],
      terminal: false,
      poisonedIndex: null,
      stopReason: 'payload',
    }),
  }
}

// ---------------------------------------------------------------------------
// M50 stage: validate.
// ---------------------------------------------------------------------------

export interface ValidationVerdict {
  /** No open code delimiter (heredoc / string / comment / brace). */
  closed: boolean
  /** open braces − close braces over the assembled text (the B4 metric). */
  braceDelta: number
  /** braceDelta === 0 (the zero-false-positive invariant's observable). */
  balanced: boolean
  /** closed && balanced — the "card may be finalized" bar. */
  ok: boolean
}

/**
 * Stage 3 — validate the assembled text WITHOUT the DOM: delimiter closure
 * plus brace balance. The renderer uses the verdict for finality and the
 * B4 local diagnostic; the non-destructive bailout reads it too.
 */
export function validateAssembled(code: string): ValidationVerdict {
  const closed = !hasUnclosedCodeDelimiter(code)
  const { open, close } = countBraces(code)
  const braceDelta = open - close
  return { closed, braceDelta, balanced: braceDelta === 0, ok: closed && braceDelta === 0 }
}

// ---------------------------------------------------------------------------
// M50 pipeline: planRepair = detect-free plan over the three pure stages.
// ---------------------------------------------------------------------------

export type RepairProvenance = 'authoritative' | 'reconstructed'

export interface PlanRepairInput {
  headCode: string
  previousTail: string
  candidates: readonly RepairCandidate[]
  /** The payload carrier when the card carries one, null otherwise. */
  payload: { lang: string; code: string } | null
  lang: string
  /**
   * The reindenter for the reconstructed tail (code-repair.ts binds
   * `reconstructStructuralIndentation`). Optional: the default joins head
   * and tail with a newline, which is what the corpus runner compares
   * against the payload text.
   */
  reindent?: ReindentFn
}

export interface RepairPlan {
  /** Which assembler's output was chosen. */
  path: RepairProvenance
  /** Provenance of the assembled text (payload-backed vs DOM-rebuilt). */
  provenance: RepairProvenance
  /** The chosen assembled code (pre-formatter). */
  assembled: string
  /** The raw tail chunks joined (the debug bundle's text). */
  combinedTailRaw: string
  /** The reconstructed outcome (chunk list + absorbed indices). */
  outcome: AssembleOutcome
  /** The stage-3 verdict over the chosen code. */
  validation: ValidationVerdict
  /** Index of the poisoned candidate, when one stopped the spill. */
  poisonedIndex: number | null
  /** Why the reconstructed assembly stopped. */
  stopReason: AssembleStopReason
}

/**
 * The M50 reindentation seam: the caller binds
 * `reconstructStructuralIndentation` (code-highlight.ts) so this pure
 * pipeline module stays free of the highlighter module's DOM helpers.
 */
export type ReindentFn = (head: string, tail: string, lang: string) => string

/**
 * Plan the repair: run the reconstructed assembler, derive the payload
 * replacement (verbatim `wizFullCode` semantics — the payload wins only
 * when it is strictly longer than the visible head + 12 chars and ends up
 * longer than the DOM assembly), and validate the chosen text. Pure.
 */
export function planRepair(input: PlanRepairInput): RepairPlan {
  const wizFullCode =
    input.payload && input.payload.code.length > input.headCode.length + 12
      ? input.payload.code.replace(/\n$/, '')
      : ''
  const expectedSpillChars = wizFullCode
    ? Math.max(0, wizFullCode.length - input.headCode.length)
    : 0

  const outcome = createReconstructedAssembler().assemble(
    input.headCode,
    input.previousTail,
    input.candidates,
    { expectedSpillChars }
  )
  const combinedTailRaw = [input.previousTail, ...outcome.chunks].filter(Boolean).join('\n')
  const reindent =
    input.reindent ?? ((head: string, tail: string) => (tail ? head + '\n' + tail : head))
  const domAssembled =
    combinedTailRaw.length > 0
      ? reindent(input.headCode, combinedTailRaw, input.lang)
      : input.headCode
  const authoritativeWins = Boolean(wizFullCode) && wizFullCode.length >= domAssembled.length
  const assembled = authoritativeWins ? wizFullCode : domAssembled
  return {
    path: authoritativeWins ? 'authoritative' : 'reconstructed',
    provenance: authoritativeWins ? 'authoritative' : 'reconstructed',
    assembled,
    combinedTailRaw,
    outcome,
    validation: validateAssembled(assembled),
    poisonedIndex: outcome.poisonedIndex,
    stopReason: outcome.stopReason,
  }
}

// ---------------------------------------------------------------------------
// M50 loop guard: content-hash signature + per-card rescan budget.
// ---------------------------------------------------------------------------

/**
 * 32-bit FNV-1a over the text's UTF-16 code units, as 8-char lowercase hex.
 * The M50 loop guard hashes content (not just lengths) so a same-length
 * mutation still invalidates the card signature — "signature includes
 * content hash".
 */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export interface SignatureParts {
  /** The visible code text of the card. */
  codeText: string
  /** Concatenated text of the non-Vexel siblings after the anchor. */
  siblingText: string
  /** The turn is finished. */
  finished: boolean
}

/**
 * The M50 card signature: lengths AND content hashes. Verbatim layout of
 * the M0-era signature (`len|count:chars|finished`) extended with the two
 * content hashes — a same-length sibling edit now invalidates the card.
 */
export function repairSignature(parts: SignatureParts): string {
  return (
    String(parts.codeText.length) +
    '|' +
    fnv1a(parts.codeText) +
    '|' +
    fnv1a(parts.siblingText) +
    '|' +
    (parts.finished ? '1' : '0')
  )
}

/** "max 3 re-scans per card per stream" (M50 scope task 4). */
export const MAX_RESCANS_PER_CARD = 3

export interface RescanBudget<K> {
  /** May another re-scan of `key` begin? */
  shouldRescan(key: K): boolean
  /** Record that one re-scan was scheduled for `key`. */
  record(key: K): void
  /** How many re-scans have been scheduled for `key` so far. */
  used(key: K): number
  /**
   * Reset the budget for `key` — the card finalized, or the repair made
   * real progress (new content absorbed), so the stream may continue.
   */
  reset(key: K): void
}

/**
 * Per-card re-scan budget: after MAX_RESCANS_PER_CARD scheduled re-scans
 * without progress the card is left alone (the M-10 runaway-loop guard).
 * Keyed by caller identity (the DOM layer uses the card element itself).
 */
export function createRescanBudget<K>(max: number = MAX_RESCANS_PER_CARD): RescanBudget<K> {
  const counts = new Map<K, number>()
  return {
    shouldRescan(key: K): boolean {
      return (counts.get(key) ?? 0) < max
    },
    record(key: K): void {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
    used(key: K): number {
      return counts.get(key) ?? 0
    },
    reset(key: K): void {
      counts.delete(key)
    },
  }
}

/** Bridge format status/diagnostic types shared with the DOM layer. */
export type BridgeFormatStatus = 'formatted' | 'syntax_error' | 'unavailable' | 'timeout' | 'empty'

export interface BridgeFormatDiagnostic {
  tool: string
  line?: number
  column?: number
  message: string
}
