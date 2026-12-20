import { notifyLiveAttach } from './live-context.ts'
/**
 * M34 (milestones/M34.md) — the palette feature wrapper. "Delete the
 * closure; keep public `initCommandPalette` as feature wrapper." Composition
 * + DOM event translation only; triggers stay at this seam.
 */
import type { NotifyFn } from './notify.ts'
import { t } from '@lingui/core/macro'
import '../i18n'
import { getSettingsSnapshot } from '../settings/store.ts'
import { paletteWorkspaceCallbacks } from './palette/workspace-source.ts'
import { matchPaletteTrigger } from './palette-trigger.ts'
import { initRecentFilesCache, loadRecentFiles } from './palette-files.ts'
import { initSkillIndexCache } from './skill-cache.ts'
import { uploadAsTextFile } from './file-upload.ts'
import { markPaletteOpenSpan } from './palette-open-marks.ts'
import { createPaletteMachine, type PaletteEvent, type PaletteMachine } from './palette/machine.ts'
import { createInserter, type Inserter } from './palette/inserter.ts'
import { createPaletteEffects } from './palette/effects.ts'
import { createFuzzySources, syncPaletteOpen } from './palette/sources.ts'
import { createPaletteView, type PaletteView } from './palette/view.ts'
import { createPaletteDock, type PaletteDock } from './palette/dock.ts'
import { createChipLedger } from './palette/chips.ts'

import { createChipsBar } from './palette/chips-view.ts'
import {
  findVisibleInput,
  getTextBeforeCursor,
  removeTriggerChars,
  resolveEditable,
} from './palette/composer.ts'

export function initCommandPalette(notify: NotifyFn): () => void {
  const popHost = document.createElement('div')
  popHost.id = 'vexel-inline-menu-host'

  const machine: PaletteMachine = createPaletteMachine({
    initialRecents: loadRecentFiles(),
    onEffects: (effects) => {
      for (const effect of effects) effectsRunner.run(effect)
      render()
    },
  })
  void initRecentFilesCache().then(() => {
    machine.dispatch({ type: 'recentsChanged', recents: loadRecentFiles() })
  })
  // the last index before the bridge answers.
  initSkillIndexCache()

  const inserter: Inserter = createInserter({
    activeInput: () => activeInput,
    removeTriggerChars,
    uploadAsTextFile,
    pasteThreshold: getSettingsSnapshot().input.pasteThreshold,
    notify,
    clipboard: navigator.clipboard,
  })
  const { sources, fuzzy } = createFuzzySources()
  // editable region — composer-safe).
  const chipLedger = createChipLedger()
  const chipsBar = createChipsBar(chipLedger)
  const effectsRunner = createPaletteEffects({
    machine,
    sources,
    inserter,
    notify,
    fuzzy,
    onAttach: (chip) => {
      if (!activeInput) return
      chipLedger.add(activeInput, chip)
      chipsBar.setActiveComposer(activeInput)
      chipsBar.render()
      // M100: the live-context attach sink (no-op while the feature is
      // not booted — the attach flow never depends on it).
      notifyLiveAttach(chip)
    },
  })

  const dock: PaletteDock = createPaletteDock(() => {
    if (machine.getState().open) machine.dispatch({ type: 'close' })
    else openPanel('skills', '', 0)
    render()
  })

  const view: PaletteView = createPaletteView(popHost, notify, {
    onMode: (mode) => {
      machine.dispatch({ type: 'modeRequested', mode, query: machine.getState().query })
      render()
    },
    onQuery: (value) => {
      machine.dispatch({ type: 'queryChanged', query: value })
      render()
    },
    onClearQuery: () => {
      machine.dispatch({ type: 'queryChanged', query: '' })
      render()
    },
    onBackToSkills: () => {
      machine.dispatch({ type: 'modeRequested', mode: 'skills', query: '' })
      render()
    },
    onActivate: (index, meta) => {
      machine.dispatch({ type: 'activate', index, meta })
      render()
    },
    onHover: (index) => {
      machine.dispatch({ type: 'setSelection', index })
      render()
    },
    onNavigateDir: (path) => {
      machine.dispatch({ type: 'dirNavigated', dir: path })
      render()
    },
    onRetry: () => {
      machine.dispatch({ type: 'retryRequested' })
      render()
    },
    onPairBridge: () => void import('./onboarding.ts').then((m) => m.openOnboardingModal(notify)),
    onToggleMulti: (index) => {
      machine.dispatch({ type: 'toggleMulti', index })
      render()
    },
    onFolderPick: () => {
      machine.dispatch({ type: 'folderPickRequested' })
      render()
    },
    onClearRecents: () => {
      machine.dispatch({ type: 'clearRecentsRequested' })
      render()
    },
    onUninstall: (skillId) => uninstallWithConfirm(skillId),
    onPack: (entry) => {
      const s = machine.getState()
      const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
      effectsRunner.run({ kind: 'recordRecent', entry })
      dispatchAndRender({ type: 'close' })
      effectsRunner.run({ kind: 'packFolder', entry, charsToStrip })
    },
    onMcpInsert: (payload, mode, label) => {
      const s = machine.getState()
      const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
      if (mode === 'attach') inserter.attach(payload, label, charsToStrip)
      else inserter.insertInline(payload, label, t`MCP result inserted`, charsToStrip)
      dispatchAndRender({ type: 'close' })
    },
    // M16 (milestones/M16.md): the breadcrumb picker — registry via the
    // bus, selection + re-browse through ./palette/workspace-source.ts.
    ...paletteWorkspaceCallbacks(() => {
      dispatchAndRender({ type: 'dirNavigated', dir: '' })
      positionSoon()
    }),
  })

  function render(): void {
    const state = machine.getState()
    syncPaletteOpen(state.open) // M37: palette-open context for the keymap
    view.render(state)
    dock.setOpenUi(state.open)
    dock.setKeyLights(state.mode, state.open)
    if (state.open) {
      const rect = dock.anchorRect(activeInput, findVisibleInput)
      if (rect) view.position(rect)
    }
    chipsBar.setActiveComposer(activeInput)
    const rect = dock.anchorRect(activeInput, findVisibleInput)
    if (rect) chipsBar.positionAbove(rect)
  }

  // The machine effect hook above already runs effects; dispatches made
  // directly here go through dispatchAndRender so effects stay ordered.
  function dispatchAndRender(...events: PaletteEvent[]): void {
    for (const event of events) {
      for (const effect of machine.dispatch(event)) effectsRunner.run(effect)
    }
    render()
  }

  function navigateToDir(dirPath: string): void {
    dispatchAndRender({ type: 'dirNavigated', dir: dirPath })
    positionSoon()
  }

  function uninstallWithConfirm(skillId: string): void {
    const s = machine.getState()
    if (s.confirmDeleteId !== skillId) {
      dispatchAndRender({ type: 'removeConfirmRequested', id: skillId })
      return
    }
    const skill = s.skills.find((x) => x.id === skillId)
    dispatchAndRender({ type: 'removeStarted', id: skillId })
    effectsRunner.uninstall(skillId, skill?.dir ?? '')
  }

  function openPanel(mode: 'skills' | 'files', initialQuery: string, tokenLen: number): void {
    markPaletteOpenSpan(() => {
      dispatchAndRender({ type: 'open', mode, query: initialQuery, tokenLen })
      if (tokenLen === 0) view.filterInput.focus()
      positionSoon()
    })
  }
  // M154: long-press opens the palette.
  document.addEventListener('vexel-palette-open', () => openPanel('skills', '', 0))

  let activeInput: HTMLElement | null = null
  let escSuppressed = false

  function positionSoon(): void {
    window.requestAnimationFrame(() => render())
  }

  const handleEditableInput = (e: Event): void => {
    const editable = resolveEditable(e.target)
    if (!editable) return
    activeInput = editable
    dock.mountIntoInput(activeInput, findVisibleInput)
    const textBeforeCursor = getTextBeforeCursor(editable)
    // at input start or after a newline, `@` unchanged. Escape suppresses
    // until the next whitespace. M4: mode and characters are settings.
    const triggerSettings = getSettingsSnapshot().input
    const match = matchPaletteTrigger(textBeforeCursor, {
      suppressEsc: escSuppressed,
      mode: triggerSettings.triggerMode,
      triggerCharacters: triggerSettings.triggerCharacters,
    })
    if (!match) {
      if (escSuppressed && (textBeforeCursor === '' || /\s$/.test(textBeforeCursor))) {
        escSuppressed = false
      }
      const s = machine.getState()
      if (s.open && s.tokenLen > 0) dispatchAndRender({ type: 'close' })
      return
    }
    const targetMode =
      match.symbol === triggerSettings.triggerCharacters.charAt(0) ? 'skills' : 'files'
    const s = machine.getState()
    if (!s.open || s.mode !== targetMode) {
      openPanel(targetMode, match.query, match.len)
    } else {
      dispatchAndRender(
        { type: 'triggerChanged', tokenLen: match.len },
        { type: 'queryChanged', query: match.query }
      )
      positionSoon()
    }
  }

  const handleEditableKeyup = (e: KeyboardEvent): void => {
    // M35: IME composition guard — composition events never trigger matching.
    if (e.isComposing) return
    if (e.key === '/' || e.key === '@' || e.key === 'Backspace') {
      handleEditableInput(e)
    }
  }

  const handlePaletteKeydown = (e: KeyboardEvent): void => {
    if (e.isComposing) return
    const s = machine.getState()
    if (!s.open) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (s.mode === 'refs')
        dispatchAndRender({ type: 'modeRequested', mode: 'skills', query: s.query })
      else {
        escSuppressed = true
        dispatchAndRender({ type: 'escape' })
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      dispatchAndRender({ type: 'moveSelection', delta: 1 })
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      dispatchAndRender({ type: 'moveSelection', delta: -1 })
      return
    }
    if (e.key === 'ArrowLeft' && s.mode === 'files' && filterValueEmpty() && s.dir) {
      e.preventDefault()
      e.stopPropagation()
      const idx = s.dir.lastIndexOf('/')
      navigateToDir(idx === -1 ? '' : s.dir.slice(0, idx))
      return
    }
    if (e.key === 'ArrowRight' && s.mode === 'files') {
      const entry = s.browse[s.selectedIndex]
      if (entry && entry.isDir) {
        e.preventDefault()
        e.stopPropagation()
        navigateToDir(entry.relPath)
      }
      return
    }
    if (e.key === 'ArrowRight' && s.mode === 'skills') {
      const skill = s.filteredSkills[s.selectedIndex]
      if (skill && skill.refCount > 0) {
        e.preventDefault()
        dispatchAndRender({ type: 'refOpened', skill })
      }
      return
    }
    if (e.key === ' ' && s.mode === 'files') {
      e.preventDefault()
      e.stopPropagation()
      dispatchAndRender({ type: 'toggleMulti', index: s.selectedIndex })
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (s.mode === 'files' && s.selectedPaths.length > 0) {
        dispatchAndRender({ type: 'attachSelected', pack: e.shiftKey })
        return
      }
      if (!e.shiftKey) dispatchAndRender({ type: 'activate', meta: e.metaKey || e.ctrlKey })
    }
  }

  function filterValueEmpty(): boolean {
    return view.filterInput.value === ''
  }

  const handleOutsideMouseDown = (e: MouseEvent): void => {
    const s = machine.getState()
    if (!s.open) return
    const path = e.composedPath()
    if (
      !path.includes(view.popover) &&
      !path.includes(dock.dockHost) &&
      !resolveEditable(e.target)
    ) {
      dispatchAndRender({ type: 'close' })
    }
  }

  let resizeRaf = 0
  const handlePaletteResize = (): void => {
    if (resizeRaf) return
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0
      dock.mountIntoInput(activeInput, findVisibleInput)
      if (machine.getState().open) render()
    })
  }
  let scrollRaf = 0
  const handlePaletteScroll = (): void => {
    const s = machine.getState()
    if (!s.open || scrollRaf) return
    scrollRaf = window.requestAnimationFrame(() => {
      scrollRaf = 0
      if (machine.getState().open) render()
    })
  }
  const handlePaletteFocusin = (e: Event): void => {
    if (!dock.dockHost.isConnected && resolveEditable(e.target)) {
      dock.mountIntoInput(resolveEditable(e.target), findVisibleInput)
    }
    if (machine.getState().open) render()
  }
  let remountTimer = 0
  const handlePalettePopstate = (): void => {
    if (remountTimer) window.clearTimeout(remountTimer)
    remountTimer = window.setTimeout(() => dock.mountIntoInput(activeInput, findVisibleInput), 120)
  }
  dock.setReposition(() => {
    if (machine.getState().open) render()
  })

  // M2 dispose() contract: every global listener is a named handler so the
  // content runtime can tear the palette down on CONTEXT_INVALIDATED.
  document.addEventListener('input', handleEditableInput, true)
  document.addEventListener('keyup', handleEditableKeyup, true)
  document.addEventListener('keydown', handlePaletteKeydown, true)
  document.addEventListener('mousedown', handleOutsideMouseDown)
  window.addEventListener('resize', handlePaletteResize, { passive: true })
  document.addEventListener('scroll', handlePaletteScroll, { capture: true, passive: true })
  document.addEventListener('focusin', handlePaletteFocusin, true)
  window.addEventListener('popstate', handlePalettePopstate)
  document.body.appendChild(popHost)
  chipsBar.mount()
  dock.mountIntoInput(activeInput, findVisibleInput)
  return () => {
    document.removeEventListener('input', handleEditableInput, true)
    document.removeEventListener('keyup', handleEditableKeyup, true)
    document.removeEventListener('keydown', handlePaletteKeydown, true)
    document.removeEventListener('mousedown', handleOutsideMouseDown)
    window.removeEventListener('resize', handlePaletteResize)
    document.removeEventListener('scroll', handlePaletteScroll, true)
    document.removeEventListener('focusin', handlePaletteFocusin, true)
    window.removeEventListener('popstate', handlePalettePopstate)
    if (remountTimer) window.clearTimeout(remountTimer)
    if (resizeRaf) window.cancelAnimationFrame(resizeRaf)
    if (scrollRaf) window.cancelAnimationFrame(scrollRaf)
    dock.disconnect()
    view.destroy()
    chipsBar.destroy()
    fuzzy.dispose()
  }
}
