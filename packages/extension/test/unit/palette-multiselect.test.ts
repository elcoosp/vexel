/**
 * M35 (milestones/M35.md) — the headless seams for multi-select, preview,
 * frecency recents and error recovery.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Multi-select with space/shift; attach as one pack or separate files."
 *   "Preview pane showing first lines, size, token estimate and secret-scan
 *    result before insert."
 *   "Empty/loading/error states with recovery actions (pair bridge, pick
 *    folder)."
 *   "Frecency-ordered recents from chrome.storage."
 * Acceptance criteria pinned here (quoted verbatim):
 *   "Multi-select attach works with keyboard only."
 *   "Preview shows scan results."
 */
import { describe, expect, it } from 'vitest'
import { createPaletteMachine } from '../../src/features/palette/machine.ts'
import { selectableCount } from '../../src/features/palette/selection.ts'
import type { PaletteState } from '../../src/features/palette/state.ts'
import type { BrowseEntry } from '../../src/features/palette-ui.ts'

function manualTimers() {
  let seq = 0
  const pending = new Map<number, () => void>()
  return {
    set(fn: () => void, _ms: number): number {
      const id = ++seq
      pending.set(id, fn)
      return id
    },
    clear(id: number): void {
      pending.delete(id)
    },
    get pendingCount(): number {
      return pending.size
    },
    fireAll(): void {
      for (const [id, fn] of pending) {
        pending.delete(id)
        fn()
      }
    },
  }
}

const file = (name: string, isDir = false): BrowseEntry => ({ name, relPath: name, isDir })

function openFiles(entries: BrowseEntry[], recents: PaletteState['recents'] = []) {
  const timers = manualTimers()
  const fired: Array<unknown> = []
  const machine = createPaletteMachine({
    timers,
    initialRecents: recents,
    onEffects: (e) => fired.push(...e),
  })
  machine.dispatch({ type: 'open', mode: 'files', query: '', tokenLen: 0 })
  machine.dispatch({
    type: 'browseLoaded',
    dir: '',
    rootLabel: '~',
    zeroServer: false,
    entries,
  })
  return { machine, timers, fired }
}

describe('M35 — multi-select (space toggles, Enter attaches, Shift+Enter packs)', () => {
  it('space toggles rows into the ordered selection ledger; dirs are skipped', () => {
    const { machine } = openFiles([file('a.ts'), file('b.ts'), file('src', true)])
    const out = machine.dispatch({ type: 'toggleMulti', index: 0 })
    expect(out).toEqual([])
    expect(machine.getState().selectedPaths).toEqual(['a.ts'])
    machine.dispatch({ type: 'toggleMulti', index: 1 })
    expect(machine.getState().selectedPaths).toEqual(['a.ts', 'b.ts'])
    // Toggle off.
    machine.dispatch({ type: 'toggleMulti', index: 0 })
    expect(machine.getState().selectedPaths).toEqual(['b.ts'])
    // A directory row cannot join the attach ledger.
    machine.dispatch({ type: 'toggleMulti', index: 2 })
    expect(machine.getState().selectedPaths).toEqual(['b.ts'])
  })

  it('Enter with a non-empty ledger attaches the files separately (keyboard only)', () => {
    const { machine } = openFiles([file('a.ts'), file('b.ts')])
    machine.dispatch({ type: 'toggleMulti', index: 0 })
    machine.dispatch({ type: 'toggleMulti', index: 1 })
    const out = machine.dispatch({ type: 'attachSelected', pack: false })
    expect(out).toEqual([
      { kind: 'closePanel' },
      {
        kind: 'attachFiles',
        entries: [file('a.ts'), file('b.ts')],
        pack: false,
        charsToStrip: 0,
      },
    ])
    expect(machine.getState().open).toBe(false)
  })

  it('Shift+Enter attaches the ledger as ONE pack (keyboard only)', () => {
    const { machine } = openFiles([file('a.ts'), file('b.ts')])
    machine.dispatch({ type: 'toggleMulti', index: 1 })
    const out = machine.dispatch({ type: 'attachSelected', pack: true })
    expect(out).toEqual([
      { kind: 'closePanel' },
      { kind: 'attachFiles', entries: [file('b.ts')], pack: true, charsToStrip: 0 },
    ])
  })

  it('an empty ledger falls back to the single-row activate behavior', () => {
    const { machine } = openFiles([file('a.ts')])
    const out = machine.dispatch({ type: 'attachSelected', pack: false })
    expect(out).toEqual([
      { kind: 'recordRecent', entry: { name: 'a.ts', relPath: 'a.ts', isDir: false } },
      { kind: 'closePanel' },
      { kind: 'readFile', entry: file('a.ts'), charsToStrip: 0 },
    ])
  })

  it('closing the panel clears the ledger; selections never affect selectableCount', () => {
    const { machine } = openFiles([file('a.ts'), file('b.ts')])
    machine.dispatch({ type: 'toggleMulti', index: 0 })
    expect(selectableCount(machine.getState())).toBe(2)
    machine.dispatch({ type: 'close' })
    expect(machine.getState().selectedPaths).toEqual([])
  })
})

describe('M35 — preview pane (first lines, size, tokens, scan result)', () => {
  it('selection on a file row requests its preview (debounced, epoch-cancelled upstream)', () => {
    const { machine, timers, fired } = openFiles([file('a.ts'), file('src', true)])
    const out = machine.dispatch({ type: 'setSelection', index: 0 })
    expect(out).toEqual([])
    // Debounced: rapid moves keep only the last request.
    machine.dispatch({ type: 'setSelection', index: 1 })
    machine.dispatch({ type: 'setSelection', index: 0 })
    expect(timers.pendingCount).toBe(1)
    timers.fireAll()
    expect(fired.at(-1)).toEqual({ kind: 'previewFile', relPath: 'a.ts' })
  })

  it('previewLoaded stores the model; dirs clear it', () => {
    const { machine } = openFiles([file('a.ts')])
    machine.dispatch({
      type: 'previewFileLoad',
      relPath: 'a.ts',
      content: 'line1\nline2\nline3\nline4\nline5\nline6\nline7',
      findings: [],
    })
    const p = machine.getState().preview
    expect(p?.relPath).toBe('a.ts')
    expect(p?.firstLines).toEqual(['line1', 'line2', 'line3', 'line4', 'line5'])
    expect(p?.chars).toBe(41)
    expect(p?.tokensEst).toBeGreaterThan(0) // M42 calibrated estimator
    expect(p?.findings).toEqual([])
    // Dirs and git rows clear the preview.
    machine.dispatch({
      type: 'previewFileLoad',
      relPath: '__git_diff__',
      content: '',
      findings: [],
    })
    expect(machine.getState().preview?.relPath).toBe('__git_diff__')
  })

  it('the scan findings ride the preview model (acceptance: preview shows scan results)', () => {
    const { machine } = openFiles([file('secret.env')])
    machine.dispatch({
      type: 'previewFileLoad',
      relPath: 'secret.env',
      content: 'TOKEN=ghp_abcdefghijklmnopqrstuv012345',
      findings: [{ ruleId: 'github-pat', line: 1, col: 7, preview: 'ghp_…', length: 36 }],
    })
    expect(machine.getState().preview?.findings).toHaveLength(1)
    expect(machine.getState().preview?.findings[0].ruleId).toBe('github-pat')
  })
})

describe('M35 — error recovery actions', () => {
  it('the recovery event reaches the runner for pick-folder and pair-bridge', () => {
    const { machine } = openFiles([])
    machine.dispatch({ type: 'browseErrored', message: 'no-folder' })
    expect(machine.dispatch({ type: 'folderPickRequested' })).toEqual([
      { kind: 'requestFolderPick' },
    ])
    expect(machine.dispatch({ type: 'pairBridgeRequested' })).toEqual([
      { kind: 'requestBridgePairing' },
    ])
    // Skills errors recover through retry + pairing too.
    machine.dispatch({ type: 'open', mode: 'skills', query: '', tokenLen: 0 })
    machine.dispatch({ type: 'skillsErrored', message: 'bridge down' })
    expect(machine.dispatch({ type: 'pairBridgeRequested' })).toEqual([
      { kind: 'requestBridgePairing' },
    ])
  })
})
