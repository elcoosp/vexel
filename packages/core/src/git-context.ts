/**
 * core/git-context — precise git context choices (M46).
 *
 * M46 (milestones/M46.md): "Offer precise git context choices: staged
 * only, working tree, branch vs base, commit range, single commit, blame
 * for selection." This module is the pure half of the mode-aware rebuild
 * of the M19 one-blob `/git-diff` ("it currently returns one blob
 * (`git diff HEAD`) truncated at 120 kB with no choice"): the request
 * validation, the `-z` commit-log parser and the per-mode document
 * builder. The hardened runner (spawn flags, env, timeouts) stays in the
 * bridge (`packages/bridge/src/git-runner.ts`, M0.1/M19); everything that
 * only SHAPES bytes lives here, next to core/git-diff.ts.
 *
 * Acceptance criteria driven (milestones/M46.md): "Each mode returns
 * correct content on fixture repos" (per-mode shaping pinned in the core
 * suite, fixture repos in the bridge suite); "Large diffs degrade to
 * summaries with explicit markers" (per-file cap, stat-only degradation
 * and the total cap all emit explicit markers and set `truncated`);
 * "Denied paths excluded" (entries AND body sections, plus a
 * count-only denied marker — no denied path name ever rides the payload).
 *
 * Scope: "Per-file caps and 'stat only' for huge files; binary summary",
 * "Include commit messages and branch name optionally", "Conflict/
 * untracked handling and submodule note". Blame-for-selection is not a
 * document mode here: it needs the caller's cursor position, so it rides
 * the same parts interface when the selection consumer milestone lands.
 *
 * No `node:` imports, no DOM — the same module runs in the bridge and in
 * tests/benches.
 */

import { fence } from './fence.ts'
import { dirtySummary, type GitStatusEntry } from './git-diff.ts'

/** The five plan modes (M46: "staged only, working tree, branch vs base, commit range, single commit"). */
export type GitContextMode = 'staged' | 'worktree' | 'branch' | 'range' | 'commit'

/** One `git log -z --format=%H%x1f%s` record. */
export interface GitCommitEntry {
  readonly sha: string
  readonly subject: string
}

/** The request violated the mode/ref/pathspec contract (→ 400 E_INVALID). */
export class GitContextRequestError extends Error {
  readonly code: 'invalid-mode' | 'missing-ref' | 'unsafe-ref' | 'unsafe-path'
  constructor(
    code: 'invalid-mode' | 'missing-ref' | 'unsafe-ref' | 'unsafe-path',
    message: string
  ) {
    super(message)
    this.name = 'GitContextRequestError'
    this.code = code
  }
}

/**
 * Parse `git log -z --format=%H%x1f%s` records: `sha\x1fsubject\0` per
 * commit, subjects verbatim (accents/CJK survive — the M19 `-z` rule).
 */
export function parseCommitLogZ(out: string): GitCommitEntry[] {
  const entries: GitCommitEntry[] = []
  for (const record of out.split('\0')) {
    if (record === '') continue
    const sep = record.indexOf('\u001f')
    if (sep === -1) continue
    const sha = record.slice(0, sep)
    const subject = record.slice(sep + 1)
    if (sha !== '') entries.push({ sha, subject })
  }
  return entries
}

/**
 * A git ref the hardened runner may execute: alnum-led, bounded length,
 * no whitespace, no leading `-` (option injection), no `..` (range
 * injection inside a single ref — ranges are two explicit refs here).
 */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._~^:{}@/-]{0,254}$/

/** A workspace-relative pathspec filter entry (concrete file or glob). */
const SAFE_PATHSPEC = /^[^-\0/][^\0]{0,4095}$/

function safeRefOrThrow(ref: string, field: string): void {
  if (!SAFE_REF.test(ref) || ref.includes('..')) {
    throw new GitContextRequestError('unsafe-ref', field + ' is not a safe git ref')
  }
}

/**
 * Validate the mode-aware request before any git invocation: unknown
 * modes, missing per-mode refs, option-shaped/traversal refs and unsafe
 * pathspec filters all refuse with a coded error (fail closed, the M19
 * GitRepoError pattern).
 */
export function validateGitContextRequest(req: GitContextRequest): void {
  const modes: readonly GitContextMode[] = ['staged', 'worktree', 'branch', 'range', 'commit']
  if (!modes.includes(req.mode)) {
    throw new GitContextRequestError('invalid-mode', 'unknown git context mode')
  }
  if (req.mode === 'branch' && (!req.base || req.base === '')) {
    throw new GitContextRequestError('missing-ref', 'branch mode requires base')
  }
  if (req.mode === 'range' && (!req.from || !req.to)) {
    throw new GitContextRequestError('missing-ref', 'range mode requires from and to')
  }
  if (req.mode === 'commit' && (!req.sha || req.sha === '')) {
    throw new GitContextRequestError('missing-ref', 'commit mode requires sha')
  }
  if (req.base !== undefined) safeRefOrThrow(req.base, 'base')
  if (req.from !== undefined) safeRefOrThrow(req.from, 'from')
  if (req.to !== undefined) safeRefOrThrow(req.to, 'to')
  if (req.sha !== undefined) safeRefOrThrow(req.sha, 'sha')
  for (const p of req.paths ?? []) {
    if (!SAFE_PATHSPEC.test(p)) {
      throw new GitContextRequestError('unsafe-path', 'paths entries must be relative pathspecs')
    }
  }
}

export interface GitContextRequest {
  /** The context mode — the selector's five choices (M46). */
  readonly mode: GitContextMode
  /** branch mode: the base ref (diff base...HEAD). */
  readonly base?: string
  /** range mode: the two endpoint refs (diff from..to). */
  readonly from?: string
  readonly to?: string
  /** commit mode: the single commit to show. */
  readonly sha?: string
  /** Optional pathspec filter (the file filter tree's selection). */
  readonly paths?: readonly string[]
  /** Render the commit list for branch/range/commit (default false). */
  readonly includeCommitMessages?: boolean
  /** Render the branch name in the header (default false). */
  readonly includeBranch?: boolean
  /** Max characters per file section (default 16_000). */
  readonly perFileCap?: number
  /** Max characters for the whole diff body (default 120_000). */
  readonly totalCap?: number
  /** Sections larger than this degrade to a stat-only marker (default 48_000). */
  readonly statOnlyOverChars?: number
  /** Paths excluded from the document (deny filtering). */
  readonly deniedPaths?: readonly string[]
}

export interface GitContextParts {
  /** Workspace-relative directory label for the heading ('' = root). */
  readonly relDir: string
  /** Current branch, or the literal 'HEAD' when detached; null when unknown. */
  readonly branch: string | null
  /** Short HEAD sha; null when the repo has no commits yet. */
  readonly head: string | null
  /** Parsed `git status -z` entries (untracked/conflict notes + summary). */
  readonly status: readonly GitStatusEntry[]
  /** Parsed name-status entries for the SELECTED mode (changed list). */
  readonly changed: readonly GitStatusEntry[]
  /** Paths whose diff body is binary (from `--numstat -z`, '-' marker). */
  readonly binaryPaths?: readonly string[]
  /** Parsed commit log for branch/range/commit (rendered when requested). */
  readonly commits?: readonly GitCommitEntry[]
  /** The raw unified diff body for the selected mode. */
  readonly diffText: string
}

export interface GitContextResult {
  readonly mode: GitContextMode
  /** Changed-file count AFTER deny filtering. */
  readonly changedFiles: number
  /** "2 modified, 1 added" for the mode's changed list. */
  readonly dirtySummary: string
  /** Untracked paths (status `??`), after deny filtering. */
  readonly untrackedPaths: readonly string[]
  /** Unmerged paths (status XY carrying U/AA/DD), after deny filtering. */
  readonly conflictPaths: readonly string[]
  /** Submodule pointer sections detected in the diff body. */
  readonly submodulePaths: readonly string[]
  /** Files degraded to the stat-only summary (too large to inline). */
  readonly statOnlyPaths: readonly string[]
  /** The commit list when includeCommitMessages rendered it. */
  readonly commits?: readonly GitCommitEntry[]
  /** True when any cap, degradation or deny-drop shortened the document. */
  readonly truncated: boolean
  /** Rough token estimate for the budget meter (chars/4, ≥ 1). */
  readonly tokensEst: number
  readonly content: string
}

const DEFAULT_PER_FILE_CAP = 16_000
const DEFAULT_TOTAL_CAP = 120_000
const DEFAULT_STAT_ONLY_OVER_CHARS = 48_000

function isDenied(denied: ReadonlySet<string>, path: string, origPath?: string): boolean {
  if (denied.size === 0) return false
  return denied.has(path) || (origPath !== undefined && denied.has(origPath))
}

/** Split a unified diff into per-file sections keyed by their path pair. */
function splitDiffSections(diffText: string): Array<{ path: string; body: string }> {
  const lines = diffText.split('\n')
  const sections: Array<{ path: string; body: string }> = []
  let current: { path: string; body: string } | null = null
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
      current = { path: (m?.[2] ?? line.slice(11)) as string, body: line }
      sections.push(current)
    } else if (current) {
      current.body += '\n' + line
    }
  }
  return sections
}

function capBody(body: string, cap: number): { body: string; truncated: boolean } {
  if (body.length <= cap) return { body, truncated: false }
  return { body: body.slice(0, cap) + '\n… (truncated at ' + cap + ' characters)', truncated: true }
}

function isSubmoduleSection(body: string): boolean {
  return body.split('\n').some((line) => line.startsWith('Submodule '))
}

/** Added/removed lines in a unified diff body (the +/- payload lines only). */
function diffLineCount(body: string): number {
  let count = 0
  for (const line of body.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+') || line.startsWith('-')) count += 1
  }
  return count
}

function statusIsConflict(xy: string): boolean {
  return xy.includes('U') || xy === 'AA' || xy === 'DD'
}

/**
 * Build the mode-aware git context document. Pure: the bridge runs the
 * hardened runner per mode and hands the parsed parts in. Denied paths
 * are filtered from the changed list, the notes AND the diff body
 * sections; every degradation (stat-only, per-file cap, total cap, deny
 * drop) sets `truncated` and emits an explicit marker (M46: "Large diffs
 * degrade to summaries with explicit markers").
 */
export function buildGitContextDocument(
  request: GitContextRequest,
  parts: GitContextParts
): GitContextResult {
  const perFileCap = request.perFileCap ?? DEFAULT_PER_FILE_CAP
  const totalCap = request.totalCap ?? DEFAULT_TOTAL_CAP
  const statOnlyOver = request.statOnlyOverChars ?? DEFAULT_STAT_ONLY_OVER_CHARS
  const denied = new Set(request.deniedPaths ?? [])

  const keptStatus = parts.status.filter((e) => !isDenied(denied, e.path, e.origPath))
  const keptChanged = parts.changed.filter((e) => !isDenied(denied, e.path, e.origPath))
  const untracked = keptStatus.filter((e) => e.xy === '??').map((e) => e.path)
  const conflicts = keptStatus.filter((e) => statusIsConflict(e.xy)).map((e) => e.path)
  const binaryPaths = (parts.binaryPaths ?? []).filter((p) => !denied.has(p))
  const dirty = dirtySummary(keptChanged)
  const submodulePaths: string[] = []
  const statOnlyPaths: string[] = []
  let truncated = false

  const headingLine =
    '### Git Context: ' + request.mode + (parts.relDir ? ' — ' + parts.relDir : '')
  const metaBits: string[] = []
  if (request.includeBranch === true && parts.branch !== null) {
    metaBits.push('Branch: ' + parts.branch)
  }
  if (parts.head !== null) metaBits.push('HEAD: ' + parts.head)
  metaBits.push(dirty)
  const lines: string[] = [headingLine, '', metaBits.join(' · '), '']

  lines.push('#### Changed files (' + keptChanged.length + ')')
  if (keptChanged.length === 0) {
    lines.push('(none)', '')
  } else {
    for (const entry of keptChanged) {
      const where = entry.origPath !== undefined ? entry.origPath + ' -> ' + entry.path : entry.path
      lines.push(entry.xy + '  ' + where)
    }
    lines.push('')
    if (binaryPaths.length > 0) {
      lines.push('Binary files changed: ' + binaryPaths.join(', '), '')
    }
  }

  if (request.includeCommitMessages === true && (parts.commits?.length ?? 0) > 0) {
    lines.push('#### Commits (' + String(parts.commits?.length ?? 0) + ')')
    for (const commit of parts.commits ?? []) {
      lines.push(commit.sha + ' ' + commit.subject)
    }
    lines.push('')
  }

  if (untracked.length > 0) {
    lines.push('#### Untracked (' + String(untracked.length) + ')')
    for (const p of untracked) lines.push('- ' + p)
    lines.push('')
  }

  if (conflicts.length > 0) {
    lines.push('#### Conflicts (' + String(conflicts.length) + ')')
    for (const p of conflicts) lines.push('- ' + p)
    lines.push('')
  }

  lines.push('#### Diff', '')
  const sections = splitDiffSections(parts.diffText)
  const keptSections: string[] = []
  let deniedDropped = 0
  for (const section of sections) {
    const entry = keptChanged.find((e) => e.path === section.path)
    if (denied.has(section.path) || (entry?.origPath !== undefined && denied.has(entry.origPath))) {
      deniedDropped += 1
      truncated = true
      continue
    }
    if (isSubmoduleSection(section.body)) {
      submodulePaths.push(section.path)
      keptSections.push(section.body.split('\n')[0] + '\nSubmodule pointer moved: ' + section.path)
      continue
    }
    if (section.body.length > statOnlyOver) {
      statOnlyPaths.push(section.path)
      truncated = true
      keptSections.push(
        '[... stat only: ' +
          diffLineCount(section.body) +
          ' diff lines, ' +
          section.body.length +
          ' chars — ' +
          section.path +
          ' ...]'
      )
      continue
    }
    const capped = capBody(section.body, perFileCap)
    truncated = truncated || capped.truncated
    keptSections.push(capped.body)
  }
  if (deniedDropped > 0) {
    lines.push('#### Denied', deniedDropped + ' path(s) excluded by deny policy', '')
  }

  const joined = keptSections.length > 0 ? keptSections.join('\n') : ''
  if (joined.length > totalCap) {
    truncated = true
    lines.push(
      fence(
        joined.slice(0, totalCap) + '\n### (Diff truncated at ' + totalCap + ' characters)',
        'diff'
      ),
      ''
    )
  } else {
    lines.push(fence(joined.trim() || '(no diff for this mode)', 'diff'), '')
  }

  return {
    mode: request.mode,
    changedFiles: keptChanged.length,
    dirtySummary: dirty,
    untrackedPaths: untracked,
    conflictPaths: conflicts,
    submodulePaths,
    statOnlyPaths,
    ...(request.includeCommitMessages === true && (parts.commits?.length ?? 0) > 0
      ? { commits: parts.commits }
      : {}),
    truncated,
    tokensEst: Math.max(1, Math.round(lines.join('\n').length / 4)),
    content: lines.join('\n'),
  }
}
