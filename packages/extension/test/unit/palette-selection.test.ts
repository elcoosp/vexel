/**
 * M34 (milestones/M34.md) — selection math and remaining machine events.
 *
 * Complements the golden scripts: the recents hygiene (dedupe, cap, parent
 * row), the zero-server file-list filter, and the coordination events the
 * goldens do not hit (browse errors, dir navigation, uninstall confirm
 * handshake, recents mirror). Part of the ≥ 90% palette-logic coverage bar.
 */
import { describe, expect, it } from 'vitest'
import {
  createPaletteMachine,
  fileItems,
  type PaletteEvent,
} from '../../src/features/palette/machine'
import { filterRefs, filterSkills, windowTimers } from '../../src/features/palette/state'
import { selectableCount } from '../../src/features/palette/selection'
import type { RefRow, SkillItem } from '../../src/features/palette-ui'

const skill = (id: string, name: string): SkillItem => ({
  id,
  name,
  description: 'the ' + id,
  smartLength: 10,
  fullLength: 20,
  refCount: 0,
})

const manualTimers = () => {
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
    fireAll(): void {
      for (const [id, fn] of pending) {
        pending.delete(id)
        fn()
      }
    },
  }
}

describe('M34 — filter helpers', () => {
  it('windowTimers delegate to the window when it exists', () => {
    const calls: Array<[Function, number]> = []
    const cleared: number[] = []
    ;(globalThis as unknown as { window?: unknown }).window = {
      setTimeout: (fn: Function, ms: number) => {
        calls.push([fn, ms])
        return 42
      },
      clearTimeout: (id: number) => cleared.push(id),
    }
    try {
      const id = windowTimers.set(() => {}, 10)
      expect(id).toBe(42)
      expect(calls).toHaveLength(1)
      windowTimers.clear(42)
      expect(cleared).toEqual([42])
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window
    }
  })

  it('filterSkills matches name or description, case-insensitive, trims', () => {
    const skills = [skill('a', 'review-pr'), skill('b', 'pack-context')]
    expect(filterSkills(skills, '  REV ').map((s) => s.id)).toEqual(['a'])
    expect(filterSkills(skills, 'context').map((s) => s.id)).toEqual(['b'])
    expect(filterSkills(skills, '')).toHaveLength(2)
    expect(filterSkills(skills, 'zzz')).toEqual([])
  })

  it('filterRefs matches relPath substrings only', () => {
    const refs: RefRow[] = [{ relPath: 'references/steps.md', length: 10 }]
    expect(filterRefs(refs, 'steps')).toEqual(refs)
    expect(filterRefs(refs, 'faq')).toEqual([])
    expect(filterRefs(refs, '')).toEqual(refs)
  })
})

describe('M34 — fileItems / selection math', () => {
  it('zero-server mode keeps only recents that exist in the browse list', () => {
    const s = {
      mode: 'files' as const,
      dir: '',
      query: '',
      zeroServerFs: true,
      recents: [
        { name: 'known.ts', relPath: 'known.ts', isDir: false },
        { name: 'gone.ts', relPath: 'gone.ts', isDir: false },
      ],
      browse: [{ name: 'known.ts', relPath: 'known.ts', isDir: false }],
    }
    expect(fileItems(s).map((e) => e.relPath)).toEqual(['known.ts'])
    expect(selectableCount(s)).toBe(1)
  })

  it('recents query matches name or relPath', () => {
    const s = {
      mode: 'files' as const,
      dir: '',
      query: 'read',
      zeroServerFs: false,
      recents: [
        { name: 'README.md', relPath: 'docs/README.md', isDir: false },
        { name: 'main.ts', relPath: 'main.ts', isDir: false },
      ],
      browse: [],
    }
    expect(fileItems(s).map((e) => e.relPath)).toEqual(['docs/README.md'])
  })
})

describe('M34 — coordination events (machine parity)', () => {
  it('browse errors set the error status; retry re-browses the current dir', () => {
    const timers = manualTimers()
    const m = createPaletteMachine({ timers })
    m.dispatch({ type: 'open', mode: 'files', query: '', tokenLen: 0 })
    m.dispatch({ type: 'browseErrored', message: 'no-folder' })
    expect(m.getState().status).toBe('error')
    expect(m.getState().errorMessage).toBe('no-folder')
    m.dispatch({ type: 'dirNavigated', dir: 'src' })
    expect(m.getState().dir).toBe('src')
    expect(m.getState().status).toBe('loading')
    const out = m.dispatch({ type: 'retryRequested' })
    expect(out).toEqual([{ kind: 'browseDir', dir: 'src', query: '' }])
  })

  it('dirNavigated resets the query and selection', () => {
    const m = createPaletteMachine({ timers: manualTimers() })
    m.dispatch({ type: 'open', mode: 'files', query: '', tokenLen: 0 })
    m.dispatch({ type: 'queryChanged', query: 'conf' })
    m.dispatch({ type: 'dirNavigated', dir: 'lib' })
    const s = m.getState()
    expect(s.dir).toBe('lib')
    expect(s.query).toBe('')
    expect(s.selectedIndex).toBe(0)
    // Ignored outside files mode.
    m.dispatch({ type: 'modeRequested', mode: 'skills' })
    m.dispatch({ type: 'skillsLoaded', skills: [skill('a', 'alpha')] })
    const effects = m.dispatch({ type: 'dirNavigated', dir: 'x' })
    expect(effects).toEqual([])
  })

  it('recentsChanged dedupes, drops parent rows and caps the list', () => {
    const m = createPaletteMachine({ timers: manualTimers() })
    m.dispatch({
      type: 'recentsChanged',
      recents: [
        { name: 'a.ts', relPath: 'a.ts', isDir: false },
        { name: 'a.ts', relPath: 'a.ts', isDir: false },
        { name: '.. (Parent folder)', relPath: '', isDir: true },
        { name: 'b.ts', relPath: 'b.ts', isDir: false },
      ],
    })
    expect(m.getState().recents.map((r) => r.relPath)).toEqual(['a.ts', 'b.ts'])
  })

  it('uninstall confirm handshake: timer reverts, second click removes', () => {
    const timers = manualTimers()
    const m = createPaletteMachine({ timers })
    m.dispatch({ type: 'open', mode: 'skills', query: '', tokenLen: 0 })
    m.dispatch({ type: 'skillsLoaded', skills: [skill('wsl', 'wsl-setup')] })
    m.dispatch({ type: 'removeConfirmRequested', id: 'wsl' })
    expect(m.getState().confirmDeleteId).toBe('wsl')
    timers.fireAll()
    expect(m.getState().confirmDeleteId).toBeNull()
    m.dispatch({ type: 'removeConfirmRequested', id: 'wsl' })
    m.dispatch({ type: 'removeStarted', id: 'wsl' })
    expect(m.getState().removing).toEqual(['wsl'])
    m.dispatch({ type: 'removeSettled', id: 'wsl', ok: true })
    expect(m.getState().removing).toEqual([])
    expect(m.getState().skills).toEqual([])
  })

  it('installSettled failure keeps the remote row and clears the key', () => {
    const m = createPaletteMachine({ timers: manualTimers() })
    m.dispatch({ type: 'open', mode: 'skills', query: '', tokenLen: 0 })
    m.dispatch({ type: 'skillsLoaded', skills: [] })
    m.dispatch({
      type: 'remoteResults',
      skills: [{ id: 'r1', name: 'docker-helper', repo: 'o/r' }],
    })
    m.dispatch({ type: 'activate', index: 0, meta: false })
    expect(m.getState().installing).toEqual(['o/r/docker-helper'])
    m.dispatch({ type: 'installSettled', key: 'o/r/docker-helper', ok: false })
    expect(m.getState().installing).toEqual([])
    expect(m.getState().remoteSkills).toHaveLength(1)
  })

  it('triggerChanged rides the open state; closed panels ignore it', () => {
    const m = createPaletteMachine({ timers: manualTimers() })
    expect(m.dispatch({ type: 'triggerChanged', tokenLen: 5 })).toEqual([])
    expect(m.getState().tokenLen).toBe(0)
    m.dispatch({ type: 'open', mode: 'skills', query: '', tokenLen: 0 })
    m.dispatch({ type: 'triggerChanged', tokenLen: 5 })
    expect(m.getState().tokenLen).toBe(5)
  })

  it('setSelection clamps into the live row range', () => {
    const m = createPaletteMachine({ timers: manualTimers() })
    m.dispatch({ type: 'open', mode: 'skills', query: '', tokenLen: 0 })
    m.dispatch({ type: 'skillsLoaded', skills: [skill('a', 'alpha')] })
    m.dispatch({ type: 'setSelection', index: 9 })
    expect(m.getState().selectedIndex).toBe(0)
    m.dispatch({ type: 'remoteResults', skills: [{ id: 'r', name: 'x', repo: 'o' }] })
    m.dispatch({ type: 'setSelection', index: 1 })
    expect(m.getState().selectedIndex).toBe(1)
    m.dispatch({ type: 'remoteSettled' })
    expect(m.getState().remoteSearching).toBe(false)
  })

  it('random streams still never violate the recents cap (fast spot-check)', () => {
    const m = createPaletteMachine({
      timers: manualTimers(),
      initialRecents: [{ name: 'r.ts', relPath: 'r.ts', isDir: false }],
    })
    const events: PaletteEvent[] = [
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      { type: 'activate', index: 0, meta: false },
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      { type: 'activate', index: 0, meta: false },
      {
        type: 'recentsChanged',
        recents: Array.from({ length: 9 }, (_, i) => ({
          name: 'f' + i,
          relPath: 'f' + i,
          isDir: false,
        })),
      },
    ]
    for (const ev of events) m.dispatch(ev)
    expect(m.getState().recents.length).toBeLessThanOrEqual(5)
  })
})
