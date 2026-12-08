/**
 * core/apply-plan — the pure half of M54 "Save and Apply v2"
 * (milestones/M54.md): "Turn Save into Apply: robust target-path inference,
 * comparison with the on-disk file, three-way merge when the file changed,
 * and multi-block application with preview."
 *
 * Every decision this module makes lands in a {@link WritePlan} and runs
 * through the M17 verdict engine (`validateWritePlan`), so the bridge
 * pipeline, the FS-Access host and any future companion share one policy
 * gate (SEC-11). Pure logic only: no `node:` imports, no DOM.
 *
 * Ranked inference (quoted scope): "Path inference ranking: explicit
 * header, filename in nearby text, language default, workspace match by
 * symbol/content similarity." Disk comparison (quoted): "new, identical,
 * modified". Merge base (quoted): "base = last Vexel-written version" —
 * the caller tracks what Vexel itself last wrote for a path; the engine
 * never guesses one.
 */

import { RegexOutlineExtractor } from './repo-map.ts'
import {
  makeWritePlan,
  validateWritePlan,
  type WritePlan,
  type WritePlanPolicy,
  type WritePlanResult,
} from './write-plan.ts'

// ---------------------------------------------------------------------------
// Path inference — the ranked candidate list the save drawer offers.
// ---------------------------------------------------------------------------

export type ApplyPathSource =
  | 'explicit-header'
  | 'nearby-text'
  | 'workspace-symbol'
  | 'language-default'

/** One ranked target-path candidate with its provenance. */
export interface ApplyPathCandidate {
  relPath: string
  source: ApplyPathSource
  /** Higher ranks first; provenance breaks ties (see {@link SOURCE_PRIORITY}). */
  score: number
}

/** A workspace file the caller already knows about (recents, outlines, packs). */
export interface WorkspaceFileHint {
  relPath: string
  /** Declared symbols (e.g. from an M44 outline). */
  symbols?: readonly string[]
  /** Content excerpt the engine may scan for symbol mentions. */
  content?: string
}

export interface InferPathsContext {
  /** Language id or alias of the block (`typescript`, `py`, …). */
  lang?: string
  /** Prose around the block (previous siblings, headings, doc text). */
  nearbyText?: string
  /** Most-recent-first folders (PRIV-02 recents; never persisted here). */
  recentFolders?: readonly string[]
  /** Workspace hints for the symbol/content similarity ranker. */
  workspaceFiles?: readonly WorkspaceFileHint[]
}

/** File extension per language id/alias (single source for every surface). */
const EXT_BY_LANG: Record<string, string> = {
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  json: 'json',
  html: 'html',
  css: 'css',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  yaml: 'yml',
  yml: 'yml',
  markdown: 'md',
  md: 'md',
  sql: 'sql',
  java: 'java',
  kotlin: 'kt',
  swift: 'swift',
  c: 'c',
  cpp: 'cpp',
}

/** Default file name per extension (the M0-era save drawer defaults). */
const DEFAULT_NAME_BY_EXT: Record<string, string> = {
  py: 'script.py',
  ts: 'index.ts',
  tsx: 'Component.tsx',
  js: 'index.js',
  jsx: 'Component.jsx',
  rs: 'main.rs',
  go: 'main.go',
  sh: 'run.sh',
  json: 'config.json',
  md: 'README.md',
  html: 'index.html',
  css: 'styles.css',
  sql: 'query.sql',
}

const SCORE_HEADER = 1
const SCORE_NEARBY = 0.8
const SCORE_WS_SYMBOL = 0.75
const SCORE_WS_NAME = 0.7
const SCORE_WS_CONTENT = 0.7
const SCORE_DEFAULT = 0.3

/** Tie-break among equal scores: stronger provenance first. */
const SOURCE_PRIORITY: Record<ApplyPathSource, number> = {
  'explicit-header': 0,
  'nearby-text': 1,
  'workspace-symbol': 2,
  'language-default': 3,
}

const extractor = new RegexOutlineExtractor()

/** Map a language id/alias to its file extension (`undefined` if unknown). */
export function extForLanguage(lang: string): string | undefined {
  return EXT_BY_LANG[lang]
}

/** Default file name for a language (`snippet.txt` as the last resort). */
export function languageDefaultName(lang: string): string {
  const ext = EXT_BY_LANG[lang]
  if (!ext) return 'snippet.txt'
  return DEFAULT_NAME_BY_EXT[ext] ?? 'snippet.' + ext
}

/**
 * Reject paths a save drawer must never suggest: absolute paths,
 * traversal segments and backslashes (the M0 deny matrix backs the real
 * write either way — this keeps hostile text out of the ranking).
 */
function isSafeSuggestion(path: string): boolean {
  if (path.length === 0 || path.length > 200) return false
  if (path.startsWith('/') || path.includes('\\')) return false
  const segments = path.split('/')
  return segments.every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/** Prefix the most recent folder onto a bare filename (the M0-era UX). */
function withRecentFolder(relPath: string, recentFolders?: readonly string[]): string {
  const first = recentFolders?.find(Boolean)
  if (!first || relPath.includes('/')) return relPath
  return first + '/' + relPath
}

/** First-line header comment: `// file: x`, `# path: x`, bare `// x.ext`. */
function headerPath(code: string): string | null {
  const firstLine = (code.split('\n').find(() => true) || '').trim()
  if (!firstLine) return null
  const labeled = firstLine.match(
    /^(?:\/\/+|#|\/\*+|<!--|--|;+)\s*(?:file|path|filename|filepath)\s*[:=]\s*([^\s*<>][^\s*<>]*?)\s*(?:\*\/|-->)?$/i
  )
  const cm = labeled ? labeled.slice(1, 2).find(Boolean) : undefined
  if (cm && isSafeSuggestion(cm)) return cm
  const bare = firstLine.match(
    /^(?:\/\/+|#|\/\*+|<!--|--|;+)\s*([a-zA-Z0-9_][a-zA-Z0-9_./-]*\.[a-zA-Z0-9]{1,8})\s*(?:\*\/|-->)?$/
  )
  const bm = bare ? bare.slice(1, 2).find(Boolean) : undefined
  if (bm && isSafeSuggestion(bm)) return bm
  return null
}

/** Filenames the surrounding prose names (labels, slash paths, backticks). */
function nearbyPaths(nearbyText: string): string[] {
  const found: string[] = []
  const push = (p: string | undefined): void => {
    if (p && isSafeSuggestion(p) && !found.includes(p)) found.push(p)
  }
  const labelRe = /\b(?:file|path|filename)\s*[:=]\s*([a-zA-Z0-9_.\-/]+\.[a-zA-Z0-9]{1,8})/gi
  for (const m of nearbyText.matchAll(labelRe)) push(m[1])
  const slashRe = /([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.[a-zA-Z0-9]{1,8})/g
  for (const m of nearbyText.matchAll(slashRe)) push(m[1])
  const backtickRe = /`([a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8})`/g
  for (const m of nearbyText.matchAll(backtickRe)) push(m[1])
  return found.slice(0, 6)
}

/** Top-level symbol names of a code block (column-0 declarations). */
function blockSymbolNames(code: string, lang?: string): string[] {
  const ext = (lang ? extForLanguage(lang) : undefined) ?? 'txt'
  const outline = extractor.extract('inline.' + ext, code)
  const lines = code.split('\n')
  return outline.symbols
    .filter((sym) => {
      const line = lines[sym.line - 1]
      return typeof line === 'string' ? /^\S/.test(line) : false
    })
    .map((sym) => sym.name)
}

function normalizeStem(name: string): string {
  return name.toLowerCase().replace(/[-_]/g, '')
}

/** Workspace similarity: declared symbols, basename stems, content mentions. */
function workspaceCandidates(
  blockSymbols: readonly string[],
  workspaceFiles?: readonly WorkspaceFileHint[]
): ApplyPathCandidate[] {
  if (!workspaceFiles || blockSymbols.length === 0) return []
  const out: ApplyPathCandidate[] = []
  const normalized = blockSymbols.map(normalizeStem)
  for (const hint of workspaceFiles.slice(0, 64)) {
    if (!isSafeSuggestion(hint.relPath)) continue
    const declares = hint.symbols?.some((s) => blockSymbols.includes(s)) ?? false
    if (declares) {
      out.push({ relPath: hint.relPath, source: 'workspace-symbol', score: SCORE_WS_SYMBOL })
      continue
    }
    const base = hint.relPath.slice(hint.relPath.lastIndexOf('/') + 1)
    const stem = base.slice(0, base.lastIndexOf('.') > 0 ? base.lastIndexOf('.') : base.length)
    if (normalized.includes(normalizeStem(stem))) {
      out.push({ relPath: hint.relPath, source: 'workspace-symbol', score: SCORE_WS_NAME })
      continue
    }
    if (hint.content) {
      const mentions = blockSymbols.some((sym) =>
        new RegExp('\\b' + sym + '\\b').test(hint.content ?? '')
      )
      if (mentions)
        out.push({ relPath: hint.relPath, source: 'workspace-symbol', score: SCORE_WS_CONTENT })
    }
  }
  return out
}

/**
 * Ranked target paths for one code block (quoted scope: "explicit header,
 * filename in nearby text, language default, workspace match by
 * symbol/content similarity"). Pure: never reads disk, never mutates its
 * inputs, always returns at least the language-default candidate.
 */
export function inferApplyPaths(code: string, ctx: InferPathsContext): ApplyPathCandidate[] {
  const out: ApplyPathCandidate[] = []
  const push = (relPath: string, source: ApplyPathSource, score: number): void => {
    if (out.some((c) => c.relPath === relPath)) return
    out.push({ relPath, source, score })
  }
  const header = headerPath(code)
  if (header) push(withRecentFolder(header, ctx.recentFolders), 'explicit-header', SCORE_HEADER)
  for (const p of nearbyPaths(ctx.nearbyText ?? '')) {
    push(withRecentFolder(p, ctx.recentFolders), 'nearby-text', SCORE_NEARBY)
  }
  const blockSymbols = blockSymbolNames(code, ctx.lang)
  for (const c of workspaceCandidates(blockSymbols, ctx.workspaceFiles))
    push(c.relPath, c.source, c.score)
  push(
    withRecentFolder(languageDefaultName(ctx.lang ?? ''), ctx.recentFolders),
    'language-default',
    SCORE_DEFAULT
  )
  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const pa = SOURCE_PRIORITY[a.source]
    const pb = SOURCE_PRIORITY[b.source]
    if (pa !== pb) return pa - pb
    return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
  })
  return out
}

// ---------------------------------------------------------------------------
// Disk comparison + three-way merge.
// ---------------------------------------------------------------------------

export type DiskState = 'new' | 'identical' | 'modified'

/** Quoted scope: "Disk comparison: new, identical, modified". */
export function classifyDiskState(before: string | null, after: string): DiskState {
  if (before === null || before === '') return 'new'
  return before === after ? 'identical' : 'modified'
}

export interface MergeConflict {
  /** 1-based line of the `<<<<<<< ours` marker inside the merged output. */
  mergedStart: number
  /** Our side (the incoming block), verbatim. */
  ours: string[]
  /** Their side (the on-disk file), verbatim. */
  theirs: string[]
}

export interface MergeResult {
  merged: string
  conflicts: MergeConflict[]
  clean: boolean
}

interface DiffSegment {
  baseStart: number
  baseEnd: number
  /** Replacement lines (`changed`) or the equal base lines. */
  lines: string[]
  changed: boolean
}

const MERGE_BIG = 4000

interface DiffOp {
  type: 'equal' | 'delete' | 'insert'
  line: string
}

/**
 * LCS backtrack over two small ranges (used between patience anchors and
 * as the fallback when no unique lines exist to anchor on).
 */
function lcsOps(a: readonly string[], b: readonly string[]): DiffOp[] {
  if (a.length === 0) return b.map((line) => ({ type: 'insert' as const, line }))
  if (b.length === 0) return a.map((line) => ({ type: 'delete' as const, line }))
  const rows = a.length
  const cols = b.length
  const table = new Uint32Array((rows + 1) * (cols + 1))
  const at = (r: number, c: number): number => r * (cols + 1) + c
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = cols - 1; c >= 0; c--) {
      table[at(r, c)] =
        a[r] === b[c]
          ? table[at(r + 1, c + 1)] + 1
          : Math.max(table[at(r + 1, c)], table[at(r, c + 1)])
    }
  }
  const ops: DiffOp[] = []
  let r = 0
  let c = 0
  while (r < rows && c < cols) {
    if (a[r] === b[c]) {
      ops.push({ type: 'equal', line: a[r] })
      r += 1
      c += 1
    } else if (table[at(r + 1, c)] >= table[at(r, c + 1)]) {
      ops.push({ type: 'delete', line: a[r] })
      r += 1
    } else {
      ops.push({ type: 'insert', line: b[c] })
      c += 1
    }
  }
  while (r < rows) {
    ops.push({ type: 'delete', line: a[r] })
    r += 1
  }
  while (c < cols) {
    ops.push({ type: 'insert', line: b[c] })
    c += 1
  }
  return ops
}

/**
 * Patience-diff anchors: lines that are unique in BOTH files, restricted
 * to the longest increasing subsequence of their base positions. These
 * pairs are guaranteed-equal alignment points, so the LCS only runs over
 * the small gaps between them — sparse edits (the normal AI-block vs
 * user-edit case) never build an n×n table (the 55 ms → sub-ms gap the
 * bench guards).
 */
function patienceAnchors(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  const countA = new Map<string, number>()
  for (const line of a) countA.set(line, (countA.get(line) ?? 0) + 1)
  const countB = new Map<string, number>()
  for (const line of b) countB.set(line, (countB.get(line) ?? 0) + 1)
  const posA = new Map<string, number>()
  for (let i = 0; i < a.length; i++) {
    if ((countA.get(a[i]) ?? 0) === 1) posA.set(a[i], i)
  }
  const pairs: Array<[number, number]> = []
  for (let j = 0; j < b.length; j++) {
    const line = b[j]
    if ((countB.get(line) ?? 0) !== 1) continue
    const pi = posA.get(line)
    if (pi === undefined) continue
    pairs.push([pi, j])
  }
  // Patience LIS over the base positions (values are distinct: one base
  // position per unique line).
  const tailsVal: number[] = []
  const tailsIdx: number[] = []
  const prev: number[] = Array.from({ length: pairs.length }, () => -1)
  for (let k = 0; k < pairs.length; k++) {
    const v = pairs[k][0]
    let lo = 0
    let hi = tailsVal.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (tailsVal[mid] < v) lo = mid + 1
      else hi = mid
    }
    if (lo === tailsVal.length) {
      tailsVal.push(v)
      tailsIdx.push(k)
    } else {
      tailsVal[lo] = v
      tailsIdx[lo] = k
    }
    prev[k] = lo > 0 ? tailsIdx[lo - 1] : -1
  }
  const out: Array<[number, number]> = []
  let k = tailsIdx.length > 0 ? tailsIdx[tailsIdx.length - 1] : -1
  while (k !== -1) {
    out.push(pairs[k])
    k = prev[k]
  }
  out.reverse()
  return out
}

/** LCS line diff as ordered segments over the base (module-local to merge3). */
function diffSegments(base: readonly string[], other: readonly string[]): DiffSegment[] {
  // Trim common prefix/suffix so the DP tables stay small on big files.
  let start = 0
  while (start < base.length && start < other.length && base[start] === other[start]) start += 1
  let endB = base.length
  let endO = other.length
  while (endB > start && endO > start && base[endB - 1] === other[endO - 1]) {
    endB -= 1
    endO -= 1
  }
  const midB = base.slice(start, endB)
  const midO = other.slice(start, endO)
  const segments: DiffSegment[] = []
  if (start > 0) {
    segments.push({ baseStart: 0, baseEnd: start, lines: base.slice(0, start), changed: false })
  }
  // Append one diff op to the segment list, tracking the base cursor.
  let idx = start
  const pushOps = (ops: readonly DiffOp[]): void => {
    let i = 0
    while (i < ops.length) {
      if (ops[i].type === 'equal') {
        let runEnd = i
        while (runEnd < ops.length && ops[runEnd].type === 'equal') runEnd += 1
        const count = runEnd - i
        segments.push({
          baseStart: idx,
          baseEnd: idx + count,
          lines: base.slice(idx, idx + count),
          changed: false,
        })
        idx += count
        i = runEnd
      } else {
        const segStart = idx
        const lines: string[] = []
        while (i < ops.length && ops[i].type !== 'equal') {
          if (ops[i].type === 'delete') idx += 1
          else lines.push(ops[i].line)
          i += 1
        }
        segments.push({ baseStart: segStart, baseEnd: idx, lines, changed: true })
      }
    }
  }
  const anchors = midB.length > 0 && midO.length > 0 ? patienceAnchors(midB, midO) : []
  if (anchors.length === 0 && (midB.length > MERGE_BIG || midO.length > MERGE_BIG)) {
    // No anchors and a huge middle: whole-region replace (safe fallback).
    pushOps([
      ...midB.map((line) => ({ type: 'delete' as const, line })),
      ...midO.map((line) => ({ type: 'insert' as const, line })),
    ])
  } else if (anchors.length === 0) {
    pushOps(lcsOps(midB, midO))
  } else {
    let bi = 0
    let oi = 0
    for (const [ab, ao] of anchors) {
      // Either side may have a one-sided gap before the anchor (e.g. a
      // pure insertion on `other` while the base range is empty).
      if (ab > bi || ao > oi) pushOps(lcsOps(midB.slice(bi, ab), midO.slice(oi, ao)))
      segments.push({
        baseStart: start + ab,
        baseEnd: start + ab + 1,
        lines: [midB[ab]],
        changed: false,
      })
      idx = start + ab + 1
      bi = ab + 1
      oi = ao + 1
    }
    if (bi < midB.length || oi < midO.length) {
      pushOps(lcsOps(midB.slice(bi), midO.slice(oi)))
    }
  }
  if (idx < base.length) {
    segments.push({ baseStart: idx, baseEnd: base.length, lines: base.slice(idx), changed: false })
  }
  return segments
}

/** Render one side's version of the base range [s, e) from its segments. */
function renderOver(
  segments: readonly DiffSegment[],
  base: readonly string[],
  s: number,
  e: number
): string[] {
  const out: string[] = []
  for (const seg of segments) {
    if (seg.baseEnd <= s || seg.baseStart >= e) continue
    if (seg.changed) out.push(...seg.lines)
    else out.push(...base.slice(Math.max(s, seg.baseStart), Math.min(e, seg.baseEnd)))
  }
  return out
}

/**
 * Three-way merge with the quoted base rule: "base = last Vexel-written
 * version" (the caller tracks what Vexel last wrote; `base` may be null).
 * Conflict blocks carry BOTH sides verbatim between `<<<<<<< ours
 * (incoming)` / `=======` / `>>>>>>> theirs (on disk)` markers — shared
 * prefix/suffix lines around the disagreement stay out of the block.
 */
export function merge3(base: string, ours: string, theirs: string): MergeResult {
  const baseL = base.split('\n')
  const oursL = ours.split('\n')
  const theirsL = theirs.split('\n')
  if (oursL.join('\n') === theirsL.join('\n')) {
    return { merged: ours, conflicts: [], clean: true }
  }
  const segsA = diffSegments(baseL, oursL)
  const segsB = diffSegments(baseL, theirsL)
  const out: string[] = []
  const conflicts: MergeConflict[] = []
  let i = 0
  let j = 0
  let idx = 0
  const n = baseL.length
  // Range segments are done once idx reaches their end; pure insertions
  // (empty base range) stay queued at their position until handled.
  const advance = (segs: readonly DiffSegment[], cur: number): number => {
    let k = cur
    while (k < segs.length) {
      const s = segs[k]
      const done = s.baseStart === s.baseEnd ? s.baseEnd < idx : s.baseEnd <= idx
      if (!done) break
      k += 1
    }
    return k
  }
  while (true) {
    i = advance(segsA, i)
    j = advance(segsB, j)
    // Pure insertions at the current position (a side added lines between
    // unchanged base lines) must be emitted before the base line itself.
    const aIns =
      i < segsA.length && segsA[i].baseStart === idx && segsA[i].baseEnd === idx
        ? segsA[i]
        : undefined
    const bIns =
      j < segsB.length && segsB[j].baseStart === idx && segsB[j].baseEnd === idx
        ? segsB[j]
        : undefined
    if (aIns || bIns) {
      const aLines = aIns ? aIns.lines : []
      const bLines = bIns ? bIns.lines : []
      if (aIns && bIns && aLines.join('\n') !== bLines.join('\n')) {
        conflicts.push({ mergedStart: out.length + 1, ours: aLines, theirs: bLines })
        out.push(
          '<<<<<<< ours (incoming)',
          ...aLines,
          '=======',
          ...bLines,
          '>>>>>>> theirs (on disk)'
        )
      } else {
        out.push(...(aLines.length > 0 ? aLines : bLines))
      }
      if (aIns) i += 1
      if (bIns) j += 1
      continue
    }
    if (idx >= n) break
    const a = segsA[i]
    const b = segsB[j]
    if (!a || !b) break
    if (!a.changed && !b.changed) {
      out.push(baseL[idx])
      idx += 1
      continue
    }
    const bChangesOverA = segsB.some(
      (s) => s.changed && s.baseStart < a.baseEnd && a.baseStart < s.baseEnd
    )
    const aChangesOverB = segsA.some(
      (s) => s.changed && s.baseStart < b.baseEnd && b.baseStart < s.baseEnd
    )
    if (a.changed && !b.changed && !bChangesOverA) {
      out.push(...a.lines)
      idx = a.baseEnd
      continue
    }
    if (b.changed && !a.changed && !aChangesOverB) {
      out.push(...b.lines)
      idx = b.baseEnd
      continue
    }
    // Conflicting region: the union of both sides' changed ranges.
    const s = Math.min(a.baseStart, b.baseStart)
    const e = Math.max(a.baseEnd, b.baseEnd)
    const oursRange = renderOver(segsA, baseL, s, e)
    const theirsRange = renderOver(segsB, baseL, s, e)
    let startSkip = 0
    while (
      startSkip < oursRange.length &&
      startSkip < theirsRange.length &&
      oursRange[startSkip] === theirsRange[startSkip]
    ) {
      startSkip += 1
    }
    let endSkip = 0
    while (
      endSkip < oursRange.length - startSkip &&
      endSkip < theirsRange.length - startSkip &&
      oursRange[oursRange.length - 1 - endSkip] === theirsRange[theirsRange.length - 1 - endSkip]
    ) {
      endSkip += 1
    }
    for (let k = 0; k < startSkip; k++) out.push(oursRange[k])
    if (
      endSkip < oursRange.length - startSkip ||
      endSkip < theirsRange.length - startSkip ||
      oursRange.length !== theirsRange.length
    ) {
      const oursBody = oursRange.slice(startSkip, oursRange.length - endSkip)
      const theirsBody = theirsRange.slice(startSkip, theirsRange.length - endSkip)
      if (oursBody.join('\n') === theirsBody.join('\n')) {
        out.push(...oursBody)
      } else {
        conflicts.push({ mergedStart: out.length + 1, ours: oursBody, theirs: theirsBody })
        out.push(
          '<<<<<<< ours (incoming)',
          ...oursBody,
          '=======',
          ...theirsBody,
          '>>>>>>> theirs (on disk)'
        )
      }
    }
    for (let k = 0; k < endSkip; k++) {
      out.push(oursRange[oursRange.length - endSkip + k])
    }
    idx = e
  }
  if (idx < n) {
    // Trailing base tail (identical on both sides by construction).
    out.push(...baseL.slice(idx))
  }
  return { merged: out.join('\n'), conflicts, clean: conflicts.length === 0 }
}

// ---------------------------------------------------------------------------
// Symbol patch-in-place (M44 outlines: "function replace by symbol").
// ---------------------------------------------------------------------------

/** Indent-scoped languages use dedent boundaries instead of brace depth. */
const INDENT_LANGS = new Set(['python', 'py'])

function indentOf(line: string): number {
  const m = line.match(/^ */)
  return m ? m[0].length : 0
}

/**
 * 1-based inclusive end line of the symbol declared on `declLine`:
 * brace depth for braced languages (string/comment aware), dedent
 * boundary for Python-style languages. Clamps to the last line.
 */
export function symbolExtent(code: string, declLine: number, lang: string): number {
  const lines = code.split('\n')
  if (INDENT_LANGS.has(lang)) {
    const baseIndent = indentOf(lines[declLine - 1] ?? '')
    let last = Math.min(declLine, lines.length)
    for (let i = declLine; i < lines.length; i++) {
      const line = lines[i]
      if (line.trim() === '') continue
      if (indentOf(line) > baseIndent) last = i + 1
      else break
    }
    return last
  }
  let depth = 0
  let seenOpen = false
  let inString: string | null = null
  let inLineComment = false
  let inBlockComment = false
  for (let i = declLine - 1; i < lines.length; i++) {
    const line = lines[i]
    inLineComment = false
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]
      const next = line[c + 1]
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false
          c += 1
        }
        continue
      }
      if (inLineComment) break
      if (inString) {
        if (ch === '\\') {
          c += 1
          continue
        }
        if (ch === inString) inString = null
        continue
      }
      if (ch === '/' && next === '/') {
        inLineComment = true
        continue
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true
        c += 1
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch
        continue
      }
      if (ch === '{') {
        depth += 1
        seenOpen = true
      } else if (ch === '}') {
        depth -= 1
        if (depth <= 0 && seenOpen) return i + 1
      }
    }
  }
  return lines.length
}

export interface SymbolReplacePlan {
  symbol: string
  kind: string
  /** 1-based declaration line in the on-disk file. */
  declLine: number
  /** 1-based inclusive end line in the on-disk file. */
  endLine: number
}

interface BlockSymbol {
  name: string
  kind: string
  declLine: number
  endLine: number
}

function topLevelSymbols(
  code: string,
  lang: string
): Array<{ name: string; kind: string; line: number }> {
  const ext = extForLanguage(lang)
  const relPath = ext ? 'inline.' + ext : 'inline.txt'
  const outline = extractor.extract(relPath, code)
  const lines = code.split('\n')
  return outline.symbols
    .filter((sym) => {
      const line = lines[sym.line - 1]
      return typeof line === 'string' ? /^\S/.test(line) : false
    })
    .map((sym) => ({ name: sym.name, kind: sym.kind, line: sym.line }))
}

/**
 * The patch-in-place opportunity: the block is a partial snippet defining
 * exactly one top-level symbol that exists on disk in a file with other
 * content. Only then does Apply splice the block body over that symbol
 * (quoted scope: "patch-in-place for partial snippets (function replace by
 * symbol) using M44 outlines").
 */
function blockSymbolPlan(code: string, disk: string, lang: string): BlockSymbol | null {
  const blockTop = topLevelSymbols(code, lang)
  if (blockTop.length !== 1) return null
  const sym = blockTop[0]
  const diskTop = topLevelSymbols(disk, lang)
  const diskSym = diskTop.find((s) => s.name === sym.name)
  if (!diskSym) return null
  const blockLines = code.split('\n').length
  const diskLines = disk.split('\n').length
  if (diskTop.length < 2 && blockLines >= diskLines) return null
  return {
    name: sym.name,
    kind: sym.kind,
    declLine: diskSym.line,
    endLine: symbolExtent(disk, diskSym.line, lang),
  }
}

function spliceSymbol(disk: string, plan: BlockSymbol, code: string, lang: string): string {
  const diskLines = disk.split('\n')
  const blockLines = code.split('\n')
  const blockDecl = topLevelSymbols(code, lang)[0]
  const blockEnd = symbolExtent(code, blockDecl.line, lang)
  const replacement = blockLines.slice(blockDecl.line - 1, blockEnd)
  return [
    ...diskLines.slice(0, plan.declLine - 1),
    ...replacement,
    ...diskLines.slice(plan.endLine),
  ].join('\n')
}

// ---------------------------------------------------------------------------
// The Apply decision (create / overwrite / patch-symbol + M17 verdict).
// ---------------------------------------------------------------------------

export type ApplyMode = 'create' | 'overwrite' | 'patch-symbol'

export interface ApplyDecision {
  relPath: string
  /** The incoming code block, verbatim. */
  code: string
  mode: ApplyMode
  diskState: DiskState
  /** On-disk content (`null` for a create). */
  before: string | null
  /** Full file content to write (disk with the symbol spliced for patches). */
  after: string
  /** `diskState === 'identical'` — nothing to write, preview skips it. */
  noOp: boolean
  /** The M17 verdict over the plan (policy gate shared by every transport). */
  verdict: WritePlanResult
  /** Three-way merge alternative (only when a Vexel-written base diverged). */
  merge?: MergeResult
  /** Present for `patch-symbol` mode. */
  symbol?: SymbolReplacePlan
  /** The M17 plan this decision would write through. */
  plan: WritePlan
}

export interface PlanApplyInput {
  code: string
  relPath: string
  lang?: string
  /** On-disk content, `null` when the file does not exist. */
  disk: string | null
  /** Last Vexel-written version for this path (the merge base), if tracked. */
  base?: string | null
  /** Effective workspace policy (M17). */
  policy?: WritePlanPolicy
}

/**
 * The Apply decision table. Quoted scope: "Apply as create, overwrite,
 * patch-in-place for partial snippets (function replace by symbol) using
 * M44 outlines" and "Policy and undo via M17 pipeline" — every plan this
 * produces is validated by `validateWritePlan`, so an overwrite can never
 * bypass the diff + confirmation step (quoted acceptance: "No overwrite
 * without diff and confirmation").
 */
export function planApply(input: PlanApplyInput): ApplyDecision {
  const { code, relPath, disk, base, policy } = input
  const lang = input.lang ?? ''
  const diskState = classifyDiskState(disk, code)
  let mode: ApplyMode = diskState === 'new' ? 'create' : 'overwrite'
  let after = code
  let symbol: SymbolReplacePlan | undefined
  if (diskState === 'modified') {
    const blockPlan = blockSymbolPlan(code, disk ?? '', lang)
    if (blockPlan) {
      mode = 'patch-symbol'
      symbol = {
        symbol: blockPlan.name,
        kind: blockPlan.kind,
        declLine: blockPlan.declLine,
        endLine: blockPlan.endLine,
      }
      after = spliceSymbol(disk ?? '', blockPlan, code, lang)
    }
  }
  const noOp = diskState === 'identical'
  // A merge alternative only makes sense when a tracked base diverged from
  // the disk file (the user edited after the last Vexel write). Ours is the
  // content Apply would land (`after`), not the raw block — a partial
  // snippet merges as its patched result.
  const merge =
    diskState === 'modified' && typeof base === 'string' && base !== '' && base !== disk
      ? merge3(base, after, disk ?? '')
      : undefined
  const before = disk === '' ? null : disk
  const plan = makeWritePlan(relPath, noOp ? (disk ?? code) : after, before)
  const verdict = validateWritePlan(plan, policy ?? {})
  return {
    relPath,
    code,
    mode,
    diskState,
    before,
    after,
    noOp,
    verdict,
    ...(merge ? { merge } : {}),
    ...(symbol ? { symbol } : {}),
    plan,
  }
}

// ---------------------------------------------------------------------------
// Batch queue (quoted scope: "Batch queue with progress").
// ---------------------------------------------------------------------------

export type BatchStatus = 'pending' | 'done' | 'failed'

export interface BatchEntry {
  id: string
  relPath: string
  mode: ApplyMode
  verdict: string
  status: BatchStatus
}

export interface BatchSkipped {
  relPath: string
  reason: string
}

export interface BatchQueue {
  items: BatchEntry[]
  skipped: BatchSkipped[]
}

/**
 * Order decisions into an immutable apply queue; later decisions for an
 * already-queued path are skipped (one write per path per batch — the
 * caller re-plans instead).
 */
export function planBatch(decisions: readonly ApplyDecision[]): BatchQueue {
  const items: BatchEntry[] = []
  const skipped: BatchSkipped[] = []
  const seen = new Set<string>()
  for (const d of decisions) {
    if (seen.has(d.relPath)) {
      skipped.push({ relPath: d.relPath, reason: 'duplicate target path (already queued)' })
      continue
    }
    seen.add(d.relPath)
    items.push({
      id: 'batch-' + String(items.length + 1),
      relPath: d.relPath,
      mode: d.mode,
      verdict: d.verdict.verdict,
      status: 'pending',
    })
  }
  return { items, skipped }
}

/** Mark one entry `done`/`failed`; returns a NEW queue (input untouched). */
export function advanceBatch(
  queue: BatchQueue,
  id: string,
  outcome: 'done' | 'failed'
): BatchQueue {
  return {
    items: queue.items.map((item) => (item.id === id ? { ...item, status: outcome } : item)),
    skipped: queue.skipped,
  }
}

export interface BatchProgress {
  total: number
  done: number
  failed: number
  pending: number
  /** Percent of finished entries (0 when the queue is empty). */
  pct: number
}

export function batchProgress(queue: BatchQueue): BatchProgress {
  const done = queue.items.filter((i) => i.status === 'done').length
  const failed = queue.items.filter((i) => i.status === 'failed').length
  const total = queue.items.length
  return {
    total,
    done,
    failed,
    pending: total - done - failed,
    pct: total === 0 ? 0 : Math.round(((done + failed) / total) * 100),
  }
}
