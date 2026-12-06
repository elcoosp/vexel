/**
 * M17 (milestones/M17.md) — the safe write pipeline (bridge half):
 * atomic write with temp + fsync + rename, the previous-content journal
 * with a 50 MB ring, the plan → confirm → undo flow, and the bytes-exact
 * undo guarantee.
 *
 * "Atomic write: temp file in same dir + fsync + rename; preserve mode
 *  and EOL style." / "Journal: store previous content (max 50 MB ring)
 *  under `.vexel/journal/`; `undo(id)`." / "Never write when policy
 *  denies, regardless of transport."
 *
 * The verdicts come from the pure `@vexel/core` write-plan module, the
 * confinement from the M16 FsGuard — this module is only the durable
 * machinery (fs, journal, pending plans).
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  byteLength,
  makeWritePlan,
  unifiedDiff,
  validateWritePlan,
  type WritePlan,
} from '@vexel/core'
import type { FsGuard, GuardResult } from './workspaces.ts'

// ---------------------------------------------------------------------------
// Atomic write
// ---------------------------------------------------------------------------

export interface AtomicWriteOptions {
  /** Injectable rename (tests exercise the crash/failure paths). */
  io?: { rename?: (a: string, b: string) => Promise<void> }
}

/**
 * Write `content` so a crash at ANY point leaves either the old or the
 * new content, never a partial file: the bytes land in a same-directory
 * temp file (created exclusively), get fsynced, and are renamed over the
 * target (atomic on POSIX). The previous file's mode is preserved; EOL
 * style is preserved by writing the exact bytes given.
 */
export async function atomicWriteFile(
  abs: string,
  content: string | Buffer,
  opts?: AtomicWriteOptions
): Promise<{ bytes: number }> {
  const dir = path.dirname(abs)
  await fs.mkdir(dir, { recursive: true })
  let mode = 0o600
  try {
    const st = await fs.lstat(abs)
    mode = st.mode & 0o777
  } catch {
    // New file: a conservative default mode.
  }
  const temp = path.join(
    dir,
    '.' + path.basename(abs) + '.vexel-tmp-' + randomBytes(6).toString('hex')
  )
  const handle = await fs.open(temp, 'wx', mode)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    const rename = opts?.io?.rename ?? fs.rename
    await rename(temp, abs)
  } catch (err: unknown) {
    // The target is untouched; clean the temp up so failures leave no litter.
    await fs.rm(temp, { force: true })
    throw err
  }
  return {
    bytes: typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.length,
  }
}

// ---------------------------------------------------------------------------
// Journal — previous content under .vexel/journal/, 50 MB ring, undo(id)
// ---------------------------------------------------------------------------

const DEFAULT_JOURNAL_MAX_BYTES = 50 * 1024 * 1024

/** Journal content reference: exact bytes carried as utf8 or base64. */
export interface ContentRef {
  data: string
  encoding: 'utf8' | 'base64'
}

function toRef(content: string | ContentRef | null): ContentRef | null {
  if (content === null) return null
  // A plain string is always utf8 text; exact-byte snapshots pass an
  // explicit ContentRef (base64).
  if (typeof content === 'string') return { data: content, encoding: 'utf8' }
  return content
}

interface JournalEntryFile {
  version: 1
  id: string
  relPath: string
  before: ContentRef | null
  after: ContentRef
  createdAt: number
  bytes: number
}

export interface JournalRecordInput {
  relPath: string
  /** Previous bytes (`null` = the file did not exist). */
  before: string | ContentRef | null
  /** The bytes being written. */
  after: string | ContentRef
}

export interface UndoOutcome {
  relPath: string
  /** `previous` = bytes restored; `deleted` = a created file was removed. */
  restored: 'previous' | 'deleted'
}

export class WriteJournal {
  private readonly dir: string
  private readonly root: string
  private readonly maxBytes: number
  private readonly now: () => number
  private readonly idFactory: () => string
  private trackedBytes: number | null = null

  constructor(opts: {
    dir: string
    root: string
    maxBytes?: number
    now?: () => number
    idFactory?: () => string
  }) {
    this.dir = opts.dir
    this.root = opts.root
    this.maxBytes = opts.maxBytes ?? DEFAULT_JOURNAL_MAX_BYTES
    this.now = opts.now ?? (() => Date.now())
    this.idFactory =
      opts.idFactory ?? (() => String(this.now()) + '-' + randomBytes(6).toString('hex'))
  }

  /** Directory the entries live in (`<workspace>/.vexel/journal`). */
  get journalDir(): string {
    return this.dir
  }

  /**
   * M20 (milestones/M20.md): the Forget-everything flow purges the journal
   * ring — the previous file contents undo history is user data and must
   * not survive "Clear all Vexel data". Removes the whole journal directory
   * (force: an absent journal counts as purged).
   */
  async purge(): Promise<void> {
    await fs.rm(this.dir, { recursive: true, force: true })
    this.trackedBytes = null
  }

  private entryPath(id: string): string {
    // Journal ids are plain file-name stems — anything else is an injection.
    if (!/^[0-9a-zA-Z-]+$/.test(id) || id === '.' || id === '..') {
      throw new Error('invalid journal id "' + id + '" (plain file name expected)')
    }
    return path.join(this.dir, id + '.json')
  }

  private async dirSize(): Promise<number> {
    let total = 0
    let entries: string[] = []
    try {
      entries = await fs.readdir(this.dir)
    } catch {
      return 0
    }
    for (const name of entries) {
      try {
        const st = await fs.stat(path.join(this.dir, name))
        total += st.size
      } catch {
        // Raced with an eviction; ignore.
      }
    }
    return total
  }

  /** Record the previous content BEFORE the write happens. */
  async record(input: JournalRecordInput): Promise<{ id: string; bytes: number }> {
    const id = this.idFactory()
    const afterRef = toRef(input.after) as ContentRef
    const beforeRef = toRef(input.before)
    const entry: JournalEntryFile = {
      version: 1,
      id,
      relPath: input.relPath,
      before: beforeRef,
      after: afterRef,
      createdAt: this.now(),
      bytes: byteLength(afterRef.data),
    }
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const target = this.entryPath(id)
    const handle = await fs.open(target, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(entry))
      await handle.sync()
    } finally {
      await handle.close()
    }
    this.trackedBytes = (this.trackedBytes ?? (await this.dirSize())) + (await fs.stat(target)).size
    await this.evictOverflow(id)
    return { id, bytes: entry.bytes }
  }

  /** Keep the ring under `maxBytes` by evicting the oldest entries. */
  private async evictOverflow(currentId: string): Promise<void> {
    if (this.trackedBytes === null || this.trackedBytes <= this.maxBytes) return
    let names: string[] = []
    try {
      names = await fs.readdir(this.dir)
    } catch {
      return
    }
    const dated: Array<{ name: string; createdAt: number }> = []
    for (const name of names) {
      try {
        const raw = JSON.parse(
          await fs.readFile(path.join(this.dir, name), 'utf8')
        ) as JournalEntryFile
        dated.push({ name, createdAt: raw.createdAt ?? 0 })
      } catch {
        // Unreadable litter does not protect anything — drop it below by age.
      }
    }
    dated.sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name))
    for (const item of dated) {
      if (this.trackedBytes <= this.maxBytes) break
      if (item.name === currentId + '.json') continue
      try {
        const st = await fs.stat(path.join(this.dir, item.name))
        await fs.rm(path.join(this.dir, item.name), { force: true })
        this.trackedBytes -= st.size
      } catch {
        // Already gone.
      }
    }
  }

  /** Undo one journaled write: restore the previous bytes, or remove a created file. */
  async undo(id: string): Promise<UndoOutcome> {
    const entryPath = this.entryPath(id)
    let entry: JournalEntryFile
    try {
      entry = JSON.parse(await fs.readFile(entryPath, 'utf8')) as JournalEntryFile
    } catch {
      throw new Error('unknown journal entry "' + id + '" (expired or never existed)')
    }
    if (entry.version !== 1 || typeof entry.relPath !== 'string') {
      throw new Error('journal entry "' + id + '" is malformed')
    }
    const target = path.join(this.root, entry.relPath)
    if (entry.before === null) {
      await fs.rm(target, { force: true })
      await fs.rm(entryPath, { force: true })
      return { relPath: entry.relPath, restored: 'deleted' }
    }
    const bytes =
      entry.before.encoding === 'base64'
        ? Buffer.from(entry.before.data, 'base64')
        : Buffer.from(entry.before.data, 'utf8')
    await atomicWriteFile(target, bytes)
    await fs.rm(entryPath, { force: true })
    return { relPath: entry.relPath, restored: 'previous' }
  }
}

// ---------------------------------------------------------------------------
// WritePipeline — plan → (confirm) → undo
// ---------------------------------------------------------------------------

/** How long an unconfirmed plan stays valid (10 minutes). */
export const DEFAULT_PLAN_TTL_MS = 10 * 60 * 1000
/** Unconfirmed plans kept in memory (bounded; oldest evicted). */
export const MAX_PENDING_PLANS = 50
/** Preview cap for the diff shown in the drawer. */
export const MAX_PREVIEW_DIFF_BYTES = 160 * 1024

export type PlanOutcome =
  | { verdict: 'deny'; reasons: string[] }
  | { verdict: 'allow'; relPath: string; bytes: number; journalId: string }
  | {
      verdict: 'needs-confirm'
      relPath: string
      mode: 'overwrite'
      planId: string
      diff: string
      bytes: number
    }

export type ConfirmOutcome =
  | { ok: true; relPath: string; bytes: number; journalId: string }
  | { ok: false; reason: string }

export type PipelineUndoOutcome =
  | { ok: true; relPath: string; restored: 'previous' | 'deleted' }
  | { ok: false; reason: string }

interface PendingWrite {
  planId: string
  plan: WritePlan
  abs: string
  workspaceId: string
  workspacePath: string
  beforeB64: string | null
  createdAt: number
}

export class WritePipeline {
  private readonly guard: FsGuard
  private readonly ttlMs: number
  private readonly maxPending: number
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly pending = new Map<string, PendingWrite>()

  constructor(opts: {
    guard: FsGuard
    ttlMs?: number
    maxPending?: number
    now?: () => number
    idFactory?: () => string
  }) {
    this.guard = opts.guard
    this.ttlMs = opts.ttlMs ?? DEFAULT_PLAN_TTL_MS
    this.maxPending = opts.maxPending ?? MAX_PENDING_PLANS
    this.now = opts.now ?? (() => Date.now())
    this.idFactory = opts.idFactory ?? (() => randomBytes(12).toString('hex'))
  }

  private journalFor(workspacePath: string): WriteJournal {
    return new WriteJournal({
      dir: path.join(workspacePath, '.vexel', 'journal'),
      root: workspacePath,
    })
  }

  /**
   * M20: purge one workspace's journal ring (Forget-everything). The
   * workspace root must be the resolved realpath the registry holds.
   */
  async purgeJournal(workspaceRoot: string): Promise<void> {
    await this.journalFor(workspaceRoot).purge()
  }

  /**
   * Plan a write against a workspace. Creates are applied immediately
   * (journaled for undo); overwrites return needs-confirm + the unified
   * diff and never touch the file; denials carry their reasons.
   */
  async plan(workspaceSelector: string, relPath: string, content: string): Promise<PlanOutcome> {
    const resolved = await this.guard.resolve(workspaceSelector, relPath, 'write', {
      contentBytes: byteLength(content),
    })
    if (!resolved.ok) {
      return { verdict: 'deny', reasons: [resolved.code + ': ' + resolved.detail] }
    }
    const abs = resolved.abs
    let beforeBuf: Buffer | null = null
    try {
      beforeBuf = await fs.readFile(abs)
    } catch {
      beforeBuf = null
    }
    const beforeText = beforeBuf === null ? null : beforeBuf.toString('utf8')
    const plan = makeWritePlan(relPath, content, beforeText)
    const validated = validateWritePlan(plan, {
      readonly: resolved.policy.readonly,
      maxFileBytes: resolved.policy.maxFileBytes,
      denyGlobs: resolved.policy.denyGlobs,
    })
    if (validated.verdict === 'deny') {
      return { verdict: 'deny', reasons: validated.reasons }
    }
    if (validated.verdict === 'needs-confirm') {
      let diff = unifiedDiff(beforeText ?? '', content, {
        fromLabel: 'a/' + relPath,
        toLabel: 'b/' + relPath,
      })
      if (Buffer.byteLength(diff, 'utf8') > MAX_PREVIEW_DIFF_BYTES) {
        diff = diff.slice(0, MAX_PREVIEW_DIFF_BYTES) + '\n… (diff truncated for preview)'
      }
      const planId = this.idFactory()
      this.remember({
        planId,
        plan,
        abs,
        workspaceId: resolved.workspace.id,
        workspacePath: resolved.workspace.path,
        beforeB64: beforeBuf === null ? null : beforeBuf.toString('base64'),
        createdAt: this.now(),
      })
      return {
        verdict: 'needs-confirm',
        relPath,
        mode: 'overwrite',
        planId,
        diff,
        bytes: byteLength(content),
      }
    }
    // allow: create — journal first, write second, roll the journal back
    // if the write itself fails.
    const journal = this.journalFor(resolved.workspace.path)
    const rec = await journal.record({ relPath, before: null, after: content })
    try {
      const written = await atomicWriteFile(abs, content)
      return { verdict: 'allow', relPath, bytes: written.bytes, journalId: rec.id }
    } catch (err: unknown) {
      await journal.undo(rec.id).catch(() => {})
      throw err
    }
  }

  private remember(pending: PendingWrite): void {
    while (this.pending.size >= this.maxPending) {
      const oldest = this.pending.keys().next().value
      if (oldest === undefined) break
      this.pending.delete(oldest)
    }
    this.pending.set(pending.planId, pending)
  }

  /** Apply a previously planned overwrite (the drawer's Confirm button). */
  async confirm(planId: string): Promise<ConfirmOutcome> {
    const entry = this.pending.get(planId)
    if (entry === undefined) {
      return { ok: false, reason: 'unknown or expired write plan' }
    }
    this.pending.delete(planId)
    if (this.now() - entry.createdAt > this.ttlMs) {
      return { ok: false, reason: 'unknown or expired write plan' }
    }
    const journal = this.journalFor(entry.workspacePath)
    const rec = await journal.record({
      relPath: entry.plan.relPath,
      before: entry.beforeB64 === null ? null : { data: entry.beforeB64, encoding: 'base64' },
      after: entry.plan.after,
    })
    try {
      const written = await atomicWriteFile(entry.abs, entry.plan.after)
      return {
        ok: true,
        relPath: entry.plan.relPath,
        bytes: written.bytes,
        journalId: rec.id,
      }
    } catch (err: unknown) {
      await journal.undo(rec.id).catch(() => {})
      throw err
    }
  }

  /**
   * Undo a journaled write in a workspace ("Undo restores bytes exactly"):
   * previous bytes are restored from the base64 snapshot, created files
   * are removed.
   */
  async undo(workspaceSelector: string, journalId: string): Promise<PipelineUndoOutcome> {
    const resolved: GuardResult = await this.guard.resolve(workspaceSelector, '', 'dir')
    if (!resolved.ok) return { ok: false, reason: resolved.detail }
    const journal = this.journalFor(resolved.workspace.path)
    try {
      const out = await journal.undo(journalId)
      return { ok: true, relPath: out.relPath, restored: out.restored }
    } catch (err: unknown) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
  }
}
