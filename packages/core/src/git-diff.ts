/**
 * core/git-diff — the pure half of the M19 context-safe git diff.
 *
 * M19 (milestones/M19.md): "Wrap all git usage in a safe runner and rebuild
 * `/git-diff` and file listing with deny-path filtering, `-z` parsing, size
 * caps and correct Markdown fencing." The hardened runner (spawn flags,
 * env, timeouts) lives in the bridge (`packages/bridge/src/git-runner.ts`);
 * everything that only SHAPES bytes is pure and lives here:
 *
 * - `-z` record parsers for `git status -z` / `git diff --name-status -z`
 *   (M0 BUG-14: the records are NUL-terminated, never C-quoted — so
 *   accented and CJK filenames survive verbatim, the M19 acceptance
 *   "Accented/CJK filenames included");
 * - the document builder: branch, HEAD, dirty summary, changed-file list,
 *   binary summary, the collision-safe core `fence()` around the diff body,
 *   per-file caps and the total cap with truncation markers (M19: "size
 *   caps"; the acceptance "Diff never contains denied files" is the deny
 *   filter applied to entries AND sections);
 * - no `node:` imports, no DOM — the same module runs in the bridge and in
 *   tests/benches.
 */

import { fence } from './fence.ts'

/** One `-z` status record: XY + path (+ original path for renames/copies). */
export interface GitStatusEntry {
  readonly xy: string
  readonly path: string
  readonly origPath?: string
}

/**
 * Parse `git status -z` / `git diff --name-status -z` records. Grammar:
 * `XY<space>path\0` with rename/copy records carrying the ORIGINAL path as
 * the next NUL field. Empty and trailing fields are dropped; every path
 * stays byte-verbatim (no C-quoting to undo).
 */
export function parseGitStatusZ(out: string): GitStatusEntry[] {
  const fields = out.split('\0')
  const entries: GitStatusEntry[] = []
  let i = 0
  while (i < fields.length) {
    const record = fields[i]
    if (record === undefined || record === '') {
      i += 1
      continue
    }
    const xy = record.slice(0, 2)
    const path = record.slice(3)
    const next = fields[i + 1]
    const isRenameOrCopy = xy.includes('R') || xy.includes('C')
    if (isRenameOrCopy && next !== undefined && next !== '') {
      entries.push({ xy, path, origPath: next })
      i += 2
    } else {
      entries.push({ xy, path })
      i += 1
    }
  }
  return entries
}

/**
 * Parse `git diff --name-status -z` records. Grammar (different from
 * `status -z`): `CODE\0path\0` with rename/copy records as
 * `R100\0ORIGPATH\0NEWPATH\0` (OLD first, unlike status -z).
 */
export function parseNameStatusZ(out: string): GitStatusEntry[] {
  const fields = out.split('\0')
  const entries: GitStatusEntry[] = []
  let i = 0
  while (i < fields.length) {
    const code = fields[i]
    if (code === undefined || code === '') {
      i += 1
      continue
    }
    const oldPath = fields[i + 1] ?? ''
    const newPath = fields[i + 2]
    if ((code[0] === 'R' || code[0] === 'C') && newPath !== undefined && newPath !== '') {
      entries.push({ xy: code, path: newPath, origPath: oldPath })
      i += 3
    } else {
      entries.push({ xy: code, path: oldPath })
      i += 2
    }
  }
  return entries
}

/** The dirty-file count the engine's M0 counter produced (now entry-based). */
export function countStatusEntries(entries: readonly GitStatusEntry[]): number {
  return entries.length
}

/** Human phrase per status class for the dirty summary. */
function statusClass(
  xy: string
): 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'other' {
  if (xy === '??') return 'untracked'
  const index = xy[0]
  const worktree = xy[1]
  const code = index === ' ' ? (worktree ?? ' ') : index
  if (code === 'M' || code === 'T') return 'modified'
  if (code === 'A') return 'added'
  if (code === 'D') return 'deleted'
  if (code === 'R' || code === 'C') return 'renamed'
  return 'other'
}

/** "2 modified, 1 added, 1 untracked" — order stable, zero classes omitted. */
export function dirtySummary(entries: readonly GitStatusEntry[]): string {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    const cls = statusClass(entry.xy)
    counts.set(cls, (counts.get(cls) ?? 0) + 1)
  }
  if (counts.size === 0) return 'clean'
  return [...counts.entries()].map(([cls, n]) => n + ' ' + cls).join(', ')
}

export interface GitDiffDocParts {
  /** Workspace-relative directory label for the heading ('' = root). */
  readonly relDir: string
  /** Current branch, or the literal 'HEAD' when detached; null when unknown. */
  readonly branch: string | null
  /** Short HEAD sha; null when the repo has no commits yet. */
  readonly head: string | null
  /** The parsed `git status -z` entries (dirty summary source). */
  readonly status: readonly GitStatusEntry[]
  /** The parsed `git diff --name-status -z` entries (changed-file list). */
  readonly changed?: readonly GitStatusEntry[]
  /** Paths whose diff body is binary (from `--numstat -z`, '-' marker). */
  readonly binaryPaths?: readonly string[]
  /** The raw `git diff` body to fence. */
  readonly diffText: string
}

export interface GitDiffDocOptions {
  /** Max characters per file section (default 16_000). */
  readonly perFileCap?: number
  /** Max characters for the whole diff body (default 120_000). */
  readonly totalCap?: number
  /** Paths excluded from the document (deny filtering, e.g. dotfiles). */
  readonly deniedPaths?: readonly string[]
}

export interface GitDiffDocResult {
  /** Changed-file count AFTER deny filtering. */
  readonly changedFiles: number
  /** "2 modified, 1 added" for the summary line. */
  readonly dirtySummary: string
  /** True when a per-file cap or the total cap truncated the body. */
  readonly truncated: boolean
  readonly content: string
}

const DEFAULT_PER_FILE_CAP = 16_000
const DEFAULT_TOTAL_CAP = 120_000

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

/**
 * Build the fenced git working-tree diff document. Pure: the bridge runs
 * the hardened runner, parses stdout through the `-z` parsers and hands
 * the parts in; denied paths are filtered from the changed list, the
 * status summary AND the diff body (M19 acceptance: "Diff never contains
 * denied files").
 */
export function buildGitDiffDocument(
  parts: GitDiffDocParts,
  opts: GitDiffDocOptions = {}
): GitDiffDocResult {
  const perFileCap = opts.perFileCap ?? DEFAULT_PER_FILE_CAP
  const totalCap = opts.totalCap ?? DEFAULT_TOTAL_CAP
  const denied = new Set(opts.deniedPaths ?? [])

  const keptStatus = parts.status.filter((e) => !isDenied(denied, e.path, e.origPath))
  const changedSource = parts.changed ?? parts.status
  const keptChanged = changedSource.filter((e) => !isDenied(denied, e.path, e.origPath))
  const binaryPaths = (parts.binaryPaths ?? []).filter((p) => !denied.has(p))
  const dirty = dirtySummary(keptStatus)
  let truncated = false

  const headingLine = '### Git Working Tree Diff' + (parts.relDir ? ' (' + parts.relDir + ')' : '')
  const metaBits: string[] = []
  if (parts.branch !== null) metaBits.push('Branch: ' + parts.branch)
  if (parts.head !== null) metaBits.push('HEAD: ' + parts.head)
  metaBits.push(dirty)
  const lines: string[] = [headingLine, '', metaBits.join(' · '), '']

  lines.push('#### Changed files (' + keptChanged.length + ')')
  if (keptChanged.length === 0) {
    lines.push('(clean)', '')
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

  lines.push('#### Diff', '')
  if (keptChanged.length === 0 && parts.diffText.trim() === '') {
    lines.push(fence('(clean)', 'diff'), '')
  } else {
    const sections = splitDiffSections(parts.diffText)
    const keptSections: string[] = []
    for (const section of sections) {
      if (denied.has(section.path)) {
        truncated = true
        continue
      }
      const capped = capBody(section.body, perFileCap)
      truncated = truncated || capped.truncated
      keptSections.push(capped.body)
    }
    // The raw-text fallback applies ONLY when the diff carried no sections
    // at all (an empty diff). When sections existed but every one was
    // deny-filtered, emitting the raw text would re-include the denied
    // files — the acceptance "Diff never contains denied files" is a
    // body-level guarantee, not just a files-list one (caught by the
    // M19 property suite with the all-denied shrink `path: "."`).
    const joined =
      keptSections.length > 0
        ? keptSections.join('\n')
        : sections.length === 0
          ? parts.diffText
          : ''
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
      lines.push(fence(joined.trim() || '(no unstaged/staged diff)', 'diff'), '')
    }
  }

  return {
    changedFiles: keptChanged.length,
    dirtySummary: dirty,
    truncated,
    content: lines.join('\n'),
  }
}
