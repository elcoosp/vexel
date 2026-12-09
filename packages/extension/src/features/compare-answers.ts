/**
 * compare-answers — the M122 compare-two-answers semantics (pure layer).
 *
 *   M122 (milestones/M122.md): "Compare two answers (regenerations,
 *   branches or threads) with text and code diffs and a merge-to-notes
 *   workflow."
 *   Scope pinned here:
 *   - "Pick two turns/threads; semantic paragraph alignment." →
 *     alignParagraphs rows two answers' paragraphs with an LCS over
 *     whitespace-normalized text (reflow never breaks the alignment);
 *     the same fixture-shaped input the M60 turn sources and the M108
 *     library turns both project into.
 *   - "Code diff with syntax highlighting." → the code blocks pair by
 *     language + similarity and the per-pair line diff is golden-pinned;
 *     the SYNTAX HIGHLIGHTING stays with the M52 pure tokenizer in the
 *     panel (this layer stays DOM-free).
 *   - "Highlight unique points per side." → uniquePoints names exactly
 *     the paragraph texts that exist on one side and not the other.
 *   - "Export comparison." → exportCompareMarkdown renders the whole
 *     report as a Markdown document (summary line, marked rows, fenced
 *     code diffs).
 *   - "Keyboard navigation." → planCompareNavigation is the decision
 *     table the panel's keyboard model renders (rows, changed-row jumps,
 *     code-diff jumps; boundaries answer null, unknown ids re-resolve
 *     from the start — the M60 rail's navigation contract).
 *
 * Acceptance criteria pinned by the suites and the bench:
 *   - "Alignment correct on fixtures." → the FIRST unit test encodes it.
 *   - "Diff of 1k-line code responsive." → diffLines trims the common
 *     prefix/suffix and runs a bounded LCS (degrades past 4M cells to
 *     whole-side rows — never hangs); the number is measured by
 *     compare-answers.bench.ts.
 *   - "Accessible layout." → every report row is navigable and labelled;
 *     the DOM suite pins the landmarks.
 *
 * Privacy: local by construction — no network primitive, no storage, no
 * chrome.* (the M121 pure-layer discipline).
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export interface CompareCodeBlock {
  /** The M49 language tag (null when the host did not label it). */
  language: string | null
  code: string
}

/** One comparison side: an answer (turn) or a whole thread's answers. */
export interface CompareSide {
  /** Stable id the panel re-resolves (turn id or library thread id). */
  id: string
  label: string
  /** The answer's paragraph texts (text/heading/list/table blocks). */
  paragraphs: readonly string[]
  /** The answer's code blocks in order. */
  codeBlocks: readonly CompareCodeBlock[]
}

export type AlignKind = 'same' | 'changed' | 'only-a' | 'only-b'

export interface ParagraphAlign {
  kind: AlignKind
  /** 0-based paragraph indexes (null = the side has no such paragraph). */
  aIndex: number | null
  bIndex: number | null
  aText: string | null
  bText: string | null
}

export interface UniquePoint {
  side: 'a' | 'b'
  /** The paragraph's index on its own side. */
  paragraphIndex: number
  text: string
}

export interface DiffLineRow {
  kind: 'same' | 'add' | 'del'
  text: string
  /** 1-based line number in A's ORIGINAL block (del/same rows). */
  lineA?: number
  /** 1-based line number in B's ORIGINAL block (add/same rows). */
  lineB?: number
}

export interface CodeDiffPair {
  aIndex: number | null
  bIndex: number | null
  language: string | null
  rows: readonly DiffLineRow[]
  added: number
  removed: number
}

export interface CompareReport {
  a: { id: string; label: string }
  b: { id: string; label: string }
  rows: readonly ParagraphAlign[]
  codeDiffs: readonly CodeDiffPair[]
  uniqueA: readonly UniquePoint[]
  uniqueB: readonly UniquePoint[]
  /** same / max(paragraphs) — 1 for two empty sides. */
  similarity: number
  sameCount: number
  changedCount: number
  onlyACount: number
  onlyBCount: number
}

/** The keyboard navigation target (the panel's roving model). */
export type CompareNavTarget = { kind: 'row'; index: number } | { kind: 'code'; index: number }
export type CompareNavCommand =
  | 'next'
  | 'prev'
  | 'next-diff'
  | 'prev-diff'
  | 'next-code'
  | 'prev-code'

// ---------------------------------------------------------------------------
// Normalization (semantic paragraphs)
// ---------------------------------------------------------------------------

/** Collapse whitespace runs — reflowed paragraphs still align. */
function normalizeParagraph(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// ---------------------------------------------------------------------------
// The line diff (prefix/suffix trim + bounded LCS)
// ---------------------------------------------------------------------------

/** Past this many cells the diff degrades to whole-side rows (never hangs). */
const DIFF_CELL_BUDGET = 4_000_000

/**
 * The golden-pinned line diff. `same` rows carry BOTH line numbers, `del`
 * rows A's and `add` rows B's (1-based, in the ORIGINAL blocks).
 */
export function diffLines(a: string, b: string): readonly DiffLineRow[] {
  const aLines = a.length === 0 ? [] : a.split('\n')
  const bLines = b.length === 0 ? [] : b.split('\n')

  // Trim the common prefix/suffix first — the 1k-line acceptance path
  // usually differs in a hunk, so the LCS shrinks to it.
  let start = 0
  while (start < aLines.length && start < bLines.length && aLines[start] === bLines[start]) start++
  let endA = aLines.length
  let endB = bLines.length
  while (endA > start && endB > start && aLines[endA - 1] === bLines[endB - 1]) {
    endA--
    endB--
  }
  const rows: DiffLineRow[] = []
  for (let i = 0; i < start; i++) {
    rows.push({ kind: 'same', text: aLines[i]!, lineA: i + 1, lineB: i + 1 })
  }
  const midA = aLines.slice(start, endA)
  const midB = bLines.slice(start, endB)
  if (midA.length * midB.length > DIFF_CELL_BUDGET) {
    // Degrade honestly: the whole middle becomes del/add blocks.
    midA.forEach((text, i) => rows.push({ kind: 'del', text, lineA: start + i + 1 }))
    midB.forEach((text, i) => rows.push({ kind: 'add', text, lineB: start + i + 1 }))
  } else {
    const ops = lcsDiff(midA, midB)
    let ai = 0
    let bi = 0
    for (const op of ops) {
      if (op === 'same') {
        rows.push({ kind: 'same', text: midA[ai]!, lineA: start + ai + 1, lineB: start + bi + 1 })
        ai++
        bi++
      } else if (op === 'del') {
        rows.push({ kind: 'del', text: midA[ai]!, lineA: start + ai + 1 })
        ai++
      } else {
        rows.push({ kind: 'add', text: midB[bi]!, lineB: start + bi + 1 })
        bi++
      }
    }
  }
  for (let i = 0; i < aLines.length - endA; i++) {
    const ai = endA + i
    const bi = endB + i
    rows.push({ kind: 'same', text: aLines[ai]!, lineA: ai + 1, lineB: bi + 1 })
  }
  return rows
}

/**
 * LCS edit script over the middle sections: 'same' | 'del' | 'add' per
 * step. DP with two Int32Array rows (lengths only — the script is
 * recovered by a second bounded pass over the lengths table, kept in one
 * allocation since midA.length * midB.length ≤ the cell budget).
 */
function lcsDiff(a: readonly string[], b: readonly string[]): readonly ('same' | 'del' | 'add')[] {
  const n = a.length
  const m = b.length
  if (n === 0) return b.map(() => 'add' as const)
  if (m === 0) return a.map(() => 'del' as const)
  // Bounded by the caller's cell guard.
  const widths = m + 1
  const table = new Int32Array((n + 1) * widths)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * widths + j] =
        a[i] === b[j]
          ? table[(i + 1) * widths + (j + 1)]! + 1
          : Math.max(table[(i + 1) * widths + j]!, table[i * widths + (j + 1)]!)
    }
  }
  const ops: Array<'same' | 'del' | 'add'> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push('same')
      i++
      j++
    } else if (table[(i + 1) * widths + j]! >= table[i * widths + (j + 1)]!) {
      ops.push('del')
      i++
    } else {
      ops.push('add')
      j++
    }
  }
  while (i < n) {
    ops.push('del')
    i++
  }
  while (j < m) {
    ops.push('add')
    j++
  }
  return ops
}

/** Count the rows' adds/removals (the pair badges). */
function countChanges(rows: readonly DiffLineRow[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const row of rows) {
    if (row.kind === 'add') added++
    else if (row.kind === 'del') removed++
  }
  return { added, removed }
}

// ---------------------------------------------------------------------------
// Code block pairing ("Code diff with syntax highlighting." — the diff half)
// ---------------------------------------------------------------------------

/** Overlap of the paired blocks' trimmed lines — the similarity metric. */
function codeSimilarity(a: CompareCodeBlock, b: CompareCodeBlock): number {
  const aSet = new Set(
    a.code
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '')
  )
  if (aSet.size === 0) return b.code.trim() === '' ? 1 : 0
  let hits = 0
  const bSet = new Set(
    b.code
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '')
  )
  for (const line of bSet) if (aSet.has(line)) hits++
  return (2 * hits) / (aSet.size + bSet.size)
}

function pairCodeBlocks(
  a: readonly CompareCodeBlock[],
  b: readonly CompareCodeBlock[]
): readonly CodeDiffPair[] {
  const pairs: CodeDiffPair[] = []
  const usedB = new Set<number>()
  for (let ai = 0; ai < a.length; ai++) {
    const blockA = a[ai]!
    let bestB: number | null = null
    let bestScore = -1
    for (let bi = 0; bi < b.length; bi++) {
      if (usedB.has(bi)) continue
      const blockB = b[bi]!
      const sameLang =
        (blockA.language ?? null) === (blockB.language ?? null) && blockA.language !== null
      // Same-language pairs win (any overlap — a fully rewritten block in
      // the same language is still the changed twin); cross-language pairs
      // only pair when both are unlabeled (the host never labeled them).
      if (!sameLang) continue
      const score = codeSimilarity(blockA, blockB)
      if (score > bestScore) {
        bestScore = score
        bestB = bi
      }
    }
    if (bestB !== null) {
      usedB.add(bestB)
      const rows = diffLines(blockA.code, b[bestB]!.code)
      const { added, removed } = countChanges(rows)
      pairs.push({ aIndex: ai, bIndex: bestB, language: blockA.language, rows, added, removed })
    } else {
      const rows = diffLines(blockA.code, '')
      const { added, removed } = countChanges(rows)
      pairs.push({ aIndex: ai, bIndex: null, language: blockA.language, rows, added, removed })
    }
  }
  for (let bi = 0; bi < b.length; bi++) {
    if (usedB.has(bi)) continue
    const rows = diffLines('', b[bi]!.code)
    const { added, removed } = countChanges(rows)
    pairs.push({ aIndex: null, bIndex: bi, language: b[bi]!.language, rows, added, removed })
  }
  return pairs.sort(
    (x, y) => (x.aIndex ?? 0) + (x.bIndex ?? 0) - ((y.aIndex ?? 0) + (y.bIndex ?? 0))
  )
}

// ---------------------------------------------------------------------------
// The paragraph alignment ("Pick two turns/threads; semantic paragraph
// alignment.")
// ---------------------------------------------------------------------------

/** Token-set Dice overlap — the pairing metric for reworded paragraphs. */
function paragraphSimilarity(a: string, b: string): number {
  const tokenize = (text: string): Set<string> =>
    new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token !== '')
    )
  const ta = tokenize(a)
  const tb = tokenize(b)
  if (ta.size === 0 && tb.size === 0) return 1
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const token of ta) if (tb.has(token)) hits++
  return (2 * hits) / (ta.size + tb.size)
}

/** Reworded paragraphs pair as `changed` past this overlap. */
const PAIR_THRESHOLD = 0.5

/**
 * The semantic alignment: anchors = the LCS over NORMALIZED-equal
 * paragraphs; between anchors, the remaining paragraphs pair up
 * order-preserving by token similarity (reworded paragraphs become
 * `changed` rows) — a plain zip would lose the insertions and an
 * exact-only match would never pair a rewording.
 */
function alignParagraphs(a: readonly string[], b: readonly string[]): readonly ParagraphAlign[] {
  const na = a.map(normalizeParagraph)
  const nb = b.map(normalizeParagraph)
  const n = na.length
  const m = nb.length
  const widths = m + 1
  const table = new Int32Array((n + 1) * widths)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * widths + j] =
        na[i] === nb[j]
          ? table[(i + 1) * widths + (j + 1)]! + 1
          : Math.max(table[(i + 1) * widths + j]!, table[i * widths + (j + 1)]!)
    }
  }
  // The anchor pairs (normalized-equal) in order.
  const anchors: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (na[i] === nb[j]) {
      anchors.push([i, j])
      i++
      j++
    } else if (table[(i + 1) * widths + j]! >= table[i * widths + (j + 1)]!) {
      i++
    } else {
      j++
    }
  }
  const rows: ParagraphAlign[] = []
  let prevA = 0
  let prevB = 0
  const pairGap = (endA: number, endB: number): void => {
    const usedB = new Set<number>()
    for (let ai = prevA; ai < endA; ai++) {
      let bestB: number | null = null
      let bestScore = PAIR_THRESHOLD
      for (let bi = prevB; bi < endB; bi++) {
        if (usedB.has(bi)) continue
        const score = paragraphSimilarity(a[ai]!, b[bi]!)
        if (score >= bestScore) {
          bestScore = score
          bestB = bi
        }
      }
      if (bestB !== null) {
        usedB.add(bestB)
        rows.push({
          kind: 'changed',
          aIndex: ai,
          bIndex: bestB,
          aText: a[ai]!,
          bText: b[bestB]!,
        })
      } else {
        rows.push({ kind: 'only-a', aIndex: ai, bIndex: null, aText: a[ai]!, bText: null })
      }
    }
    for (let bi = prevB; bi < endB; bi++) {
      if (usedB.has(bi)) continue
      rows.push({ kind: 'only-b', aIndex: null, bIndex: bi, aText: null, bText: b[bi]! })
    }
  }
  for (const [anchorA, anchorB] of anchors) {
    pairGap(anchorA, anchorB)
    rows.push({
      kind: 'same',
      aIndex: anchorA,
      bIndex: anchorB,
      aText: a[anchorA]!,
      bText: b[anchorB]!,
    })
    prevA = anchorA + 1
    prevB = anchorB + 1
  }
  pairGap(n, m)
  return rows
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/**
 * Build the whole report: paragraph alignment, unique points, code diffs
 * and the similarity/counts summary. Deterministic — the same two sides
 * always produce the same rows (the export's stability).
 */
export function buildCompareReport(a: CompareSide, b: CompareSide): CompareReport {
  const rows = alignParagraphs(a.paragraphs, b.paragraphs)
  let sameCount = 0
  let changedCount = 0
  let onlyACount = 0
  let onlyBCount = 0
  const uniqueA: UniquePoint[] = []
  const uniqueB: UniquePoint[] = []
  for (const row of rows) {
    if (row.kind === 'same') {
      sameCount++
      continue
    }
    if (row.kind === 'changed') {
      changedCount++
      // A changed paragraph's text exists on one side only — a unique point.
      if (row.aIndex !== null && row.aText !== null) {
        uniqueA.push({ side: 'a', paragraphIndex: row.aIndex, text: row.aText })
      }
      if (row.bIndex !== null && row.bText !== null) {
        uniqueB.push({ side: 'b', paragraphIndex: row.bIndex, text: row.bText })
      }
      continue
    }
    if (row.kind === 'only-a') {
      onlyACount++
      if (row.aIndex !== null && row.aText !== null) {
        uniqueA.push({ side: 'a', paragraphIndex: row.aIndex, text: row.aText })
      }
      continue
    }
    onlyBCount++
    if (row.bIndex !== null && row.bText !== null) {
      uniqueB.push({ side: 'b', paragraphIndex: row.bIndex, text: row.bText })
    }
  }
  const codeDiffs = pairCodeBlocks(a.codeBlocks, b.codeBlocks)
  const longest = Math.max(a.paragraphs.length, b.paragraphs.length)
  return {
    a: { id: a.id, label: a.label },
    b: { id: b.id, label: b.label },
    rows,
    codeDiffs,
    uniqueA,
    uniqueB,
    similarity: longest === 0 ? 1 : sameCount / longest,
    sameCount,
    changedCount,
    onlyACount,
    onlyBCount,
  }
}

/** The per-side unique paragraphs ("Highlight unique points per side."). */
export function uniquePoints(report: CompareReport): {
  a: readonly UniquePoint[]
  b: readonly UniquePoint[]
} {
  return { a: report.uniqueA, b: report.uniqueB }
}

// ---------------------------------------------------------------------------
// Export comparison ("Export comparison.")
// ---------------------------------------------------------------------------

const MARK: Record<AlignKind, string> = { same: '=', changed: '~', 'only-a': '<', 'only-b': '>' }

/**
 * The Markdown export: heading, summary line, marked paragraph rows
 * (= same, ~ changed with both sides indented, < / > side-only) and the
 * fenced code diffs with -/+ lines. Empty on two empty sides.
 */
export function exportCompareMarkdown(report: CompareReport): string {
  const hasContent = report.rows.length > 0 || report.codeDiffs.length > 0
  if (!hasContent) return ''
  const lines: string[] = []
  lines.push('## Comparison: ' + report.a.label + ' vs ' + report.b.label)
  lines.push('')
  const pct = Math.round(report.similarity * 100)
  lines.push(
    '- ' +
      String(report.sameCount) +
      ' same · ' +
      String(report.changedCount) +
      ' changed · ' +
      String(report.onlyACount) +
      ' only in ' +
      report.a.label +
      ' · ' +
      String(report.onlyBCount) +
      ' only in ' +
      report.b.label +
      ' (' +
      String(pct) +
      '% identical)'
  )
  if (report.rows.length > 0) {
    lines.push('')
    lines.push('### Paragraphs')
    let n = 0
    for (const row of report.rows) {
      n++
      if (row.kind === 'changed') {
        lines.push(String(n) + '. ~ changed')
        lines.push('   - A: ' + row.aText)
        lines.push('   - B: ' + row.bText)
        continue
      }
      if (row.kind === 'same') {
        lines.push(String(n) + '. = ' + (row.aText ?? ''))
        continue
      }
      lines.push(String(n) + '. ' + MARK[row.kind] + ' only on one side')
      if (row.aText !== null) lines.push('   - A: ' + row.aText)
      if (row.bText !== null) lines.push('   - B: ' + row.bText)
    }
  }
  if (report.codeDiffs.length > 0) {
    lines.push('')
    lines.push('### Code diffs')
    for (const pair of report.codeDiffs) {
      const lang = pair.language ?? ''
      lines.push('')
      lines.push('```' + lang)
      for (const row of pair.rows) {
        if (row.kind === 'same') lines.push(' ' + row.text)
        else if (row.kind === 'del') lines.push('- ' + row.text)
        else lines.push('+ ' + row.text)
      }
      lines.push('```')
    }
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Keyboard navigation ("Keyboard navigation.")
// ---------------------------------------------------------------------------

function rowMatches(command: CompareNavCommand, kind: AlignKind): boolean {
  if (command === 'next-diff' || command === 'prev-diff') return kind === 'changed'
  return true
}

/**
 * The navigation decision table (the M60 resolveRailNavigation contract):
 * null at the boundary / on an empty report, unknown ids re-resolve from
 * the start, `next-diff`/`prev-diff` step between CHANGED rows and
 * `next-code`/`prev-code` between the code diffs.
 */
export function planCompareNavigation(
  report: Pick<CompareReport, 'rows' | 'codeDiffs'>,
  current: CompareNavTarget | null,
  command: CompareNavCommand
): CompareNavTarget | null {
  const codeMode = command === 'next-code' || command === 'prev-code'
  const list = codeMode ? report.codeDiffs : report.rows
  if (list.length === 0) return null
  // A null current starts the walk (the M60 contract: before the start);
  // a kind mismatch (row vs code) starts from the entry the command
  // approaches: the beginning when walking forward, the end when walking
  // back (a code target's "prev" re-enters the rows at their end).
  const expectedKind = codeMode ? 'code' : 'row'
  const step = command.startsWith('next') ? 1 : -1
  let index = -1
  if (current !== null && current.kind === expectedKind) {
    if (current.index < list.length) index = current.index
  } else if (current !== null && step === -1) {
    index = list.length
  }
  for (let at = index + step; at >= 0 && at < list.length; at += step) {
    if (codeMode) return { kind: 'code', index: at }
    const row = report.rows[at]!
    if (rowMatches(command, row.kind)) return { kind: 'row', index: at }
  }
  return null
}
