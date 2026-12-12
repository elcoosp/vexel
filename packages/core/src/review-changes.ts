/**
 * core/review-changes — the M83 review decision tables (pure half).
 *
 * M83 (milestones/M83.md): "Present AI-applied changes as a reviewable
 * change set with per-hunk accept/reject, side-by-side diff and generated
 * commit message suggestions." This module owns the pure half:
 *
 *   - `buildReviewChangeSet` — the change-set model built from a
 *     checkpoint diff (the `checkpoint.diff` wire answer's git-style
 *     text): per-file hunk rows with added/removed counts, op and the
 *     hunk lines the revert planner needs. Hunk-less (binary) files are
 *     excluded honestly — a hunk review cannot act on them.
 *   - `planHunkRevert` — "Reverting a hunk produces the exact expected
 *     file": the reversed hunk re-applies against the workspace file and
 *     ONLY a confidence-1 (exact pre-image) match is accepted — a
 *     drifted workspace refuses the revert instead of fuzzy-corrupting
 *     it. Reverting a created file needs a file-removal transport the
 *     M17 journal does not have (ADR 0073 §4), so it plans as refused;
 *     the M81 checkpoint restore covers that path.
 *   - `planPartialStage` — the hunk-limited git-style patch text the
 *     companion feeds to `git apply --cached` (update + create ops;
 *     delete/rename denied with a reason — index writes stay narrow).
 *   - `suggestCommitMessage` — the conventional-commits suggestion
 *     ("Commit messages follow conventional commits"): the type inferred
 *     from the changed paths (docs/test/ci/build by content family, feat
 *     when code files are created, fix for updates), the scope from the
 *     common top-level directory, the subject from the conversation
 *     summary when the caller has one, else a count template — and the
 *     whole message stays within the 72-character conventional bound.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process. The
 * companion half (services/index.ts) computes the checkpoint diff, runs
 * the hardened git apply and lands every revert through the M17 pipeline.
 */

import {
  applyPatchFile,
  parsePatch,
  reversePatch,
  type PatchFile,
  type PatchFileOp,
  type PatchLine,
} from './patch.ts'

export interface ReviewHunk {
  /** Hunk index within the file (the accept/reject key). */
  readonly index: number
  /** The reconstructed `@@ -a[,b] +c[,d] @@` header. */
  readonly header: string
  readonly added: number
  readonly removed: number
  /** The hunk body — the revert planner re-applies these lines. */
  readonly lines: readonly PatchLine[]
}

export interface ReviewFileChange {
  /** Target path (old side for deletes). */
  readonly path: string
  readonly oldPath: string
  readonly op: PatchFileOp
  readonly hunks: readonly ReviewHunk[]
}

export interface ReviewChangeSet {
  readonly files: readonly ReviewFileChange[]
  readonly fileCount: number
  readonly added: number
  readonly removed: number
}

function hunkHeader(
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number
): string {
  // The short form git itself emits when a side holds exactly one line —
  // the rendered header stays byte-identical to the wire diff.
  const oldSide = String(oldStart) + (oldCount === 1 ? '' : ',' + String(oldCount))
  const newSide = String(newStart) + (newCount === 1 ? '' : ',' + String(newCount))
  return '@@ -' + oldSide + ' +' + newSide + ' @@'
}

/**
 * Build the change set from the git-style diff text. One parse pass; the
 * per-file rows keep the hunk lines so the revert planner never re-parses.
 */
export function buildReviewChangeSet(diffText: string): ReviewChangeSet {
  let parsed
  try {
    parsed = parsePatch(diffText)
  } catch {
    return { files: [], fileCount: 0, added: 0, removed: 0 }
  }
  const files: ReviewFileChange[] = []
  let added = 0
  let removed = 0
  for (const file of parsed.files) {
    if (file.hunks.length === 0) continue
    const hunks = file.hunks.map((h, index) => {
      let hAdded = 0
      let hRemoved = 0
      for (const line of h.lines) {
        if (line.type === 'add') hAdded += 1
        if (line.type === 'del') hRemoved += 1
      }
      added += hAdded
      removed += hRemoved
      return {
        index,
        header: hunkHeader(h.oldStart, h.oldCount, h.newStart, h.newCount),
        added: hAdded,
        removed: hRemoved,
        lines: h.lines,
      }
    })
    files.push({
      path: file.op === 'delete' ? file.oldPath : file.newPath,
      oldPath: file.oldPath,
      op: file.op,
      hunks,
    })
  }
  return { files, fileCount: files.length, added, removed }
}

// ---------------------------------------------------------------------------
// planHunkRevert — the exact-expected-file hunk rollback
// ---------------------------------------------------------------------------

export interface HunkRevertPlan {
  readonly ok: boolean
  readonly path: string
  readonly hunkIndex: number
  /** The exact expected file content after the revert (content reverts). */
  readonly after?: string
  /** true when the revert REMOVES the file (not executable by the M17 journal). */
  readonly removed?: boolean
  readonly reason?: string
}

/**
 * Plan the revert of one hunk: reverse the file's patch and re-apply only
 * the target hunk against the current disk content. Exactness rule: the
 * underlying apply must match its pre-image with confidence 1 — a fuzzy
 * (0.8) or failed match refuses the plan ("Reverting a hunk produces the
 * exact expected file", not approximately). Create-op files refuse: the
 * M17 journal cannot undo a file removal (ADR 0073 §4).
 */
export function planHunkRevert(
  changeSet: ReviewChangeSet,
  disk: string | null,
  path: string,
  hunkIndex: number
): HunkRevertPlan {
  const file = changeSet.files.find((f) => f.path === path)
  if (file === undefined) {
    return { ok: false, path, hunkIndex, reason: 'no such file in the change set' }
  }
  if (file.op === 'create') {
    return {
      ok: false,
      path,
      hunkIndex,
      reason:
        'reverting a created file needs a file-removal transport (use the checkpoint restore; ADR 0073 §4)',
    }
  }
  const hunk = file.hunks.find((h) => h.index === hunkIndex)
  if (hunk === undefined) {
    return { ok: false, path, hunkIndex, reason: 'no such hunk in the change set' }
  }
  // Rebuild the file's FULL patch (every hunk, in order) and let the
  // M55 engine apply only the target hunk of the reverse — the acceptedHunks
  // machinery is the corpus-tested splice, never a hand-rolled one.
  const fullFile: PatchFile = {
    op: file.op,
    oldPath: file.oldPath,
    newPath: file.op === 'delete' ? '' : file.path,
    hunks: file.hunks.map((h) => ({
      oldStart: Number(/-(\d+)/.exec(h.header)?.[1] ?? 1),
      oldCount: Number(/-(\d+),(\d+)/.exec(h.header)?.[2] ?? 1),
      newStart: Number(/\+(\d+)/.exec(h.header)?.[1] ?? 1),
      newCount: Number(/\+(\d+),(\d+)/.exec(h.header)?.[2] ?? 1),
      lines: [...h.lines],
    })),
  }
  const reversed = reversePatch({ style: 'git', files: [fullFile] })
  const result = applyPatchFile(reversed.files[0] as PatchFile, disk, {
    acceptedHunks: new Set([hunkIndex]),
  })
  if (!result.ok) {
    return {
      ok: false,
      path,
      hunkIndex,
      reason:
        'workspace drifted from the checkpoint diff — refusing to revert (' +
        (result.reason ?? 'does not apply') +
        ')',
    }
  }
  const match = result.hunks[hunkIndex]
  if (match === undefined || match.confidence !== 1) {
    return {
      ok: false,
      path,
      hunkIndex,
      reason: 'workspace drifted from the checkpoint diff — refusing a fuzzy revert',
    }
  }
  if (result.after === null) {
    return { ok: false, path, hunkIndex, reason: 'revert would remove the file content' }
  }
  return { ok: true, path, hunkIndex, after: result.after }
}

// ---------------------------------------------------------------------------
// planPartialStage — the hunk-limited patch for `git apply --cached`
// ---------------------------------------------------------------------------

export interface PartialStagePlan {
  readonly ok: boolean
  readonly reason?: string
  readonly files: readonly { path: string; hunks: readonly number[] }[]
  /** The git-style patch the companion feeds to `git apply --cached`. */
  readonly patchText: string
}

function renderHunkLines(lines: readonly PatchLine[]): string[] {
  return lines.map((line) => {
    const marker = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
    return marker + line.text
  })
}

/**
 * Render the accepted-subset patch. Update and create ops stage; delete
 * and rename ops refuse (staging the index stays a narrow, reviewable
 * write). The patch text is self-contained git style so `git apply
 * --cached` validates it against the index.
 */
export function planPartialStage(
  changeSet: ReviewChangeSet,
  accepted: ReadonlyMap<string, ReadonlySet<number>>
): PartialStagePlan {
  const files: Array<{ path: string; hunks: readonly number[] }> = []
  const blocks: string[] = []
  for (const file of changeSet.files) {
    const wanted = accepted.get(file.path)
    if (wanted === undefined || wanted.size === 0) continue
    if (file.op === 'delete' || file.op === 'rename') {
      return {
        ok: false,
        reason:
          'cannot stage a ' +
          file.op +
          ' through the review flow (index ' +
          file.op +
          ' handling unsupported)',
        files: [],
        patchText: '',
      }
    }
    const hunks = file.hunks.filter((h) => wanted.has(h.index))
    if (hunks.length === 0) continue
    files.push({ path: file.path, hunks: hunks.map((h) => h.index) })
    const head: string[] = ['diff --git a/' + file.oldPath + ' b/' + file.path]
    if (file.op === 'create') head.push('new file mode 100644')
    head.push('--- ' + (file.op === 'create' ? '/dev/null' : 'a/' + file.oldPath))
    head.push('+++ b/' + file.path)
    for (const h of hunks) {
      head.push(h.header)
      head.push(...renderHunkLines(h.lines))
    }
    blocks.push(head.join('\n'))
  }
  if (files.length === 0) {
    return { ok: false, reason: 'no accepted hunks to stage', files: [], patchText: '' }
  }
  return { ok: true, files, patchText: blocks.join('\n') + '\n' }
}

// ---------------------------------------------------------------------------
// suggestCommitMessage — conventional commits from the change set
// ---------------------------------------------------------------------------

export interface CommitSuggestion {
  readonly type: string
  readonly scope: string | null
  readonly subject: string
  /** `type(scope): subject` — always ≤ 72 characters. */
  readonly message: string
}

/** The conventional bound for the subject line (the M84/M19 discipline). */
const COMMIT_MESSAGE_MAX = 72

type FileFamily = 'code' | 'docs' | 'test' | 'ci' | 'build'

function classifyFamily(path: string): FileFamily {
  const base = path.slice(path.lastIndexOf('/') + 1)
  if (path.startsWith('.github/') || base === '.gitlab-ci.yml') return 'ci'
  if (/(^|\/)(test|tests|__tests__)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) {
    return 'test'
  }
  if (/(^|\/)docs\//.test(path) || /\.(md|markdown|rst)$/i.test(base)) return 'docs'
  if (
    ['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'tsconfig.json'].includes(
      base
    ) ||
    /(^|\/)(vite|vitest|oxlint|tsup|rollup)\.config\./.test(base)
  ) {
    return 'build'
  }
  return 'code'
}

function commonTopDir(paths: readonly string[]): string | null {
  let top: string | null = null
  for (const p of paths) {
    const slash = p.indexOf('/')
    if (slash <= 0) return null
    const first = p.slice(0, slash)
    if (top === null) {
      top = first
    } else if (top !== first) {
      return null
    }
  }
  return top
}

/**
 * The suggestion: type from the changed paths (every file must share one
 * content family for docs/test/ci/build, else feat/fix by op shape), the
 * scope from the common top-level directory (dropped when it equals the
 * type), the subject from the conversation summary when the caller has
 * one, else a count template. Always a valid conventional subject and
 * within 72 characters.
 */
export function suggestCommitMessage(
  changeSet: ReviewChangeSet,
  opts?: { summary?: string }
): CommitSuggestion {
  const paths = changeSet.files.map((f) => f.path)
  const families = paths.map((p) => classifyFamily(p))
  const all = (family: FileFamily): boolean =>
    paths.length > 0 && families.every((f) => f === family)
  let type = 'fix'
  if (all('docs')) type = 'docs'
  else if (all('test')) type = 'test'
  else if (all('ci')) type = 'ci'
  else if (all('build')) type = 'build'
  else if (changeSet.files.some((f) => f.op === 'create' && classifyFamily(f.path) === 'code')) {
    type = 'feat'
  }
  const scope = commonTopDir(paths)
  const scopePart = scope !== null && scope !== type ? '(' + scope + ')' : ''
  const verb = type === 'feat' ? 'add' : 'update'
  const countSubject =
    verb +
    ' ' +
    String(changeSet.fileCount) +
    ' file' +
    (changeSet.fileCount === 1 ? '' : 's') +
    (scope !== null ? ' in ' + scope : '')
  const rawSubject = opts?.summary !== undefined ? opts.summary.trim() : ''
  const subjectSource = rawSubject !== '' ? rawSubject.replace(/\s+/g, ' ') : countSubject
  const prefix = type + scopePart + ': '
  const maxSubject = COMMIT_MESSAGE_MAX - prefix.length
  const subject =
    subjectSource.length <= maxSubject
      ? subjectSource
      : subjectSource.slice(0, Math.max(1, maxSubject - 1)).trimEnd() + '…'
  return {
    type,
    scope,
    subject,
    message: prefix + subject,
  }
}
