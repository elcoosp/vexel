/**
 * M34 (milestones/M34.md) — the palette state contract.
 *
 * The state/event/effect vocabulary of the headless palette machine, kept in
 * one reviewable module: modes `skills|refs|files` (the closure's MenuMode;
 * the plan's `commands` surface lives in the header actions, not a mode —
 * see the PR body) crossed with status `loading|ready|error`, the closed
 * state (`open:false`), and the data effects a runner executes. Pure types
 * and defaults only — the reducer lives in machine.ts.
 */
import type { CatalogData } from '@vexel/protocol'
import type { BrowseEntry, MenuMode, RefRow, RemoteSkill, SkillItem } from '../palette-ui.ts'
import type { PalettePreview } from './preview.ts'

/** Mirrors palette-files.RecentFileEntry (kept local so the machine stays
 * free of the storage facade at import time — benches import this chain). */
export interface RecentFileEntry {
  name: string
  relPath: string
  isDir: boolean
}

/** Closure-parity recents cap (palette-files.RECENT_FILES_MAX). */
export const RECENT_FILES_MAX = 5

export type PaletteMode = MenuMode
export type PaletteStatus = 'loading' | 'ready' | 'error'

/** M72: the wire answer of the one code-search engine (all three groups). */
export type PaletteSearchResult = CatalogData<'search.code'>

export type SearchQueryParse =
  | { kind: 'browse' }
  // M107: the third provider prefix (`semantic:`) rides the same parse —
  // the machine and the epoch-tagged source treat it like the other two.
  | { kind: 'search'; mode: 'text' | 'symbol' | 'semantic'; term: string }

export interface RecentEntry extends RecentFileEntry {}

export interface PaletteState {
  open: boolean
  mode: PaletteMode
  query: string
  /** Inline-trigger text length (0 = dock/toolbar open — nothing to strip). */
  tokenLen: number
  status: PaletteStatus
  errorMessage: string | null
  skills: SkillItem[]
  filteredSkills: SkillItem[]
  remoteSkills: RemoteSkill[]
  remoteSearching: boolean
  activeSkill: SkillItem | null
  refs: RefRow[]
  browse: BrowseEntry[]
  dir: string
  rootLabel: string
  zeroServerFs: boolean
  recents: RecentEntry[]
  selectedIndex: number
  /** M35 multi-select ledger (ordered relPaths). Empty until multi-select. */
  selectedPaths: string[]
  /** M35 preview pane model for the selected file (null when hidden). */
  preview: PalettePreview | null
  installing: string[]
  removing: string[]
  confirmDeleteId: string | null
  /** M72: the live code-search answer for the `@search:`/`@symbol:` providers. */
  search: PaletteSearchResult | null
  /** M72: true between a search dispatch and its epoch-verified answer. */
  searching: boolean
}

export type PaletteEvent =
  | { type: 'open'; mode: PaletteMode; query?: string; tokenLen?: number }
  | { type: 'close' }
  | { type: 'escape' }
  | { type: 'modeRequested'; mode: PaletteMode; query?: string }
  | { type: 'queryChanged'; query: string }
  | { type: 'triggerChanged'; tokenLen: number }
  | { type: 'moveSelection'; delta: number }
  | { type: 'setSelection'; index: number }
  | { type: 'activate'; index?: number; meta?: boolean }
  | { type: 'toggleMulti'; index: number }
  | { type: 'attachSelected'; pack: boolean }
  | { type: 'refOpened'; skill: SkillItem }
  | { type: 'dirNavigated'; dir: string }
  | { type: 'skillsLoaded'; skills: SkillItem[] }
  | { type: 'skillsErrored'; message: string }
  | { type: 'remoteResults'; skills: RemoteSkill[] }
  | { type: 'remoteSettled' }
  | {
      type: 'browseLoaded'
      dir: string
      rootLabel: string
      zeroServer: boolean
      entries: BrowseEntry[]
    }
  | { type: 'browseErrored'; message: string }
  | { type: 'recentsChanged'; recents: RecentEntry[] }
  | { type: 'installSettled'; key: string; ok: boolean }
  | { type: 'removeConfirmRequested'; id: string }
  | { type: 'removeStarted'; id: string }
  | { type: 'removeSettled'; id: string; ok: boolean }
  | { type: 'retryRequested' }
  | { type: 'clearRecentsRequested' }
  | { type: 'folderPickRequested' }
  | { type: 'pairBridgeRequested' }
  | {
      type: 'previewFileLoad'
      relPath: string
      content: string
      findings: PalettePreview['findings']
    }
  | { type: 'searchLoaded'; result: PaletteSearchResult }
  | { type: 'searchErrored'; message: string }

export type PaletteEffect =
  | { kind: 'loadSkills' }
  | { kind: 'searchRemote'; query: string }
  | { kind: 'browseDir'; dir: string; query: string }
  | {
      kind: 'insertInline'
      content: string
      fileName: string
      charsToStrip: number
      /** Where the payload came from — the runner localizes the toast. */
      label: { key: 'skill-added'; name: string } | { key: 'ref-added'; relPath: string }
    }
  | { kind: 'readSkill'; skillId: string; full: boolean; charsToStrip: number }
  // M128: the knowledge row's lazy attach — one `knowledge.attach` fetch,
  // then the same inline insert the readSkill effect answers with.
  | { kind: 'readKnowledge'; relPath: string; charsToStrip: number }
  | { kind: 'reviewSkill'; skillId: string }
  | { kind: 'readRef'; skillId: string; skillName: string; refPath: string; charsToStrip: number }
  | { kind: 'installSkill'; repo: string; name: string }
  | { kind: 'removeSkill'; id: string; dir: string }
  | { kind: 'readFile'; entry: BrowseEntry; charsToStrip: number }
  | { kind: 'packFolder'; entry: BrowseEntry; charsToStrip: number }
  | { kind: 'packGitDiff'; dir: string; charsToStrip: number }
  | { kind: 'recordRecent'; entry: RecentEntry }
  | { kind: 'clearRecents' }
  | { kind: 'closePanel' }
  | { kind: 'requestFolderPick' }
  | { kind: 'requestBridgePairing' }
  | { kind: 'previewFile'; relPath: string }
  | { kind: 'attachFiles'; entries: BrowseEntry[]; pack: boolean; charsToStrip: number }
  | { kind: 'searchCode'; mode: 'text' | 'symbol' | 'semantic'; term: string; dir: string }
  | {
      kind: 'attachMatches'
      matches: PaletteSearchResult['matches']
      query: string
      truncated: boolean
      charsToStrip: number
    }

export interface PaletteTimers {
  set(fn: () => void, ms: number): number
  clear(id: number): void
}

/** Closure-parity debounces: remote search, browse, uninstall confirm. */
export const REMOTE_SEARCH_DEBOUNCE_MS = 380
export const BROWSE_DEBOUNCE_MS = 90
export const REMOVE_CONFIRM_MS = 3000

export const windowTimers: PaletteTimers = {
  set: (fn, ms) => (typeof window === 'undefined' ? 0 : window.setTimeout(fn, ms)),
  clear: (id) => {
    if (typeof window !== 'undefined') window.clearTimeout(id)
  },
}

/** Parity with the closure's applyFilter: name or description contains q. */
export function filterSkills(skills: SkillItem[], q: string): SkillItem[] {
  const query = q.toLowerCase().trim()
  if (!query) return skills
  return skills.filter(
    (s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query)
  )
}

export function filterRefs(refs: RefRow[], q: string): RefRow[] {
  const query = q.toLowerCase().trim()
  if (!query) return refs
  return refs.filter((r) => r.relPath.toLowerCase().includes(query))
}

export const emptyPaletteState: PaletteState = {
  open: false,
  mode: 'skills',
  query: '',
  tokenLen: 0,
  status: 'loading',
  errorMessage: null,
  skills: [],
  filteredSkills: [],
  remoteSkills: [],
  remoteSearching: false,
  activeSkill: null,
  refs: [],
  browse: [],
  dir: '',
  rootLabel: '~',
  zeroServerFs: false,
  recents: [],
  selectedIndex: 0,
  selectedPaths: [],
  installing: [],
  removing: [],
  confirmDeleteId: null,
  preview: null,
  search: null,
  searching: false,
}
