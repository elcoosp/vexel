/**
 * companion/checkpoints — the M81 shadow-git checkpoint store: private
 * snapshots of a workspace with one-click rollback.
 *
 * M81 (milestones/M81.md): "Shadow repo in the companion state dir using
 * the workspace as work-tree; snapshot only tracked/allowed files with
 * size caps", "Automatic checkpoints around apply/run; manual
 * checkpoints", "restore (full or per-file)", "Retention policy and
 * pruning", "Interop: never touch the user's `.git`".
 *
 * Design (ADR 0072 — the core owns the decisions, this file owns git):
 * - The shadow repo is a REAL git object store at
 *   `<stateDir>/checkpoints/<wsId>` (created `git init --bare`, then
 *   `core.bare=false` + `core.worktree=<workspace>`), completely outside
 *   the workspace. Every spawn passes `--git-dir` + `--work-tree`
 *   explicitly, so git NEVER discovers the user's own `.git` — the
 *   acceptance test hashes the user's `.git` byte-for-byte across a
 *   snapshot+restore round trip.
 * - A snapshot = `add -A` (the workspace's own `.gitignore` naturally
 *   applies) → `reset` the core plan's exclusions (size caps + globs —
 *   `planCheckpointInclude` ran first) → `write-tree` → `commit-tree`
 *   chained on `refs/vexel/checkpoints` (one moving ref + pinned
 *   `refs/vexel/keep/<id>` refs, so `git gc --prune=now` reclaims exactly
 *   the pruned objects) → one manifest record
 *   (`checkpoints/<wsId>/vexel-checkpoints.json`).
 * - A restore = the core plan (`planCheckpointRestore` names the exact
 *   file set and byte counts — dryRun stops there) → `read-tree <tree>` →
 *   `checkout-index -f --stdin` writes the blob bytes verbatim. Files
 *   created AFTER the snapshot are reported `leftInPlace`, never silently
 *   deleted (the rollback is additive-restore, not a destructive reset).
 * - The incremental path is the git index itself: after the first
 *   snapshot, `add -A` only rehashes changed files — the 50k-file
 *   acceptance ("< 2 s incremental") is gated by the bench.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import {
  planCheckpointInclude,
  planCheckpointRestore,
  planCheckpointRetention,
  CHECKPOINT_DEFAULT_MAX_FILE_BYTES,
  type CheckpointEntry,
  type CheckpointEntryWithFiles,
  type CheckpointFileMeta,
  type CheckpointRestorePlan,
  type RetentionPrune,
  type WorkspaceRecord,
} from '@vexel/core'
import { scanWorkspace } from './index/scan.ts'
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'

export interface CheckpointStoreOptions {
  /** The companion state dir (the shadow repos live under it). */
  readonly stateDir: string
  /** Per-file size cap (default 2 MiB — the binary/large exclusion). */
  readonly maxFileBytes?: number
  /** The git binary (default 'git'; tests may pin one). */
  readonly gitBin?: string
}

export interface SnapshotOptions {
  readonly label?: string
  readonly auto?: boolean
  readonly signal?: AbortSignal
}

export interface SnapshotResult extends CheckpointEntry {
  /** Files the plan refused (too-large / excluded), listed honestly. */
  readonly droppedFiles: number
}

export interface RestoreOptions {
  readonly paths?: readonly string[]
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
}

export interface RestoreResult {
  readonly plan: CheckpointRestorePlan
  /** Files actually written (0 on a dryRun). */
  readonly restored: number
  readonly bytes: number
  /** Workspace files that exist now but are not in the snapshot — left
   *  in place, reported honestly (never silently deleted). */
  readonly leftInPlace: readonly string[]
}

export interface PruneOptions {
  readonly maxCount?: number
  readonly maxAgeDays?: number
  /** Ids to pin (pinned entries survive every prune). */
  readonly pin?: readonly string[]
  /** Ids to unpin. */
  readonly unpin?: readonly string[]
}

interface ManifestRow {
  id: string
  tree: string
  ts: number
  files: number
  bytes: number
  pinned?: boolean
  auto?: boolean
  label?: string
}

const GIT_TIMEOUT_MS = 60_000

function sh(gitBin: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      gitBin,
      [...args],
      { timeout: GIT_TIMEOUT_MS, signal, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => {
        if (err !== null) {
          reject(new Error('git ' + args.join(' ') + ' failed: ' + String(err.message)))
        } else {
          resolve(stdout)
        }
      }
    )
  })
}

export class CheckpointStore {
  readonly stateDir: string
  private readonly gitBin: string
  private readonly maxFileBytes: number
  /** One chained init per shadow repo per process (init is idempotent). */
  private readonly initialized = new Set<string>()

  constructor(opts: CheckpointStoreOptions) {
    this.stateDir = opts.stateDir
    this.gitBin = opts.gitBin ?? 'git'
    this.maxFileBytes = Math.max(
      1,
      Math.floor(opts.maxFileBytes ?? CHECKPOINT_DEFAULT_MAX_FILE_BYTES)
    )
  }

  /** The shadow repo dir for one workspace. */
  repoDir(wsId: string): string {
    return path.join(this.stateDir, 'checkpoints', wsId)
  }

  /** The manifest path for one workspace (the timeline ledger). */
  manifestPath(ws: Pick<WorkspaceRecord, 'id'>): string {
    return path.join(this.repoDir(ws.id), 'vexel-checkpoints.json')
  }

  /** Read the manifest (oldest first as stored; `list` sorts newest first). */
  private readManifest(wsId: string): ManifestRow[] {
    try {
      const raw = fs.readFileSync(this.manifestPath({ id: wsId }), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (r): r is ManifestRow =>
          typeof r === 'object' &&
          r !== null &&
          typeof (r as ManifestRow).id === 'string' &&
          typeof (r as ManifestRow).tree === 'string'
      )
    } catch {
      return []
    }
  }

  private writeManifest(wsId: string, rows: readonly ManifestRow[]): void {
    const dir = this.repoDir(wsId)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = path.join(dir, '.vexel-checkpoints.tmp')
    fs.writeFileSync(tmp, JSON.stringify(rows) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.manifestPath({ id: wsId }))
  }

  /** Idempotent shadow-repo init: bare repo + worktree config + identity. */
  private async ensureRepo(ws: WorkspaceRecord, signal?: AbortSignal): Promise<string> {
    const dir = this.repoDir(ws.id)
    if (this.initialized.has(ws.id) && fs.existsSync(dir)) return dir
    fs.mkdirSync(dir, { recursive: true })
    await sh(this.gitBin, ['init', '-q', '--bare', dir], signal)
    await sh(this.gitBin, ['--git-dir', dir, 'config', 'core.bare', 'false'], signal)
    await sh(this.gitBin, ['--git-dir', dir, 'config', 'core.worktree', ws.path], signal)
    await sh(this.gitBin, ['--git-dir', dir, 'config', 'user.name', 'vexel-companion'], signal)
    await sh(
      this.gitBin,
      ['--git-dir', dir, 'config', 'user.email', 'checkpoint@vexel.local'],
      signal
    )
    await sh(this.gitBin, ['--git-dir', dir, 'config', 'commit.gpgsign', 'false'], signal)
    await sh(this.gitBin, ['--git-dir', dir, 'config', 'gc.auto', '0'], signal)
    this.initialized.add(ws.id)
    return dir
  }

  private headCommit(dir: string, signal?: AbortSignal): Promise<string | null> {
    return sh(
      this.gitBin,
      ['--git-dir', dir, 'rev-parse', '-q', '--verify', 'refs/vexel/checkpoints'],
      signal
    )
      .then((out) => out.trim() || null)
      .catch(() => null)
  }

  /**
   * Snapshot the workspace. The core plan classifies every scanned file
   * (size caps, the built-in `.git`/`.vexel` exclusions, caller globs)
   * BEFORE git stages anything; the plan's refusals are unstaged out of
   * the `add -A` result, so the committed tree is exactly the plan.
   */
  async snapshot(ws: WorkspaceRecord, opts: SnapshotOptions = {}): Promise<SnapshotResult> {
    const dir = await this.ensureRepo(ws, opts.signal)
    const scanned = scanWorkspace(ws.path, { maxFiles: 200_000 })
    const plan = planCheckpointInclude(scanned, { maxFileBytes: this.maxFileBytes })
    await sh(this.gitBin, ['--git-dir', dir, '--work-tree', ws.path, 'add', '-A'], opts.signal)
    const refused = plan.decisions.filter((d) => d.verdict !== 'included')
    if (refused.length > 0) {
      const pathspecFile = path.join(dir, '.vexel-reset-pathspec')
      fs.writeFileSync(pathspecFile, refused.map((d) => d.relPath).join('\n') + '\n')
      try {
        await sh(
          this.gitBin,
          [
            '--git-dir',
            dir,
            '--work-tree',
            ws.path,
            'reset',
            '-q',
            '--pathspec-from-file',
            pathspecFile,
          ],
          opts.signal
        )
      } finally {
        fs.rmSync(pathspecFile, { force: true })
      }
    }
    const tree = (await sh(this.gitBin, ['--git-dir', dir, 'write-tree'], opts.signal)).trim()
    const parent = await this.headCommit(dir, opts.signal)
    const message = (opts.label ?? '') !== '' ? (opts.label ?? '') : 'checkpoint'
    const commitArgs = ['--git-dir', dir, 'commit-tree', tree, '-m', message]
    if (parent !== null) commitArgs.push('-p', parent)
    const commit = (await sh(this.gitBin, commitArgs, opts.signal)).trim()
    await sh(
      this.gitBin,
      ['--git-dir', dir, 'update-ref', 'refs/vexel/checkpoints', commit],
      opts.signal
    )
    const rows = this.readManifest(ws.id)
    const row: ManifestRow = {
      id: commit,
      tree,
      ts: Date.now(),
      files: plan.include.length,
      bytes: plan.includedBytes,
      ...(opts.auto === true ? { auto: true } : {}),
      ...(opts.label !== undefined && opts.label !== '' ? { label: opts.label } : {}),
    }
    rows.push(row)
    this.writeManifest(ws.id, rows)
    return {
      id: row.id,
      ts: row.ts,
      files: row.files,
      bytes: row.bytes,
      ...(row.auto === true ? { auto: true } : {}),
      ...(row.label !== undefined ? { label: row.label } : {}),
      droppedFiles: plan.droppedFiles,
    }
  }

  /** The timeline: newest first, the shape the UI renders. */
  async list(ws: WorkspaceRecord): Promise<CheckpointEntry[]> {
    const rows = this.readManifest(ws.id)
    return rows
      .sort((a, b) => b.ts - a.ts)
      .map((row) => ({
        id: row.id,
        ts: row.ts,
        files: row.files,
        bytes: row.bytes,
        ...(row.auto === true ? { auto: true } : {}),
        ...(row.label !== undefined ? { label: row.label } : {}),
        ...(row.pinned === true ? { pinned: true } : {}),
      }))
  }

  private requireRow(wsId: string, id: string): ManifestRow {
    const row = this.readManifest(wsId).find((r) => r.id === id)
    if (row === undefined) {
      throw new BridgeError('E_NOT_FOUND', 404, 'No such checkpoint: ' + id)
    }
    return row
  }

  /** The snapshot's file list with exact byte counts (`ls-tree -r -l`). */
  private async treeFiles(
    dir: string,
    tree: string,
    signal?: AbortSignal
  ): Promise<CheckpointFileMeta[]> {
    const out = await sh(this.gitBin, ['--git-dir', dir, 'ls-tree', '-r', '-l', tree], signal)
    const files: CheckpointFileMeta[] = []
    for (const line of out.split('\n')) {
      // `100644 blob <sha> <size right-aligned>\t<path>` — the size is
      // padded with spaces, so the capture needs the \s+ bridge.
      const m = /^\d{6} blob [0-9a-f]{40}\s+(\d+)\t(.+)$/.exec(line)
      if (m !== null) files.push({ relPath: m[2] ?? '', bytes: Number(m[1]) })
    }
    return files
  }

  /**
   * Restore a snapshot (full or per-file). The dryRun stops at the plan —
   * the exact "diff" the UI previews. The execution writes the snapshot's
   * blob bytes verbatim (`read-tree` + `checkout-index -f`); files that
   * exist now but are not in the snapshot are reported left in place.
   */
  async restore(
    ws: WorkspaceRecord,
    id: string,
    opts: RestoreOptions = {}
  ): Promise<RestoreResult> {
    const dir = this.repoDir(ws.id)
    const row = this.requireRow(ws.id, id)
    const fileList = await this.treeFiles(dir, row.tree, opts.signal)
    const enriched: readonly CheckpointEntryWithFiles[] = [
      { id: row.id, ts: row.ts, files: row.files, bytes: row.bytes, fileList },
    ]
    const decision = planCheckpointRestore(enriched, id, { paths: opts.paths })
    if (!decision.ok) {
      throw new BridgeError(
        decision.code === 'E_NO_ENTRY' ? 'E_NOT_FOUND' : 'E_INVALID',
        decision.code === 'E_NO_ENTRY' ? 404 : 400,
        decision.reason
      )
    }
    const plan = decision.plan
    // The "diff" the UI shows: current workspace files the snapshot never
    // held (bounded scan; missing/unreadable dirs simply contribute less).
    const current = new Set(scanWorkspace(ws.path, { maxFiles: 200_000 }).map((f) => f.relPath))
    const inPlan = new Set(plan.files.map((f) => f.relPath))
    const leftInPlace: string[] = []
    for (const relPath of current) {
      if (!inPlan.has(relPath)) leftInPlace.push(relPath)
    }
    leftInPlace.sort()
    if (opts.dryRun === true) {
      return { plan, restored: 0, bytes: 0, leftInPlace }
    }
    await sh(this.gitBin, ['--git-dir', dir, 'read-tree', row.tree], opts.signal)
    if (plan.files.length > 0) {
      if (plan.mode === 'full') {
        // The index IS the snapshot tree; -a writes every blob verbatim.
        await sh(
          this.gitBin,
          ['--git-dir', dir, '--work-tree', ws.path, 'checkout-index', '-f', '-a'],
          opts.signal
        )
      } else {
        // Per-file: exact argv paths (bounded list, `--` ends the flags).
        await sh(
          this.gitBin,
          [
            '--git-dir',
            dir,
            '--work-tree',
            ws.path,
            'checkout-index',
            '-f',
            '--',
            ...plan.files.map((f) => f.relPath),
          ],
          opts.signal
        )
      }
    }
    return { plan, restored: plan.files.length, bytes: plan.totalBytes, leftInPlace }
  }

  /**
   * M83: the checkpoint diff — the git-style patch between the snapshot
   * tree and the CURRENT worktree (the change-set source the review panel
   * parses). The diff runs against OUR shadow repo only (`--git-dir` +
   * `core.worktree` are fixed config), with ext-diff/textconv disabled so
   * no diff driver can execute; the byte cap keeps a huge workspace
   * difference honest (`truncated: true` instead of a silent cut).
   */
  async diff(
    ws: WorkspaceRecord,
    id: string,
    opts: { signal?: AbortSignal; maxBytes?: number } = {}
  ): Promise<{ id: string; tree: string; diffText: string; truncated: boolean }> {
    const dir = this.repoDir(ws.id)
    const row = this.requireRow(ws.id, id)
    const out = await sh(
      this.gitBin,
      [
        '--git-dir',
        dir,
        '--work-tree',
        ws.path,
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        row.tree,
      ],
      opts.signal
    )
    const maxBytes = opts.maxBytes ?? 512 * 1024
    if (Buffer.byteLength(out, 'utf8') > maxBytes) {
      return { id: row.id, tree: row.tree, diffText: out.slice(0, maxBytes), truncated: true }
    }
    return { id: row.id, tree: row.tree, diffText: out, truncated: false }
  }

  /**
   * Prune by the core retention budget. Pin/unpin apply first; the
   * manifest keeps exactly the surviving rows and the ref moves to the
   * newest kept commit so `gc --prune=now` reclaims the dropped objects.
   */
  async prune(ws: WorkspaceRecord, opts: PruneOptions = {}): Promise<RetentionPrune> {
    const dir = this.repoDir(ws.id)
    const rows = this.readManifest(ws.id)
    const pin = new Set(opts.pin ?? [])
    const unpin = new Set(opts.unpin ?? [])
    const adjusted = rows.map((row) => {
      let pinned = row.pinned === true
      if (pin.has(row.id)) pinned = true
      if (unpin.has(row.id)) pinned = false
      return pinned ? { ...row, pinned: true } : { ...row, pinned: undefined }
    })
    const verdict = planCheckpointRetention(
      adjusted.map((row) => ({
        id: row.id,
        ts: row.ts,
        files: row.files,
        bytes: row.bytes,
        ...(row.auto === true ? { auto: true } : {}),
        ...(row.label !== undefined ? { label: row.label } : {}),
        ...(row.pinned === true ? { pinned: true } : {}),
      })),
      { maxCount: opts.maxCount, maxAgeDays: opts.maxAgeDays }
    )
    const keepIds = new Set(verdict.keep.map((e) => e.id))
    const keptRows = adjusted.filter((row) => keepIds.has(row.id))
    this.writeManifest(ws.id, keptRows)
    // Move the ref to the newest kept commit and reclaim the dropped
    // objects; pinned entries carry their own refs so they survive gc.
    const newest = keptRows.reduce<ManifestRow | null>(
      (acc, row) => (acc === null || row.ts > acc.ts ? row : acc),
      null
    )
    if (newest !== null) {
      await sh(this.gitBin, [
        '--git-dir',
        dir,
        'update-ref',
        'refs/vexel/checkpoints',
        newest.id,
      ]).catch(() => undefined)
    }
    await this.syncKeepRefs(dir, adjusted, keepIds)
    await sh(this.gitBin, ['--git-dir', dir, 'gc', '--prune=now', '--quiet']).catch(() => undefined)
    return verdict
  }

  /** Pinned ids get their own refs; unpinned keep-refs are removed. */
  private async syncKeepRefs(
    dir: string,
    rows: readonly ManifestRow[],
    keepIds: ReadonlySet<string>
  ): Promise<void> {
    for (const row of rows) {
      const ref = 'refs/vexel/keep/' + row.id
      if (row.pinned === true && keepIds.has(row.id)) {
        await sh(this.gitBin, ['--git-dir', dir, 'update-ref', ref, row.id]).catch(() => undefined)
      } else {
        await sh(this.gitBin, ['--git-dir', dir, 'update-ref', '-d', ref]).catch(() => undefined)
      }
    }
  }
}
