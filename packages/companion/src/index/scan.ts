/**
 * M71 (milestones/M71.md) — the bounded workspace scanner.
 *
 * The initial index and the rebuild need the workspace's file list. The
 * scan walks the tree with the M70 ignore integration (ignored dir names,
 * the shared deny globs, `.vexel/**`) and a hard entry cap so a huge tree
 * answers "capped" instead of eating memory — the same discipline the
 * watcher's polling fallback uses. Paths are POSIX-normalized and sorted.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { compileGitignore, isIgnoredDirName, type GitignoreMatcher } from '@vexel/core'

export interface ScannedFile {
  relPath: string
  sizeBytes: number
}

export interface ScanOptions {
  /** Hard cap on reported files; the scan stops at the cap (default 100k). */
  maxFiles?: number
  /** Extra deny globs merged over the internal infrastructure set. */
  denyGlobs?: readonly string[]
}

const INTERNAL_INFRA_GLOBS: readonly string[] = ['.vexel/**', '**/.vexel/**']
const DEFAULT_MAX_FILES = 100_000

export function scanMatcher(denyGlobs?: readonly string[]): GitignoreMatcher {
  return compileGitignore([...INTERNAL_INFRA_GLOBS, ...(denyGlobs ?? [])])
}

/** Walk the workspace root (bounded) and return the indexable files. */
export function scanWorkspace(wsRoot: string, opts: ScanOptions = {}): ScannedFile[] {
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES
  const matcher = scanMatcher(opts.denyGlobs)
  const out: ScannedFile[] = []
  let capped = false

  const walk = (dir: string, rel: string): void => {
    if (capped) return
    let entries: fsSync.Dirent[]
    try {
      entries = fsSync.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) {
        capped = true
        return
      }
      const relPath = rel === '' ? entry.name : rel + '/' + entry.name
      if (entry.isDirectory()) {
        if (isIgnoredDirName(entry.name)) continue
        walk(path.join(dir, entry.name), relPath)
        continue
      }
      if (entry.isFile() && !matcher.matches(relPath, false)) {
        try {
          const st = fsSync.statSync(path.join(dir, entry.name))
          out.push({ relPath, sizeBytes: st.size })
        } catch {
          // Vanished mid-scan: the next scan (or the watcher) catches up.
        }
      }
    }
  }

  walk(wsRoot, '')
  out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  return out
}
