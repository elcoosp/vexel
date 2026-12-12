/**
 * M34 (milestones/M34.md) — the headless palette state machine (reducer):
 * "Define `PaletteMachine` states, events and effects; sources as async
 * providers with cancellation." The closure reduces to this pure reducer
 * plus data effects; the runner executes them with provider-side epoch
 * cancellation. Timers are injectable; characterization: palette-machine.
 */
import {
  BROWSE_DEBOUNCE_MS,
  RECENT_FILES_MAX,
  REMOTE_SEARCH_DEBOUNCE_MS,
  REMOVE_CONFIRM_MS,
  emptyPaletteState,
  filterRefs,
  filterSkills,
  windowTimers,
  type PaletteEffect,
  type PaletteEvent,
  type PaletteMode,
  type PaletteState,
  type PaletteTimers,
  type RecentEntry,
} from './state.ts'

export type {
  PaletteEffect,
  PaletteEvent,
  PaletteMode,
  PaletteState,
  PaletteStatus,
  PaletteTimers,
  RecentEntry,
} from './state.ts'
export { filterRefs, filterSkills } from './state.ts'
export { fileItems, selectableCount } from './selection.ts'
import { dedupeRecents, fileItems, parentOf, selectableCount } from './selection.ts'
import { buildPreview } from './preview.ts'
import { attachSelectedEntry, toggleMultiEntry } from './activate.ts'
import { clearSearch, handleSearchEvent, parseSearchQuery } from './search.ts'
import { activateEntry } from './activate.ts'
import type { BrowseEntry } from '../palette-ui.ts'

export interface PaletteMachineDeps {
  timers?: PaletteTimers
  initialRecents?: RecentEntry[]
  /** Timer-fired effects land here (dispatch-time ones are also mirrored). */
  onEffects?: (effects: PaletteEffect[]) => void
}

export interface PaletteMachine {
  getState(): PaletteState
  dispatch(event: PaletteEvent): PaletteEffect[]
}

export function createPaletteMachine(deps: PaletteMachineDeps = {}): PaletteMachine {
  const timers = deps.timers ?? windowTimers
  const emit = (effects: PaletteEffect[]): void => {
    if (effects.length > 0) deps.onEffects?.(effects)
  }
  let s: PaletteState = {
    ...emptyPaletteState,
    recents: (deps.initialRecents ?? []).slice(0, RECENT_FILES_MAX),
  }
  let remoteTimer: number | undefined
  let browseTimer: number | undefined
  let searchTimer: number | undefined
  let confirmTimer: number | undefined
  let previewTimer: number | undefined

  const clampSelection = (): void => {
    const count = selectableCount(s)
    s.selectedIndex = Math.max(0, Math.min(s.selectedIndex, Math.max(0, count - 1)))
  }
  const refreshSkills = (): void => {
    s.filteredSkills = filterSkills(s.skills, s.query)
    clampSelection()
  }

  function switchMode(mode: PaletteMode, query: string): PaletteEffect[] {
    s.mode = mode
    s.activeSkill = null
    s.refs = []
    s.query = query
    s.selectedIndex = 0
    s.selectedPaths = []
    if (mode === 'skills') {
      if (s.skills.length === 0) {
        s.status = 'loading'
        s.errorMessage = null
        return [{ kind: 'loadSkills' }]
      }
      s.status = 'ready'
      refreshSkills()
      return []
    }
    if (mode === 'refs') {
      s.status = 'ready'
      return []
    }
    s.status = 'loading'
    s.errorMessage = null
    return [{ kind: 'browseDir', dir: s.dir, query }]
  }
  function scheduleRemoteSearch(): PaletteEffect[] {
    if (remoteTimer !== undefined) timers.clear(remoteTimer)
    remoteTimer = undefined
    if (s.query.trim().length < 2) {
      s.remoteSearching = false
      s.remoteSkills = []
      return []
    }
    s.remoteSearching = true
    remoteTimer = timers.set(() => {
      remoteTimer = undefined
      emit([{ kind: 'searchRemote', query: s.query }])
    }, REMOTE_SEARCH_DEBOUNCE_MS)
    return []
  }
  function scheduleBrowse(): PaletteEffect[] {
    if (browseTimer !== undefined) timers.clear(browseTimer)
    browseTimer = undefined
    browseTimer = timers.set(
      () => {
        browseTimer = undefined
        emit([{ kind: 'browseDir', dir: s.dir, query: s.query }])
      },
      s.query.trim() ? BROWSE_DEBOUNCE_MS : 0
    )
    return []
  }
  function schedulePreview(): PaletteEffect[] {
    if (previewTimer !== undefined) timers.clear(previewTimer)
    previewTimer = undefined
    if (s.mode !== 'files' || !s.open) return []
    const entry = fileItems(s)[s.selectedIndex]
    if (!entry || entry.isDir || (entry as BrowseEntry).relPath === '__git_diff__') {
      s.preview = null
      return []
    }
    const relPath = (entry as BrowseEntry).relPath
    previewTimer = timers.set(() => {
      previewTimer = undefined
      emit([{ kind: 'previewFile', relPath }])
    }, 120)
    return []
  }
  function dispatch(event: PaletteEvent): PaletteEffect[] {
    const out: PaletteEffect[] = []
    switch (event.type) {
      case 'open': {
        s.open = true
        s.tokenLen = event.tokenLen ?? 0
        out.push(...switchMode(event.mode, event.query ?? ''))
        break
      }
      case 'close':
      case 'escape': {
        if (!s.open) return []
        s.open = false
        s.tokenLen = 0
        s.activeSkill = null
        s.query = ''
        s.selectedIndex = 0
        s.selectedPaths = []
        s.remoteSearching = false
        s.preview = null
        s.selectedPaths = []
        clearSearch(s)
        ;[previewTimer, remoteTimer, browseTimer, searchTimer].forEach((t) => {
          if (t !== undefined) timers.clear(t)
        })
        previewTimer = remoteTimer = browseTimer = searchTimer = undefined
        break
      }
      case 'modeRequested': {
        clearSearch(s)
        if (!s.open) break
        out.push(...switchMode(event.mode, event.query ?? s.query))
        break
      }
      case 'queryChanged': {
        if (!s.open) break
        s.query = event.query
        if (s.mode === 'skills') {
          s.selectedIndex = 0
          refreshSkills()
          out.push(...scheduleRemoteSearch())
        } else if (s.mode === 'refs') {
          s.refs = filterRefs(s.activeSkill?.refs ?? s.activeSkill?.refMeta ?? [], s.query)
          clampSelection()
        } else if (s.mode === 'files') {
          s.selectedIndex = 0
          // M72: search:/symbol: queries re-arm the debounce per keystroke.
          const parsed = parseSearchQuery(s.query)
          if (parsed.kind === 'search' && parsed.term.trim()) {
            if (searchTimer !== undefined) timers.clear(searchTimer)
            s.searching = true
            s.search = null
            const mode = parsed.mode
            const term = parsed.term
            searchTimer = timers.set(() => {
              searchTimer = undefined
              emit([{ kind: 'searchCode', mode, term, dir: s.dir }])
            }, BROWSE_DEBOUNCE_MS)
          } else {
            if (searchTimer !== undefined) timers.clear(searchTimer)
            searchTimer = undefined
            clearSearch(s)
            out.push(...scheduleBrowse())
          }
        }
        break
      }
      case 'triggerChanged': {
        if (!s.open) break
        s.tokenLen = event.tokenLen
        break
      }
      case 'moveSelection': {
        const count = selectableCount(s)
        if (!s.open || count === 0) break
        const delta = event.delta % count
        s.selectedIndex = (s.selectedIndex + delta + count) % count
        out.push(...schedulePreview())
        break
      }
      case 'setSelection': {
        if (!s.open) break
        s.selectedIndex = Math.max(0, event.index)
        clampSelection()
        out.push(...schedulePreview())
        break
      }
      case 'activate': {
        if (!s.open) break
        out.push(...activateEntry(s, event.index ?? s.selectedIndex, event.meta ?? false))
        break
      }
      case 'refOpened': {
        if (!s.open) break
        s.activeSkill = event.skill
        s.mode = 'refs'
        s.query = ''
        s.selectedIndex = 0
        s.refs = filterRefs(event.skill.refs ?? event.skill.refMeta ?? [], '')
        s.status = 'ready'
        break
      }
      case 'dirNavigated': {
        if (!s.open || s.mode !== 'files') break
        clearSearch(s)
        s.dir = event.dir
        s.query = ''
        s.selectedIndex = 0
        s.status = 'loading'
        s.errorMessage = null
        out.push({ kind: 'browseDir', dir: event.dir, query: '' })
        break
      }
      case 'skillsLoaded': {
        if (!s.open || s.mode === 'files') break
        s.skills = event.skills
        s.status = 'ready'
        s.errorMessage = null
        s.selectedIndex = 0
        refreshSkills()
        break
      }
      case 'skillsErrored': {
        if (!s.open) break
        s.status = 'error'
        s.errorMessage = event.message
        break
      }
      case 'remoteResults': {
        const localNames = new Set(s.skills.map((x) => x.name.toLowerCase()))
        s.remoteSkills = event.skills.filter((r) => r.repo && !localNames.has(r.name.toLowerCase()))
        s.remoteSearching = false
        clampSelection()
        break
      }
      case 'remoteSettled': {
        s.remoteSearching = false
        break
      }
      case 'browseLoaded': {
        if (!s.open || s.mode !== 'files') break
        s.zeroServerFs = event.zeroServer
        s.rootLabel = event.rootLabel
        s.dir = event.dir
        const entries = [...event.entries]
        // Parity: the synthetic parent row only for a non-root dir, empty query.
        if (!s.query.trim() && s.dir) {
          entries.unshift({ name: '.. (Parent folder)', relPath: parentOf(s.dir), isDir: true })
        }
        s.browse = entries
        s.status = 'ready'
        s.errorMessage = null
        s.selectedIndex = 0
        out.push(...schedulePreview())
        break
      }
      case 'browseErrored': {
        if (!s.open || s.mode !== 'files') break
        s.status = 'error'
        s.errorMessage = event.message
        break
      }
      case 'searchLoaded':
      case 'searchErrored':
        handleSearchEvent(s, event)
        break
      case 'recentsChanged': {
        s.recents = dedupeRecents(event.recents).slice(0, RECENT_FILES_MAX)
        break
      }
      case 'installSettled': {
        s.installing = s.installing.filter((k) => k !== event.key)
        if (event.ok) {
          s.remoteSkills = s.remoteSkills.filter((r) => r.repo + '/' + r.name !== event.key)
          if (s.open && s.mode === 'skills') out.push({ kind: 'loadSkills' })
        }
        break
      }
      case 'removeConfirmRequested': {
        s.confirmDeleteId = event.id
        if (confirmTimer !== undefined) timers.clear(confirmTimer)
        confirmTimer = timers.set(() => {
          confirmTimer = undefined
          if (s.confirmDeleteId === event.id) s.confirmDeleteId = null
        }, REMOVE_CONFIRM_MS)
        break
      }
      case 'removeStarted': {
        s.confirmDeleteId = null
        if (!s.removing.includes(event.id)) s.removing = [...s.removing, event.id]
        break
      }
      case 'removeSettled': {
        s.removing = s.removing.filter((id) => id !== event.id)
        if (event.ok) {
          s.skills = s.skills.filter((x) => x.id !== event.id)
          refreshSkills()
        }
        break
      }
      case 'toggleMulti':
        toggleMultiEntry(s, event.index)
        break
      case 'attachSelected':
        out.push(...attachSelectedEntry(s, event.pack))
        break
      case 'previewFileLoad': {
        if (!s.open) break
        s.preview = buildPreview(event.relPath, event.content, event.findings)
        break
      }
      case 'pairBridgeRequested': {
        out.push({ kind: 'requestBridgePairing' })
        break
      }
      case 'retryRequested': {
        if (!s.open) break
        if (s.mode === 'skills') {
          s.status = 'loading'
          s.errorMessage = null
          out.push({ kind: 'loadSkills' })
        } else if (s.mode === 'files') {
          s.status = 'loading'
          s.errorMessage = null
          out.push({ kind: 'browseDir', dir: s.dir, query: s.query })
        } else {
          s.status = 'ready'
          s.errorMessage = null
        }
        break
      }
      case 'clearRecentsRequested': {
        s.recents = []
        out.push({ kind: 'clearRecents' })
        break
      }
      case 'folderPickRequested': {
        out.push({ kind: 'requestFolderPick' })
        break
      }
    }
    emit(out)
    return out
  }
  return {
    getState: () => ({ ...s }),
    dispatch,
  }
}
