/**
 * M34 (milestones/M34.md) — the pure palette row model.
 *
 * "View: palette-ui on primitives; virtualized list for > 200 items."
 *
 * `buildRows` derives the renderable row descriptors from the machine state:
 * the view renders descriptors (and localizes labels), keyboard/pointer
 * selection indexes into the same item order (machine.ts `selectableCount`
 * shares the assembly), and `computeWindow` caps rendered rows above 200
 * items — the closure rendered every row unconditionally and PAT-07 noted
 * the long-list cost.
 */
import type { PaletteState } from './state.ts'
import { fileItems } from './selection.ts'
import { searchItems } from './search.ts'
import type { BrowseEntry, RemoteSkill } from '../palette-ui.ts'
import { formatChars } from '../palette-ui.ts'

export type PaletteRowSection =
  | 'recent'
  | 'browse'
  | 'local'
  | 'remote'
  | 'refs'
  | 'search-files'
  | 'search-symbols'
  | 'search-matches'

export interface PaletteRowSection_ {
  kind: 'section'
  id: 'recent' | 'browse' | 'remote' | 'search-files' | 'search-symbols' | 'search-matches'
  clearable?: boolean
  searching?: boolean
}

export interface PaletteRowItem {
  kind: 'item'
  /** Stable key: relPath, skill id, or remote repo/name. */
  id: string
  /** Selectable index — shared with the machine's selection model. */
  index: number
  title: string
  sub?: string
  /** Semantic (localized by the view) hint for special rows. */
  subKey?: 'git-diff-hint'
  badge?: string
  badgeParts?: {
    repo?: string
    refCount?: number
    chars?: number
    installs?: string | number
    /** M90: the publisher-verified badge (palette remote rows). */
    verified?: boolean
  }
  icon: 'skill' | 'remote-skill' | 'file' | 'dir' | 'git-diff' | 'ref'
  isDir: boolean
  action?:
    | 'pack'
    | 'pack-git-diff'
    | 'install'
    | 'installing'
    | 'review'
    | 'uninstall'
    | 'uninstall-confirm'
    | 'removing'
  selected: boolean
  /** M35 multi-select ledger state (Space toggle). */
  checked?: boolean
  /** M36: fuzzy highlight ranges on `title` (half-open, ordered). */
  ranges?: Array<{ start: number; end: number }>
  section: PaletteRowSection
}

export type PaletteRow = PaletteRowSection_ | PaletteRowItem

export function isItem(row: PaletteRow): row is PaletteRowItem {
  return row.kind === 'item'
}

export function buildRows(s: PaletteState): PaletteRow[] {
  if (s.mode === 'refs') return buildRefRows(s)
  if (s.mode === 'skills') return buildSkillRows(s)
  return buildFileRows(s)
}

function buildRefRows(s: PaletteState): PaletteRow[] {
  const rows: PaletteRow[] = []
  let itemIndex = 0
  for (const ref of s.refs) {
    const index = itemIndex++
    rows.push({
      kind: 'item',
      id: ref.relPath,
      index,
      title: ref.relPath,
      badge: formatChars(ref.length ?? 0),
      icon: 'ref',
      isDir: false,
      selected: index === s.selectedIndex,
      section: 'refs',
    })
  }
  return rows
}

function buildSkillRows(s: PaletteState): PaletteRow[] {
  const rows: PaletteRow[] = []
  let itemIndex = 0
  for (const skill of s.filteredSkills) {
    const index = itemIndex++
    rows.push({
      kind: 'item',
      id: skill.id,
      index,
      title: skill.name,
      badgeParts: {
        repo: skill.sourceRepo,
        refCount: skill.refCount,
        chars: skill.smartLength,
      },
      icon: 'skill',
      isDir: false,
      action: skill.quarantined
        ? 'review'
        : skill.isBuiltin
          ? undefined
          : s.removing.includes(skill.id)
            ? 'removing'
            : s.confirmDeleteId === skill.id
              ? 'uninstall-confirm'
              : 'uninstall',
      badge: skill.quarantined ? 'quarantine' : undefined,
      selected: index === s.selectedIndex,
      section: 'local',
    })
  }
  if (s.remoteSkills.length > 0 || s.remoteSearching) {
    rows.push({
      kind: 'section',
      id: 'remote',
      searching: s.remoteSearching && s.remoteSkills.length === 0,
    })
    for (const remote of s.remoteSkills) {
      const index = itemIndex++
      rows.push(remoteRow(remote, index, s))
    }
  }
  return rows
}

function remoteRow(remote: RemoteSkill, index: number, s: PaletteState): PaletteRowItem {
  return {
    kind: 'item',
    id: remote.repo + '/' + remote.name,
    index,
    title: remote.name,
    badgeParts: {
      repo: remote.repo,
      installs: remote.installs,
      verified: remote.verification === 'verified',
    },
    icon: 'remote-skill',
    isDir: false,
    action: s.installing.includes(remote.repo + '/' + remote.name) ? 'installing' : 'install',
    selected: index === s.selectedIndex,
    section: 'remote',
  }
}

function buildFileRows(s: PaletteState): PaletteRow[] {
  if (s.search) return buildSearchRows(s)
  const rows: PaletteRow[] = []
  const items = fileItems(s)
  // fileItems puts recents first at the root; the section split re-derives it.
  const recentsVisible = s.dir === '' && recentCount(s) > 0
  let browseStarted = false
  let itemIndex = 0
  for (const entry of items) {
    const isRecent = recentsVisible && isRecentEntry(s, entry)
    if (isRecent && itemIndex === 0) {
      rows.push({ kind: 'section', id: 'recent', clearable: true })
    }
    if (!isRecent && !browseStarted && recentsVisible) {
      rows.push({ kind: 'section', id: 'browse' })
      browseStarted = true
    }
    rows.push(fileRow(entry as BrowseEntry, itemIndex++, s, isRecent ? 'recent' : 'browse'))
  }
  return rows
}

function recentCount(s: PaletteState): number {
  return fileItems(s).filter((e) => isRecentEntry(s, e)).length
}

function isRecentEntry(s: PaletteState, entry: RecentLike): boolean {
  return s.recents.some((r) => r.relPath === (entry as BrowseEntry).relPath)
}

type RecentLike = { name: string; relPath: string; isDir: boolean }

function fileRow(
  entry: BrowseEntry,
  index: number,
  s: PaletteState,
  section: PaletteRowSection
): PaletteRowItem {
  const isGitDiff = entry.relPath === '__git_diff__'
  const isParent = entry.name === '.. (Parent folder)'
  return {
    kind: 'item',
    id: entry.relPath,
    index,
    title: entry.name,
    sub: s.query.trim() && !isGitDiff && !isParent ? entry.relPath : undefined,
    subKey: isGitDiff ? 'git-diff-hint' : undefined,
    badge: isGitDiff ? 'Git' : undefined,
    badgeParts: undefined,
    icon: isGitDiff ? 'git-diff' : entry.isDir ? 'dir' : 'file',
    isDir: entry.isDir || isGitDiff,
    action: isGitDiff ? 'pack-git-diff' : entry.isDir && !isParent ? 'pack' : undefined,
    selected: index === s.selectedIndex,
    checked: s.selectedPaths.includes(entry.relPath),
    // M36: highlight ranges from the fuzzy engine (name-relative).
    ranges: entry.ranges,
    section,
  }
}

/**
 * M72: the three result groups (files, symbols, matches) render as
 * sections over the files mode when a search answer is live.
 */
function buildSearchRows(s: PaletteState): PaletteRow[] {
  const rows: PaletteRow[] = []
  let itemIndex = 0
  const search = s.search!
  if (search.files.length > 0) {
    rows.push({ kind: 'section', id: 'search-files' })
    for (const item of searchItems(s)) {
      if (item.kind !== 'file') break
      rows.push(fileRow(item.entry, itemIndex++, s, 'search-files'))
    }
  }
  if (search.symbols.length > 0) {
    rows.push({ kind: 'section', id: 'search-symbols' })
    for (const item of searchItems(s)) {
      if (item.kind !== 'symbol') continue
      const sym = search.symbols[item.index]!
      rows.push({
        kind: 'item',
        id: 'sym:' + sym.relPath + ':' + sym.line + ':' + sym.name,
        index: itemIndex++,
        title: sym.name,
        sub: sym.relPath + ' (L' + sym.line + ')',
        badge: sym.kind,
        icon: 'file',
        isDir: false,
        selected: itemIndex - 1 === s.selectedIndex,
        section: 'search-symbols',
      })
    }
  }
  if (search.matches.length > 0 || search.truncated) {
    rows.push({ kind: 'section', id: 'search-matches' })
    for (const item of searchItems(s)) {
      if (item.kind !== 'match') continue
      const match = search.matches[item.index]!
      rows.push({
        kind: 'item',
        id: 'match:' + match.relPath + ':' + match.line,
        index: itemIndex++,
        title: match.relPath + ' (L' + match.line + '-L' + match.endLine + ')',
        // M107: a semantic match leads with its hybrid explanation (the
        // "why" — per-source ranks + the best chunk); the raw snippet's
        // first line stays the subtitle for plain text/symbol matches.
        sub: match.explanation ?? match.snippet.split('\n')[0]?.trim().slice(0, 120),
        badge: match.chunk?.kind ?? undefined,
        icon: 'file',
        isDir: false,
        selected: itemIndex - 1 === s.selectedIndex,
        section: 'search-matches',
      })
    }
  }
  return rows
}

/** Virtualization threshold (M34: "virtualized list for > 200 items"). */
const WINDOW_THRESHOLD = 200
const WINDOW_OVERSCAN = 8

export interface WindowSpec {
  viewport: number
  scrollTop: number
  rowHeight: number
}

export interface WindowResult {
  start: number
  end: number
  padTop: number
  padBottom: number
}

/**
 * Uniform-height windowing above the threshold (rows carry variable content,
 * but the palette rows fit one 44 px band; the absolute highlight uses the
 * rendered rows' real offsets, so small drift only affects the overscan).
 */
export function computeWindow(rows: PaletteRow[], spec: WindowSpec): WindowResult {
  if (rows.length <= WINDOW_THRESHOLD) {
    return { start: 0, end: rows.length, padTop: 0, padBottom: 0 }
  }
  const rowHeight = Math.max(1, spec.rowHeight)
  const start = Math.max(0, Math.floor(spec.scrollTop / rowHeight) - WINDOW_OVERSCAN)
  const visible = Math.ceil(spec.viewport / rowHeight) + WINDOW_OVERSCAN * 2
  const end = Math.min(rows.length, start + visible)
  return {
    start,
    end,
    padTop: start * rowHeight,
    padBottom: (rows.length - end) * rowHeight,
  }
}
