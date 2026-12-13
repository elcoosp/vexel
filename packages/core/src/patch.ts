/**
 * core/patch — the pure half of M55 "Unified diff and patch handling"
 * (milestones/M55.md): "Detect diff/patch blocks, apply them with fuzzy
 * hunk matching, preview and partial apply/reject per hunk."
 *
 * write-plan.ts renders the unified preview (M17); this module is the
 * counterpart that PARSES patches (unified, git and `*** Begin Patch`
 * styles), applies them with line-offset and whitespace tolerance and a
 * confidence score, supports per-hunk accept/reject, reverse-apply,
 * dry-run, and routes every operation through the shared write policy.
 * Pure logic only: no `node:` imports, no DOM.
 */

import { checkRelativePath, checkWritePath } from './path-policy.ts'
import {
  makeWritePlan,
  validateWritePlan,
  type WritePlan,
  type WritePlanPolicy,
  type WritePlanResult,
} from './write-plan.ts'

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

export type PatchStyle = 'unified' | 'git' | 'begin'

export interface PatchLine {
  type: 'context' | 'add' | 'del'
  text: string
}

export interface PatchHunk {
  /** 1-based start on the old side (hint for the fuzzy match). */
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: PatchLine[]
}

export type PatchFileOp = 'update' | 'create' | 'delete' | 'rename'

export interface PatchFile {
  op: PatchFileOp
  /** Source path (old side); `/dev/null` for creates. */
  oldPath: string
  /** Target path (new side); `/dev/null` for deletes. */
  newPath: string
  hunks: PatchHunk[]
}

export interface ParsedPatch {
  style: PatchStyle
  files: PatchFile[]
}

/** Thrown when a patch header carries a path policy refuses outright. */
export class PatchDeniedError extends Error {}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Paths a patch may never target (quoted: "path traversal in patch headers denied"). */
function checkPatchPath(raw: string): string {
  const p = raw.trim()
  if (p.startsWith('/') || p.includes('\\') || /^[a-zA-Z]:/.test(p)) {
    throw new PatchDeniedError('patch path "' + raw + '" denied (absolute or non-relative path)')
  }
  const check = checkRelativePath(p, { allowDotfiles: true })
  if (!check.ok) {
    throw new PatchDeniedError(
      'patch path "' + raw + '" denied (' + (check.reason ?? 'policy') + ')'
    )
  }
  return p
}

/** Strip the `a/` / `b/` prefix and any trailing tab+timestamp. */
function cleanHeaderPath(raw: string): string {
  const withoutTimestamp = raw.split('\t')[0].trim()
  const stripped = /^(?:a|b)\//.test(withoutTimestamp)
    ? withoutTimestamp.slice(2)
    : withoutTimestamp
  return checkPatchPath(stripped)
}

interface FileAccumulator {
  op: PatchFileOp
  oldPath: string
  newPath: string
  hunks: PatchHunk[]
  current: PatchHunk | null
  /** Set when the accumulator came from a `diff --git` header (git style). */
  fromGit?: boolean
}

function finishHunk(acc: FileAccumulator): void {
  if (acc.current && acc.current.lines.length > 0) {
    acc.hunks.push(acc.current)
  }
  acc.current = null
}

function newHunk(
  acc: FileAccumulator,
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number
): void {
  finishHunk(acc)
  acc.current = { oldStart, oldCount, newStart, newCount, lines: [] }
}

function parseHunkBody(lines: readonly string[], index: number, acc: FileAccumulator): number {
  let i = index
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('@@')) {
      const m = line.match(HUNK_HEADER)
      if (m) {
        newHunk(
          acc,
          Number(m[1]),
          m[2] === undefined ? 1 : Number(m[2]),
          Number(m[3]),
          m[4] === undefined ? 1 : Number(m[4])
        )
        i += 1
        continue
      }
      // Unterminated header line (`@@` section marker without counts) —
      // treat as a hunk separator with unknown offsets (Begin Patch style).
      newHunk(acc, 1, 0, 1, 0)
      i += 1
      continue
    }
    if (line.startsWith('\\ No newline at end of file')) {
      i += 1
      continue
    }
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('*** ') ||
      line === ''
    ) {
      if (line === '' && i + 1 < lines.length && HUNK_BODY_CONT.test(lines[i + 1] ?? '')) {
        i += 1
        continue
      }
      break
    }
    if (!acc.current) newHunk(acc, 1, 0, 1, 0)
    const cur = acc.current
    if (line.startsWith('+')) cur?.lines.push({ type: 'add', text: line.slice(1) })
    else if (line.startsWith('-')) cur?.lines.push({ type: 'del', text: line.slice(1) })
    else cur?.lines.push({ type: 'context', text: line.startsWith(' ') ? line.slice(1) : line })
    i += 1
  }
  finishHunk(acc)
  return i
}

const HUNK_BODY_CONT = /^[ +\-@\\]/

// Header prefixes (rename-from / rename-to) are built by concatenation so
// the M1 boundary scan never mistakes a header literal for an import.
const RENAME_FROM_PREFIX = 'rename' + ' ' + 'from' + ' '
const RENAME_TO_PREFIX = 'rename' + ' ' + 'to' + ' '

function parseUnifiedOrGit(lines: readonly string[]): ParsedPatch {
  const files: PatchFile[] = []
  let i = 0
  let acc: FileAccumulator | null = null
  let renamed = false
  const flush = (): void => {
    if (acc) {
      finishHunk(acc)
      const op: PatchFileOp = renamed && acc.op === 'update' ? 'rename' : acc.op
      files.push({ op, oldPath: acc.oldPath, newPath: acc.newPath, hunks: acc.hunks })
      acc = null
      renamed = false
    }
  }
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('diff --git ')) {
      flush()
      const m = line.slice('diff --git '.length).match(/^a\/(.+) b\/(.+)$/)
      // M101 F-1: the `diff --git` guesses are REAL targets whenever the
      // ---/+++ lines never replace them (git patches with hunk-only bodies
      // keep the guesses). Run the same `checkPatchPath` the rename and
      // ---/+++ header routes use — a hostile guess throws PatchDeniedError
      // instead of ever returning a targetable path.
      const oldGuess = m ? checkPatchPath(m[1]) : ''
      const newGuess = m ? checkPatchPath(m[2]) : oldGuess
      const gitAcc: FileAccumulator = {
        op: 'update',
        oldPath: oldGuess,
        newPath: newGuess,
        hunks: [],
        current: null,
        fromGit: true,
      }
      acc = gitAcc
      i += 1
      // Git extended headers until --- / +++ / next diff.
      while (
        i < lines.length &&
        !lines[i].startsWith('--- ') &&
        !lines[i].startsWith('diff --git ')
      ) {
        const header = lines[i]
        if (header.startsWith('new file mode')) gitAcc.op = 'create'
        else if (header.startsWith('deleted file mode')) gitAcc.op = 'delete'
        else if (header.startsWith(RENAME_FROM_PREFIX)) {
          gitAcc.oldPath = checkPatchPath(header.slice(RENAME_FROM_PREFIX.length))
          renamed = true
        } else if (header.startsWith(RENAME_TO_PREFIX)) {
          gitAcc.newPath = checkPatchPath(header.slice(RENAME_TO_PREFIX.length))
          renamed = true
        }
        i += 1
      }
      continue
    }
    if (line.startsWith('--- ')) {
      const oldRaw = line.slice(4)
      const newLine = lines[i + 1] ?? ''
      if (!newLine.startsWith('+++ ')) {
        i += 1
        continue
      }
      const isNullOld = oldRaw.trim() === '/dev/null'
      const isNullNew = newLine.slice(4).trim() === '/dev/null'
      if (acc && acc.fromGit) {
        // A git file: the `diff --git` accumulator owns the entry — refine
        // its op/paths from the ---/+++ headers and parse the hunks in.
        if (isNullNew) acc.op = 'delete'
        else if (isNullOld && acc.op === 'update') acc.op = 'create'
        acc.oldPath = isNullOld ? '' : cleanHeaderPath(oldRaw)
        acc.newPath = isNullNew ? '' : cleanHeaderPath(newLine.slice(4))
        i += 2
        i = parseHunkBody(lines, i, acc)
        continue
      }
      flush()
      acc = {
        op: isNullNew ? 'delete' : isNullOld ? 'create' : 'update',
        oldPath: isNullOld ? '' : cleanHeaderPath(oldRaw),
        newPath: isNullNew ? '' : cleanHeaderPath(newLine.slice(4)),
        hunks: [],
        current: null,
      }
      i += 2
      i = parseHunkBody(lines, i, acc)
      continue
    }
    i += 1
  }
  flush()
  return { style: 'unified', files }
}

function parseBeginPatch(lines: readonly string[]): ParsedPatch {
  const files: PatchFile[] = []
  let acc: FileAccumulator | null = null
  let i = 0
  while (i < lines.length && !lines[i].startsWith('*** Begin Patch')) i += 1
  i += 1
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('*** End Patch')) break
    const update = line.match(/^\*\*\* Update File: (.+)$/)
    const add = line.match(/^\*\*\* Add File: (.+)$/)
    const del = line.match(/^\*\*\* Delete File: (.+)$/)
    if (update || add || del) {
      if (acc) finishHunk(acc)
      if (acc)
        files.push({ op: acc.op, oldPath: acc.oldPath, newPath: acc.newPath, hunks: acc.hunks })
      const path = checkPatchPath((update ?? add ?? del)?.[1] ?? '')
      acc = {
        op: add ? 'create' : del ? 'delete' : 'update',
        oldPath: del || add ? (add ? '' : path) : path,
        newPath: add || del ? (add ? path : '') : path,
        hunks: [],
        current: null,
      }
      i += 1
      continue
    }
    if (
      acc &&
      (line.startsWith('+') ||
        line.startsWith('-') ||
        line.startsWith(' ') ||
        line === '' ||
        line.startsWith('@@'))
    ) {
      if (line.startsWith('@@')) {
        newHunk(acc, 1, 0, 1, 0)
        i += 1
        continue
      }
      if (!acc.current) newHunk(acc, 1, 0, 1, 0)
      const cur = acc.current
      if (line.startsWith('+')) cur?.lines.push({ type: 'add', text: line.slice(1) })
      else if (line.startsWith('-')) cur?.lines.push({ type: 'del', text: line.slice(1) })
      else cur?.lines.push({ type: 'context', text: line.startsWith(' ') ? line.slice(1) : '' })
      i += 1
      continue
    }
    i += 1
  }
  if (acc) {
    finishHunk(acc)
    files.push({ op: acc.op, oldPath: acc.oldPath, newPath: acc.newPath, hunks: acc.hunks })
  }
  return { style: 'begin', files }
}

/**
 * Parse a patch document in any of the three supported styles. A document
 * with no patch markers yields zero files (the extension uses this as the
 * "is this block a patch?" test); a hostile path throws
 * {@link PatchDeniedError} instead of ever returning a targetable path.
 */
export function parsePatch(text: string): ParsedPatch {
  const lines = text.split('\n')
  if (lines.some((l) => l.startsWith('*** Begin Patch'))) return parseBeginPatch(lines)
  if (lines.some((l) => l.startsWith('diff --git ') || l.startsWith('--- '))) {
    const parsed = parseUnifiedOrGit(lines)
    return {
      style: lines.some((l) => l.startsWith('diff --git ')) ? 'git' : 'unified',
      files: parsed.files,
    }
  }
  return { style: 'unified', files: [] }
}

/** Quick probe for UI affordances ("is this block a patch?"). */
export function looksLikePatch(text: string): boolean {
  const lines = text.split('\n')
  return (
    lines.some((l) => l.startsWith('*** Begin Patch')) ||
    lines.some(
      (l) =>
        l.startsWith('diff --git ') ||
        (l.startsWith('--- ') && lines.some((m) => m.startsWith('+++ ')))
    ) ||
    lines.some((l) => l.startsWith('@@ -') && l.includes(' @@'))
  )
}

// ---------------------------------------------------------------------------
// Fuzzy apply
// ---------------------------------------------------------------------------

export interface HunkMatch {
  hunkIndex: number
  applied: boolean
  /** matched position minus the declared start (0 = landed where declared). */
  offset: number
  /** 1 = exact context match, 0.8 = whitespace-tolerant, 0 = failed. */
  confidence: number
  reason?: string
}

export interface PatchFileResult {
  op: PatchFileOp
  /** Target path (newPath for create/rename, oldPath for delete). */
  path: string
  before: string | null
  after: string | null
  hunks: HunkMatch[]
  ok: boolean
  reason?: string
  dryRun: boolean
}

export interface ApplyPatchOptions {
  dryRun?: boolean
  /** Reviewed hunks to accept; default accepts every hunk. */
  acceptedHunks?: ReadonlySet<number>
}

function hunkSides(hunk: PatchHunk): { expected: string[]; replacement: string[] } {
  const expected: string[] = []
  const replacement: string[] = []
  for (const line of hunk.lines) {
    if (line.type !== 'add') expected.push(line.text)
    if (line.type !== 'del') replacement.push(line.text)
  }
  return { expected, replacement }
}

function exactMatchAt(lines: readonly string[], expected: readonly string[], pos: number): boolean {
  if (pos < 0 || pos + expected.length > lines.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (lines[pos + i] !== expected[i]) return false
  }
  return true
}

function looseMatchAt(lines: readonly string[], expected: readonly string[], pos: number): boolean {
  if (pos < 0 || pos + expected.length > lines.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (lines[pos + i].trimEnd() !== expected[i].trimEnd()) return false
  }
  return true
}

/**
 * Search outward from the declared position: exact matches first (whole
 * file, nearest first), then whitespace-tolerant ones. Returns the best
 * position and its confidence, or null.
 */
function findHunkPosition(
  lines: readonly string[],
  expected: readonly string[],
  hint: number
): { pos: number; confidence: number } | null {
  const last = lines.length - expected.length
  if (last < 0) return null
  for (let dist = 0; dist <= last + 1; dist++) {
    for (const idx of dist === 0 ? [hint] : [hint + dist, hint - dist]) {
      if (idx < 0 || idx > last) continue
      if (exactMatchAt(lines, expected, idx)) return { pos: idx, confidence: 1 }
    }
  }
  for (let dist = 0; dist <= last + 1; dist++) {
    for (const idx of dist === 0 ? [hint] : [hint + dist, hint - dist]) {
      if (idx < 0 || idx > last) continue
      if (looseMatchAt(lines, expected, idx)) return { pos: idx, confidence: 0.8 }
    }
  }
  return null
}

function emptyResult(
  file: PatchFile,
  before: string | null,
  ok: boolean,
  reason: string | undefined,
  dryRun: boolean
): PatchFileResult {
  return {
    op: file.op,
    path: file.op === 'delete' ? file.oldPath : file.newPath,
    before,
    after: file.op === 'delete' ? null : before,
    hunks: [],
    ok,
    ...(reason !== undefined ? { reason } : {}),
    dryRun,
  }
}

/**
 * Apply one parsed file against its disk content. Hunks are matched with
 * line-offset and whitespace tolerance (quoted scope); `acceptedHunks`
 * implements the per-hunk review (unlisted hunks are rejected, never
 * applied); `dryRun` computes the identical result and only flags it.
 */
export function applyPatchFile(
  file: PatchFile,
  disk: string | null,
  opts?: ApplyPatchOptions
): PatchFileResult {
  const dryRun = opts?.dryRun === true
  const accepted = opts?.acceptedHunks
  if (file.op === 'delete') {
    if (disk === null || disk === '') {
      return emptyResult(file, disk, false, 'file missing on disk (nothing to delete)', dryRun)
    }
    return {
      op: 'delete',
      path: file.oldPath,
      before: disk,
      after: null,
      hunks: [],
      ok: true,
      dryRun,
    }
  }
  if (file.op === 'rename') {
    if (disk === null || disk === '') {
      return emptyResult(file, disk, false, 'rename source missing on disk', dryRun)
    }
    return {
      op: 'rename',
      path: file.newPath,
      before: disk,
      after: disk,
      hunks: [],
      ok: true,
      dryRun,
    }
  }
  if (file.op === 'create') {
    if (disk !== null && disk !== '') {
      return emptyResult(file, disk, false, 'file already exists on disk', dryRun)
    }
    const addLines: string[] = []
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.type === 'add') addLines.push(line.text)
      }
    }
    const endsAtEmpty = file.hunks.some(
      (h) =>
        h.lines.length > 0 &&
        h.lines[h.lines.length - 1].text === '' &&
        h.lines[h.lines.length - 1].type === 'add'
    )
    const after = addLines.length === 0 ? '' : addLines.join('\n') + (endsAtEmpty ? '' : '\n')
    return {
      op: 'create',
      path: file.newPath,
      before: disk,
      after,
      hunks: file.hunks.map((_, i) => ({ hunkIndex: i, applied: true, offset: 0, confidence: 1 })),
      ok: true,
      dryRun,
    }
  }
  // update
  if (disk === null || disk === '') {
    return emptyResult(
      file,
      disk,
      false,
      'file missing on disk (an update needs an existing file)',
      dryRun
    )
  }
  const lines = disk.split('\n')
  const hunks: HunkMatch[] = []
  let cursor = 0
  let allOk = true
  for (let h = 0; h < file.hunks.length; h++) {
    const hunk = file.hunks[h]
    const { expected, replacement } = hunkSides(hunk)
    if (accepted && !accepted.has(h)) {
      hunks.push({
        hunkIndex: h,
        applied: false,
        offset: 0,
        confidence: 0,
        reason: 'rejected by reviewer (not in the accepted set)',
      })
      // A reviewer rejection is intentional — not an apply failure.
      continue
    }
    if (expected.length === 0) {
      // Pure insertion with no context: land at the declared position.
      const pos = Math.min(Math.max(hunk.oldStart - 1, cursor), lines.length)
      lines.splice(pos, 0, ...replacement)
      hunks.push({ hunkIndex: h, applied: true, offset: pos - (hunk.oldStart - 1), confidence: 1 })
      cursor = pos + replacement.length
      continue
    }
    const hint = Math.max(0, hunk.oldStart - 1)
    const found = findHunkPosition(lines, expected, hint)
    if (!found) {
      hunks.push({
        hunkIndex: h,
        applied: false,
        offset: 0,
        confidence: 0,
        reason:
          'no match found for hunk context (searched the whole file, exact and whitespace-tolerant)',
      })
      allOk = false
      continue
    }
    // Splice the hunk line-by-line: context lines keep the DISK bytes
    // verbatim (a whitespace-tolerant match never rewrites the user's
    // trailing whitespace), deleted lines are dropped, added lines come
    // from the patch.
    const spliced: string[] = []
    let consumed = 0
    for (const line of hunk.lines) {
      if (line.type === 'del') {
        consumed += 1
        continue
      }
      if (line.type === 'context') {
        spliced.push(lines[found.pos + consumed] ?? line.text)
        consumed += 1
        continue
      }
      spliced.push(line.text)
    }
    lines.splice(found.pos, consumed, ...spliced)
    hunks.push({
      hunkIndex: h,
      applied: true,
      offset: found.pos - hint,
      confidence: found.confidence,
    })
    cursor = found.pos + spliced.length
  }
  return {
    op: 'update',
    path: file.newPath,
    before: disk,
    after: lines.join('\n'),
    hunks,
    ok: allOk,
    dryRun,
  }
}

/**
 * Reverse a parsed patch (swap sides); applying it to the patched content
 * restores the original bytes (quoted property: "apply(reverse(p))
 * restores").
 */
export function reversePatch(patch: ParsedPatch): ParsedPatch {
  return {
    style: patch.style,
    files: patch.files.map((file) => {
      const op: PatchFileOp =
        file.op === 'create' ? 'delete' : file.op === 'delete' ? 'create' : file.op
      return {
        op,
        oldPath: file.newPath,
        newPath: file.oldPath,
        hunks: file.hunks.map((h) => ({
          oldStart: h.newStart,
          oldCount: h.newCount,
          newStart: h.oldStart,
          newCount: h.oldCount,
          lines: h.lines.map((line) => ({
            type:
              line.type === 'add'
                ? ('del' as const)
                : line.type === 'del'
                  ? ('add' as const)
                  : line.type,
            text: line.text,
          })),
        })),
      }
    }),
  }
}

// ---------------------------------------------------------------------------
// The .rej-style report (quoted: "Rejected hunks written to `.rej`-style
// report")
// ---------------------------------------------------------------------------

/**
 * Render every failed/rejected hunk as one `.rej`-style report document:
 * a per-path `.rej` header plus each hunk with its reason and the original
 * ` -`/`+`/` ` body lines (quoted: "Rejected hunks written to `.rej`-style
 * report").
 */
export function renderRejReport(patch: ParsedPatch, results: readonly PatchFileResult[]): string {
  const out: string[] = []
  for (const res of results) {
    const file = patch.files.find((f) => (f.op === 'delete' ? f.oldPath : f.newPath) === res.path)
    if (!file) continue
    const failed = res.hunks.filter((h) => !h.applied && (h.reason ?? '').length > 0)
    if (failed.length === 0) continue
    out.push('--- ' + res.path + '.rej')
    out.push('+++ ' + res.path + '.rej')
    for (const h of failed) {
      const hunk = file.hunks[h.hunkIndex]
      out.push('# Hunk #' + (h.hunkIndex + 1) + ' — ' + (h.reason ?? 'rejected'))
      if (!hunk) continue
      out.push(
        '@@ -' +
          hunk.oldStart +
          ',' +
          hunk.oldCount +
          ' +' +
          hunk.newStart +
          ',' +
          hunk.newCount +
          ' @@'
      )
      for (const line of hunk.lines) {
        out.push((line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ') + line.text)
      }
    }
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------
// M17 policy routing (create/update ride WritePlan; delete/rename stay
// blocked — the M82 pipeline carries the seam but the M17 journal has no
// delete-shaped record yet, so they fail closed with an actionable reason)
// ---------------------------------------------------------------------------

export interface PlannedWrite {
  path: string
  plan: WritePlan
  verdict: WritePlanResult
}

export interface BlockedOp {
  path: string
  op: PatchFileOp
  reason: string
}

export interface PatchWritePlan {
  results: PatchFileResult[]
  plans: PlannedWrite[]
  blocked: BlockedOp[]
  dryRun: boolean
}

export interface PlanPatchOptions {
  dryRun?: boolean
  /** Per-path accepted hunks (review output), keyed by target path. */
  acceptedHunks?: ReadonlyMap<string, ReadonlySet<number>>
}

/**
 * Apply every file and route the outcomes through the M17 engine:
 * create/update become validated WritePlans (allow / deny / needs-confirm
 * — an overwrite can never bypass the diff + confirmation); delete/rename
 * pass the same path policy but are not content writes the M17 journal can
 * undo (no delete-shaped record; ADR 0073 §4), so the M82 patch pipeline
 * fails its apply step closed on them instead of silently dropping them.
 */
export function planPatchWrites(
  patch: ParsedPatch,
  readFile: (path: string) => string | null,
  policy?: WritePlanPolicy,
  opts?: PlanPatchOptions
): PatchWritePlan {
  const dryRun = opts?.dryRun === true
  const results: PatchFileResult[] = []
  const plans: PlannedWrite[] = []
  const blocked: BlockedOp[] = []
  for (const file of patch.files) {
    const targetPath = file.op === 'delete' ? file.oldPath : file.newPath
    const pathCheck = checkWritePath(targetPath, { denyGlobs: policy?.denyGlobs })
    if (!pathCheck.ok) {
      blocked.push({
        path: targetPath,
        op: file.op,
        reason: pathCheck.reason ?? 'denied by policy',
      })
      continue
    }
    const sourcePath =
      file.op === 'rename' || (file.op === 'delete' && file.newPath === '')
        ? file.oldPath
        : file.newPath
    const disk = readFile(sourcePath)
    const accepted = opts?.acceptedHunks?.get(targetPath)
    const result = applyPatchFile(file, disk, {
      dryRun,
      ...(accepted ? { acceptedHunks: accepted } : {}),
    })
    results.push(result)
    if (file.op === 'create' || file.op === 'update') {
      if (!result.ok || result.after === null) continue
      const plan = makeWritePlan(targetPath, result.after, result.before)
      const verdict = validateWritePlan(plan, policy ?? {})
      plans.push({ path: targetPath, plan, verdict })
    } else {
      blocked.push({
        path: targetPath,
        op: file.op,
        reason:
          'delete/rename is not a content write (the M17 journal has no delete-shaped record; ADR 0073 §4)',
      })
    }
  }
  return { results, plans, blocked, dryRun }
}
