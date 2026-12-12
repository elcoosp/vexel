/**
 * core/checkpoints — the pure half of M81: shadow-git checkpoints and
 * one-click rollback.
 *
 * M81 (milestones/M81.md): "Before any multi-file apply or command run,
 * snapshot the workspace state into a private shadow repository and
 * provide a timeline with restore and diff" — "snapshot only
 * tracked/allowed files with size caps", "Retention policy and pruning;
 * handle large binaries by exclusion", "restore (full or per-file)".
 *
 * Design (ADR 0072):
 * - Core owns the DECISION TABLES, the companion owns the git plumbing:
 *   `planCheckpointInclude` classifies every scanned file (included /
 *   too-large / excluded / ignored) so the size-cap and binary-exclusion
 *   rules are testable without spawning git; `planCheckpointRetention` is
 *   the prune decision (newest-first, pinned always survive); and
 *   `planCheckpointRestore` names the EXACT file set and byte counts a
 *   restore writes — "Restore returns the exact prior bytes for all
 *   included files" starts as a plan that cannot be fabricated.
 * - The shadow repo lives in the companion state dir with the workspace
 *   as `core.worktree`; the include plan never admits `.git` internals or
 *   `.vexel` state (defense in depth on top of the scanner, which already
 *   skips dot-dirs) — "never touch the user's `.git`" starts here.
 * - Entries are the manifest records: {id (the shadow commit), ts, label,
 *   auto, files, bytes, pinned}. The id is opaque to core; the companion
 *   resolves it through `refs/vexel/checkpoints` + `git commit-tree`.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { compileGitignore, type GitignoreMatcher } from './ignore.ts'

/** One checkpoint in the manifest (the shadow repo's own ledger). */
export interface CheckpointEntry {
  /** The shadow commit id (opaque here; the companion resolves it). */
  readonly id: string
  /** Epoch ms the snapshot was taken. */
  readonly ts: number
  /** The user's (or the runner's) label for the timeline. */
  readonly label?: string
  /** True when the checkpoint was taken automatically (pre-run/pre-apply). */
  readonly auto?: boolean
  /** Included file count. */
  readonly files: number
  /** Included content bytes. */
  readonly bytes: number
  /** Pinned entries survive every prune. */
  readonly pinned?: boolean
}

/** The file list a restore plan needs (companion: `git ls-tree -r -l`). */
export interface CheckpointFileMeta {
  readonly relPath: string
  readonly bytes: number
}

export interface CheckpointEntryWithFiles extends CheckpointEntry {
  /** The snapshot's file list (present on real entries; plan input). */
  readonly fileList?: readonly CheckpointFileMeta[]
}

// ---------------------------------------------------------------------------
// The include decision (size caps + exclusions)
// ---------------------------------------------------------------------------

export type CheckpointIncludeVerdict = 'included' | 'too-large' | 'excluded' | 'ignored'

export interface CheckpointIncludeDecision {
  readonly relPath: string
  readonly sizeBytes: number
  readonly verdict: CheckpointIncludeVerdict
}

export interface CheckpointIncludePlan {
  /** The files a snapshot admits (sorted, byte-counted). */
  readonly include: readonly CheckpointFileMeta[]
  /** Every scanned file with its verdict (the honest classification). */
  readonly decisions: readonly CheckpointIncludeDecision[]
  readonly includedBytes: number
  /** Files the plan did NOT admit (too-large + excluded + ignored). */
  readonly droppedFiles: number
}

export interface CheckpointIncludeOptions {
  /** Per-file size cap in bytes (default 2 MiB — the binary exclusion). */
  maxFileBytes?: number
  /** Hard cap on included files (default 200k; the scanner caps first). */
  maxFiles?: number
  /** Extra exclude globs over the built-in infrastructure set. */
  excludeGlobs?: readonly string[]
}

/** The infrastructure set no checkpoint ever admits (M81: "never touch
 *  the user's `.git`"; `.vexel` is the state dir, not user content). */
const BUILTIN_EXCLUDES: readonly string[] = ['.git/**', '**/.git/**', '.vexel/**', '**/.vexel/**']

export const CHECKPOINT_DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
export const CHECKPOINT_DEFAULT_MAX_FILES = 200_000

/**
 * Classify the scanned workspace files for a snapshot. Sorted input
 * (the scanner sorts) yields a sorted plan; the built-in `.git`/`.vexel`
 * exclusions ride ABOVE the caller's globs so a hostile exclude list
 * still cannot re-admit repo internals.
 */
export function planCheckpointInclude(
  files: ReadonlyArray<{ relPath: string; sizeBytes: number }>,
  opts: CheckpointIncludeOptions = {}
): CheckpointIncludePlan {
  const maxFileBytes = Math.max(
    0,
    Math.floor(opts.maxFileBytes ?? CHECKPOINT_DEFAULT_MAX_FILE_BYTES)
  )
  const maxFiles = Math.max(0, Math.floor(opts.maxFiles ?? CHECKPOINT_DEFAULT_MAX_FILES))
  let matcher: GitignoreMatcher | null = null
  if (opts.excludeGlobs !== undefined && opts.excludeGlobs.length > 0) {
    matcher = compileGitignore(opts.excludeGlobs)
  }
  const builtin = compileGitignore(BUILTIN_EXCLUDES)
  const include: CheckpointFileMeta[] = []
  const decisions: CheckpointIncludeDecision[] = []
  let includedBytes = 0
  let droppedFiles = 0
  for (const file of files) {
    let verdict: CheckpointIncludeVerdict
    if (builtin.matches(file.relPath, false)) verdict = 'ignored'
    else if (matcher !== null && matcher.matches(file.relPath, false)) verdict = 'excluded'
    else if (file.sizeBytes > maxFileBytes) verdict = 'too-large'
    else if (include.length >= maxFiles) verdict = 'excluded'
    else verdict = 'included'
    decisions.push({ relPath: file.relPath, sizeBytes: file.sizeBytes, verdict })
    if (verdict === 'included') {
      include.push({ relPath: file.relPath, bytes: file.sizeBytes })
      includedBytes += file.sizeBytes
    } else {
      droppedFiles += 1
    }
  }
  return { include, decisions, includedBytes, droppedFiles }
}

// ---------------------------------------------------------------------------
// The retention decision (prune)
// ---------------------------------------------------------------------------

export interface RetentionPrune {
  /** Entries that survive (newest first). */
  readonly keep: readonly CheckpointEntry[]
  /** Entries the prune drops (the ids the companion unwinds). */
  readonly dropped: readonly CheckpointEntry[]
}

export interface RetentionOptions {
  /** Keep at most N entries (default 50; 0 = only the pinned set). */
  maxCount?: number
  /** Drop unpinned entries older than N days (default 30; 0 = no limit). */
  maxAgeDays?: number
  /** Evaluation clock (epoch ms); defaults to Date.now(). */
  now?: number
}

export const CHECKPOINT_DEFAULT_MAX_COUNT = 50
export const CHECKPOINT_DEFAULT_MAX_AGE_DAYS = 30

/**
 * The prune decision: pinned entries ALWAYS keep; the rest keep while
 * they fit the count budget (newest first) and the age budget. The input
 * order is irrelevant — the decision sorts by ts descending first.
 */
export function planCheckpointRetention(
  entries: readonly CheckpointEntry[],
  opts: RetentionOptions = {}
): RetentionPrune {
  const now = opts.now ?? Date.now()
  const maxCount = Math.max(0, Math.floor(opts.maxCount ?? CHECKPOINT_DEFAULT_MAX_COUNT))
  const maxAgeDays = Math.max(0, Math.floor(opts.maxAgeDays ?? CHECKPOINT_DEFAULT_MAX_AGE_DAYS))
  const ageCutoff =
    maxAgeDays > 0 ? now - maxAgeDays * 24 * 60 * 60 * 1000 : Number.NEGATIVE_INFINITY
  const sorted = [...entries].sort((a, b) => b.ts - a.ts)
  const keep: CheckpointEntry[] = []
  const dropped: CheckpointEntry[] = []
  let budgetUsed = 0
  for (const entry of sorted) {
    if (entry.pinned === true) {
      keep.push(entry)
      continue
    }
    const stale = entry.ts < ageCutoff
    if (!stale && budgetUsed < maxCount) {
      keep.push(entry)
      budgetUsed += 1
      continue
    }
    dropped.push(entry)
  }
  return { keep, dropped }
}

// ---------------------------------------------------------------------------
// The restore decision (full or per-file)
// ---------------------------------------------------------------------------

export type RestorePlanDecision =
  | { ok: true; plan: CheckpointRestorePlan }
  | { ok: false; code: 'E_NO_ENTRY' | 'E_UNKNOWN_PATH'; reason: string }

export interface CheckpointRestorePlan {
  readonly id: string
  /** 'full' = the whole snapshot content; 'files' = the requested subset. */
  readonly mode: 'full' | 'files'
  /** The exact file set the restore writes (the "diff" the UI previews). */
  readonly files: readonly CheckpointFileMeta[]
  readonly totalBytes: number
  /** The per-file request verbatim (empty for a full restore). */
  readonly requested: readonly string[]
}

/**
 * The restore plan for `id`. A full restore plans EVERY file the snapshot
 * holds with its exact byte count; a per-file restore plans only the
 * requested paths — a path the snapshot never held is E_UNKNOWN_PATH (the
 * plan is never fabricated). Entries without a `fileList` (a manifest the
 * companion has not enriched yet) cannot be planned — E_NO_ENTRY.
 */
export function planCheckpointRestore(
  entries: readonly CheckpointEntryWithFiles[],
  id: string,
  opts: { paths?: readonly string[] } = {}
): RestorePlanDecision {
  const entry = entries.find((e) => e.id === id)
  if (entry === undefined) {
    return { ok: false, code: 'E_NO_ENTRY', reason: 'No such checkpoint: ' + id }
  }
  const fileList = entry.fileList
  if (fileList === undefined) {
    return {
      ok: false,
      code: 'E_NO_ENTRY',
      reason: 'Checkpoint ' + id + ' has no file list to plan against',
    }
  }
  const requested = opts.paths ?? []
  if (requested.length === 0) {
    return {
      ok: true,
      plan: {
        id,
        mode: 'full',
        files: [...fileList],
        totalBytes: fileList.reduce((sum, f) => sum + f.bytes, 0),
        requested: [],
      },
    }
  }
  const known = new Map(fileList.map((f) => [f.relPath, f]))
  const unknown: string[] = []
  const files: CheckpointFileMeta[] = []
  for (const relPath of requested) {
    const meta = known.get(relPath)
    if (meta === undefined) unknown.push(relPath)
    else files.push(meta)
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      code: 'E_UNKNOWN_PATH',
      reason:
        'Checkpoint ' +
        id +
        ' never held: ' +
        unknown.join(', ') +
        ' — restore the full snapshot or pick held paths',
    }
  }
  return {
    ok: true,
    plan: {
      id,
      mode: 'files',
      files,
      totalBytes: files.reduce((sum, f) => sum + f.bytes, 0),
      requested: [...requested],
    },
  }
}
