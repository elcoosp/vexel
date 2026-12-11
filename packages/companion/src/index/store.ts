/**
 * M71 (milestones/M71.md) — the daemon's per-workspace index store.
 *
 * "Incremental updates driven by the watcher" — the store owns one
 * `WorkspaceIndex` per workspace (opened lazily at
 * `<ws>/.vexel/index.sqlite3`, the M45 packs precedent keeps the data
 * local), and `applyChange` is the M70 watcher's feed: a watcher path
 * becomes one incremental update (content read from disk; a vanished file
 * removes its rows; binary files never enter the text index).
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { BINARY_EXT } from '@vexel/core'
import { WorkspaceIndex, type WorkspaceIndexOptions } from './workspace-index.ts'
import { scanWorkspace } from './scan.ts'
import type { WorkspaceRecord } from '@vexel/core'

export interface WorkspaceIndexStoreOptions {
  /** Overrides for the per-workspace index construction (tests). */
  indexOptions?: Partial<Pick<WorkspaceIndexOptions, 'maxFiles' | 'maxFileBytes'>>
}

export class WorkspaceIndexStore {
  private readonly indexes = new Map<string, WorkspaceIndex>()
  private readonly opts: WorkspaceIndexStoreOptions

  constructor(opts: WorkspaceIndexStoreOptions = {}) {
    this.opts = opts
  }

  /** Lazily open (and keep) the workspace's index. */
  open(ws: WorkspaceRecord): WorkspaceIndex {
    const existing = this.indexes.get(ws.id)
    if (existing) return existing
    const dbPath = path.join(ws.path, '.vexel', 'index.sqlite3')
    const idx = WorkspaceIndex.open({
      dbPath,
      ...(this.opts.indexOptions?.maxFiles !== undefined
        ? { maxFiles: this.opts.indexOptions.maxFiles }
        : {}),
      ...(this.opts.indexOptions?.maxFileBytes !== undefined
        ? { maxFileBytes: this.opts.indexOptions.maxFileBytes }
        : {}),
    })
    this.indexes.set(ws.id, idx)
    return idx
  }

  /** The M70 watcher feed: one path → one incremental update. */
  applyChange(ws: WorkspaceRecord, relPath: string): void {
    const normalized = relPath.replace(/\\/g, '/')
    const ext = path.extname(normalized).toLowerCase()
    if (BINARY_EXT.has(ext)) return // binary content never enters the text index
    const idx = this.open(ws)
    const abs = path.join(ws.path, normalized)
    let content: string | null = null
    try {
      content = fsSync.readFileSync(abs, 'utf8')
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') return // unreadable (permissions, EISDIR): skip
      content = null
    }
    try {
      idx.updateFile(normalized, content)
    } catch {
      // A failed incremental update must never kill the watcher feed; the
      // next rebuild (or the next change to the file) reconciles.
    }
  }

  /**
   * The initial index: bounded scan + one batched transaction. Answers the
   * update report the caller (daemon status, tests) can surface.
   */
  initialIndex(
    ws: WorkspaceRecord,
    denyGlobs?: readonly string[]
  ): {
    scanned: number
    changed: number
    skipped: number
    excluded: number
  } {
    const idx = this.open(ws)
    const scanned = scanWorkspace(ws.path, { denyGlobs })
    // Stream: one file's bytes in memory at a time — the 100k-tree build
    // never materializes the workspace.
    const entries = (function* (): Generator<{ relPath: string; content: string | null }> {
      for (const e of scanned) {
        yield { relPath: e.relPath, content: safeRead(path.join(ws.path, e.relPath)) }
      }
    })()
    const report = idx.updateFiles(entries)
    return { scanned: scanned.length, ...report }
  }

  /** List the workspace ids with a live index handle. */
  openIds(): string[] {
    return [...this.indexes.keys()]
  }

  close(): void {
    for (const idx of this.indexes.values()) {
      try {
        idx.close()
      } catch {
        // An already-closed index must not break the daemon shutdown.
      }
    }
    this.indexes.clear()
  }
}

function safeRead(absPath: string): string | null {
  try {
    return fsSync.readFileSync(absPath, 'utf8')
  } catch {
    return null // vanished mid-scan → the removal path
  }
}
