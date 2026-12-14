/**
 * M34 (milestones/M34.md) — activation semantics (Enter / click on a row).
 *
 * The machine's `activate` transition: refs inject or lazy fetch, skills
 * inject / lazy read / review-gate / remote install, files read / navigate /
 * pack — including the closure-parity effect ORDERING (close before inject,
 * recent before read) and the charsToStrip handshake. Mutates the passed
 * state object exactly as the reducer does.
 */
import type { BrowseEntry } from '../palette-ui.ts'
import { knowledgeRowPath } from '../knowledge.ts'
import { RECENT_FILES_MAX } from './state.ts'
import type { PaletteEffect, PaletteState, RecentEntry } from './state.ts'
import { fileItems } from './selection.ts'
import { activateSearchEntry } from './search.ts'

export function activateEntry(s: PaletteState, idx: number, meta: boolean): PaletteEffect[] {
  const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
  if (s.mode === 'refs') {
    const ref = s.refs[idx]
    if (!ref) return []
    const skillName = s.activeSkill?.name ?? ''
    const skillId = s.activeSkill?.id ?? ''
    s.open = false
    s.tokenLen = 0
    s.selectedIndex = 0
    if (typeof ref.content === 'string') {
      const header = '## Reference (' + skillName + ') : ' + ref.relPath + '\n\n'
      return [
        { kind: 'closePanel' },
        {
          kind: 'insertInline',
          content: header + ref.content,
          fileName: ref.relPath.split('/').join('-'),
          charsToStrip,
          label: { key: 'ref-added', relPath: ref.relPath },
        },
      ]
    }
    return [
      { kind: 'closePanel' },
      { kind: 'readRef', skillId, skillName, refPath: ref.relPath, charsToStrip },
    ]
  }
  if (s.mode === 'skills') {
    if (idx >= s.filteredSkills.length) {
      const remote = s.remoteSkills[idx - s.filteredSkills.length]
      if (!remote) return []
      const key = remote.repo + '/' + remote.name
      if (s.installing.includes(key)) return []
      s.installing = [...s.installing, key]
      return [{ kind: 'installSkill', repo: remote.repo, name: remote.name }]
    }
    const skill = s.filteredSkills[idx]
    if (!skill) return []
    s.open = false
    s.tokenLen = 0
    s.selectedIndex = 0
    if (skill.quarantined) {
      // M23: an unreviewed skill cannot inject — the runner opens the
      // review dialog (fetching the on-demand review payload first).
      return [{ kind: 'closePanel' }, { kind: 'reviewSkill', skillId: skill.id }]
    }
    // M128: knowledge rows attach lazily — one `knowledge.attach` fetch
    // of the document's leading chunks (the provenance blocks), inserted
    // verbatim by the same Inserter seam.
    const knowledgePath = knowledgeRowPath(skill.id)
    if (knowledgePath !== null) {
      return [
        { kind: 'closePanel' },
        { kind: 'readKnowledge', relPath: knowledgePath, charsToStrip },
      ]
    }
    if (typeof skill.smartContent === 'string') {
      const payload = meta ? (skill.fullContent ?? skill.smartContent) : skill.smartContent
      return [
        { kind: 'closePanel' },
        {
          kind: 'insertInline',
          content: payload,
          fileName: skill.id + '.md',
          charsToStrip,
          label: { key: 'skill-added', name: skill.name },
        },
      ]
    }
    // M24: lazy content — one skill fetched on demand.
    return [
      { kind: 'closePanel' },
      { kind: 'readSkill', skillId: skill.id, full: meta, charsToStrip },
    ]
  }
  // Files mode: the unified list decides; an active search result set
  // replaces it (M72 provider rows).
  if (s.search) return activateSearchEntry(s, idx)
  const entry = fileItems(s)[idx]
  if (!entry) return []
  if ((entry as BrowseEntry).relPath === '__git_diff__') {
    s.open = false
    s.tokenLen = 0
    s.selectedIndex = 0
    return [{ kind: 'closePanel' }, { kind: 'packGitDiff', dir: s.dir, charsToStrip }]
  }
  const recent: RecentEntry = {
    name: entry.name,
    relPath: (entry as BrowseEntry).relPath,
    isDir: (entry as BrowseEntry).isDir,
  }
  // Parity: the '.. (Parent folder)' row and empty relPaths never persist.
  if (recent.relPath && recent.name !== '.. (Parent folder)') {
    s.recents = [recent, ...s.recents.filter((x) => x.relPath !== recent.relPath)].slice(
      0,
      RECENT_FILES_MAX
    )
  }
  if (recent.isDir) {
    s.dir = recent.relPath
    s.query = ''
    s.selectedIndex = 0
    s.status = 'loading'
    s.errorMessage = null
    return [
      { kind: 'recordRecent', entry: recent },
      { kind: 'browseDir', dir: recent.relPath, query: '' },
    ]
  }
  s.open = false
  s.tokenLen = 0
  s.selectedIndex = 0
  return [
    { kind: 'recordRecent', entry: recent },
    { kind: 'closePanel' },
    { kind: 'readFile', entry: entry as BrowseEntry, charsToStrip },
  ]
}

/**
 * M35 multi-select: Space toggles a files row into the ordered ledger
 * (dirs, the parent row and the git-diff row never join).
 */
export function toggleMultiEntry(s: PaletteState, index: number): void {
  if (!s.open || s.mode !== 'files') return
  const entry = fileItems(s)[index]
  const relPath = entry && !entry.isDir ? (entry as BrowseEntry).relPath : null
  if (!relPath || relPath === '__git_diff__' || relPath === '.. (Parent folder)') return
  if (s.selectedPaths.includes(relPath)) {
    s.selectedPaths = s.selectedPaths.filter((p) => p !== relPath)
  } else {
    s.selectedPaths = [...s.selectedPaths, relPath]
  }
}

/**
 * M35 multi-select attach (keyboard only): Enter attaches the ledger as
 * separate files, Shift+Enter as ONE pack; an empty ledger falls back to
 * the single-row activate behavior.
 */
export function attachSelectedEntry(s: PaletteState, pack: boolean): PaletteEffect[] {
  if (!s.open || s.mode !== 'files') return []
  if (s.selectedPaths.length === 0) {
    return activateEntry(s, s.selectedIndex, false)
  }
  const byPath = new Map(fileItems(s).map((e) => [(e as BrowseEntry).relPath, e as BrowseEntry]))
  const entries = s.selectedPaths
    .map((p) => byPath.get(p))
    .filter((e): e is BrowseEntry => !!e && !e.isDir)
  if (entries.length === 0) return []
  const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
  s.open = false
  s.tokenLen = 0
  s.selectedIndex = 0
  s.selectedPaths = []
  s.preview = null
  return [{ kind: 'closePanel' }, { kind: 'attachFiles', entries, pack, charsToStrip }]
}
