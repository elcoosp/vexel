/**
 * M34 (milestones/M34.md) — selection and list-assembly math.
 *
 * The single source of the selectable order (the machine's selection model
 * indexes into the same list the view renders) and the recents hygiene.
 */
import type { PaletteState, RecentEntry } from './state.ts'
import { searchItems } from './search.ts'
import type { BrowseEntry } from '../palette-ui.ts'

/** The live selectable row count — the single source shared with machine.ts. */
export function selectableCount(s: PaletteState): number {
  if (s.mode === 'refs') return s.refs.length
  if (s.mode === 'skills') return s.filteredSkills.length + s.remoteSkills.length
  if (s.search) return searchItems(s).length
  return fileItems(s).length
}

/**
 * The unified files list: recents at the root (query-filtered, deduped
 * against the browse rows) followed by the browse entries. Parity with the
 * closure's getActiveRecentEntries + visibleFileItems assembly.
 */
export function fileItems(s: PaletteState): Array<RecentEntry | BrowseEntry> {
  const q = s.query.toLowerCase().trim()
  const recents = s.dir || s.recents.length === 0 ? [] : recentMatches(s.recents, q)
  const recentPaths = new Set(recents.map((r) => r.relPath))
  const dirItems = s.dir ? s.browse : s.browse.filter((e) => !recentPaths.has(e.relPath))
  if (s.zeroServerFs) {
    const known = new Set(s.browse.map((b) => b.relPath))
    return [...recents.filter((r) => known.has(r.relPath)), ...dirItems]
  }
  return [...recents, ...dirItems]
}

function recentMatches(recents: RecentEntry[], q: string): RecentEntry[] {
  if (!q) return recents
  return recents.filter(
    (r) => r.name.toLowerCase().includes(q) || r.relPath.toLowerCase().includes(q)
  )
}

export function parentOf(dir: string): string {
  const idx = dir.lastIndexOf('/')
  return idx === -1 ? '' : dir.slice(0, idx)
}

export function dedupeRecents(recents: RecentEntry[]): RecentEntry[] {
  const seen = new Set<string>()
  const out: RecentEntry[] = []
  for (const r of recents) {
    if (!r.relPath || r.name === '.. (Parent folder)' || seen.has(r.relPath)) continue
    seen.add(r.relPath)
    out.push({ name: r.name, relPath: r.relPath, isDir: r.isDir })
  }
  return out
}
