/**
 * M34 (milestones/M34.md) — the headless palette state machine.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Define `PaletteMachine` states (`closed|skills|files|commands|loading|error`),
 *    events and effects; sources as async providers with cancellation."
 *   "Characterization tests first (golden interaction scripts for skills/files modes)."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   "No behavior change on the golden scripts (diff-free)."
 *   "Palette logic has ≥ 90% unit coverage."
 *
 * The golden scripts below were recorded from the v0.4 closure behavior
 * (palette.ts @ 7dbe839) before the refactor: the effect sequences, debounce
 * delays, selection semantics and effect ORDERING are the contract. The
 * machine is pure: timers are injectable, providers answer through plain
 * dispatches, and every side effect is a data effect the runner executes.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  createPaletteMachine,
  filterSkills,
  selectableCount,
  type PaletteEffect,
  type PaletteEvent,
} from '../../src/features/palette/machine'
import type { BrowseEntry, RemoteSkill, SkillItem } from '../../src/features/palette-ui'

/** Manual clock: effects scheduled by debounces fire only on tick(). */
function manualTimers() {
  let seq = 0
  const pending = new Map<number, { fn: () => void; at: number }>()
  let nowMs = 0
  return {
    set(fn: () => void, ms: number): number {
      const id = ++seq
      pending.set(id, { fn, at: nowMs + ms })
      return id
    },
    clear(id: number): void {
      pending.delete(id)
    },
    tick(ms: number): void {
      nowMs += ms
      const due = [...pending.entries()].filter(([, p]) => p.at <= nowMs)
      for (const [id, p] of due) {
        pending.delete(id)
        p.fn()
      }
    },
    get pendingCount(): number {
      return pending.size
    },
  }
}

/** Harness: one machine + one ordered effect log (dispatch + timer effects). */
function makeMachine(recents: Array<{ name: string; relPath: string; isDir: boolean }> = []) {
  const timers = manualTimers()
  const effects: PaletteEffect[] = []
  const machine = createPaletteMachine({
    timers,
    initialRecents: recents,
    onEffects: (e) => effects.push(...e),
  })
  const run = (events: PaletteEvent[]): PaletteEffect[] => {
    const out: PaletteEffect[] = []
    for (const ev of events) out.push(...machine.dispatch(ev))
    effects.push(...out)
    return out
  }
  return { machine, timers, effects, run, state: machine.getState }
}

const skill = (over: Partial<SkillItem> & { id: string; name: string }): SkillItem => ({
  description: 'the ' + over.id + ' skill',
  smartLength: 120,
  fullLength: 340,
  refCount: 0,
  ...over,
})

const builtinRev = skill({
  id: 'rev',
  name: 'review-pr',
  description: 'Review a diff',
  smartContent: 'Review the PR carefully.',
  fullContent: 'Review the PR carefully.\nFull bundle.',
  isBuiltin: true,
})
const builtinPack = skill({
  id: 'pack',
  name: 'pack-context',
  description: 'Pack repo context',
  smartContent: 'Pack the context now.',
  isBuiltin: true,
})
const bridgeSkill = skill({
  id: 'wsl',
  name: 'wsl-setup',
  description: 'WSL setup guide',
  smartLength: 900,
  refCount: 2,
  refMeta: [
    { relPath: 'references/steps.md', length: 500 },
    { relPath: 'references/faq.md', length: 200 },
  ],
})

const remote: RemoteSkill = { id: 'r1', name: 'docker-helper', repo: 'elcoosp/skills' }

const fileEntry = (name: string, isDir = false): BrowseEntry => ({
  name,
  relPath: name,
  isDir,
})

describe('M34 golden scripts — skills mode (characterization, diff-free)', () => {
  it('dock open → cached list renders → filter debounces remote search → Enter injects smart content', () => {
    const h = makeMachine()
    // Dock open (no inline trigger): tokenLen 0, immediate skills load.
    expect(h.run([{ type: 'open', mode: 'skills', query: '', tokenLen: 0 }])).toEqual([
      { kind: 'loadSkills' },
    ])
    expect(h.state().open).toBe(true)
    expect(h.state().status).toBe('loading')

    // The wire answers: selection resets, status ready.
    h.run([{ type: 'skillsLoaded', skills: [builtinRev, builtinPack] }])
    expect(h.state().status).toBe('ready')
    expect(h.state().selectedIndex).toBe(0)

    // Typing a query schedules exactly one remote search (380 ms debounce).
    const evEffects = h.run([{ type: 'queryChanged', query: 'rev' }])
    expect(evEffects).toEqual([])
    expect(h.timers.pendingCount).toBe(1)
    h.timers.tick(380)
    expect(h.effects.at(-1)).toEqual({ kind: 'searchRemote', query: 'rev' })

    // Remote answers empty: no rows added, searching cleared.
    h.run([{ type: 'remoteResults', skills: [] }])
    expect(h.state().remoteSearching).toBe(false)
    expect(h.state().remoteSkills).toEqual([])

    // Enter on row 0 injects the smart payload and closes the panel
    // (closure order: closeMenu() first, then the injection).
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'closePanel' },
      {
        kind: 'insertInline',
        content: 'Review the PR carefully.',
        fileName: 'rev.md',
        charsToStrip: 0,
        label: { key: 'skill-added', name: 'review-pr' },
      },
    ])
    expect(h.state().open).toBe(false)
  })

  it('inline trigger open keeps charsToStrip, meta-Enter injects the full bundle', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'skills', query: '', tokenLen: 0 }])
    h.run([{ type: 'skillsLoaded', skills: [builtinRev] }])
    // Typing continues through the trigger: the wrapper reports the token len.
    h.run([
      { type: 'queryChanged', query: '' },
      { type: 'open', mode: 'skills', query: 'rev', tokenLen: 4 },
    ])
    h.run([{ type: 'skillsLoaded', skills: [builtinRev] }])
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: true }])).toEqual([
      { kind: 'closePanel' },
      {
        kind: 'insertInline',
        content: 'Review the PR carefully.\nFull bundle.',
        fileName: 'rev.md',
        charsToStrip: 4,
        label: { key: 'skill-added', name: 'review-pr' },
      },
    ])
  })

  it('lazy (M24) skill activation fetches content on demand instead of injecting', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsLoaded', skills: [bridgeSkill] },
    ])
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'closePanel' },
      { kind: 'readSkill', skillId: 'wsl', full: false, charsToStrip: 0 },
    ])
  })

  it('remote install flow: activate adds the installing key, settle refreshes the index', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsLoaded', skills: [] },
      { type: 'queryChanged', query: 'docker' },
    ])
    h.timers.tick(380)
    h.run([{ type: 'remoteResults', skills: [remote] }])
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'installSkill', repo: 'elcoosp/skills', name: 'docker-helper' },
    ])
    expect(h.state().installing).toEqual(['elcoosp/skills/docker-helper'])
    // Settle: the runner resolved the RPC — refresh + drop the installing key.
    const settle = h.run([
      { type: 'installSettled', key: 'elcoosp/skills/docker-helper', ok: true },
    ])
    expect(settle).toEqual([{ kind: 'loadSkills' }])
    expect(h.state().installing).toEqual([])
    // The answered remote disappears from the section (it is now local).
    h.run([{ type: 'remoteResults', skills: [remote] }])
    h.effects.length = 0
    expect(h.run([{ type: 'remoteResults', skills: [] }])).toEqual([])
    expect(h.state().remoteSkills).toEqual([])
  })

  it('selection wraps modulo the row count and resets to 0 on new data', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsLoaded', skills: [builtinRev, builtinPack, bridgeSkill] },
    ])
    expect(selectableCount(h.state())).toBe(3)
    h.run([
      { type: 'moveSelection', delta: 1 },
      { type: 'moveSelection', delta: 1 },
    ])
    expect(h.state().selectedIndex).toBe(2)
    // Wraps at the bottom.
    h.run([{ type: 'moveSelection', delta: 1 }])
    expect(h.state().selectedIndex).toBe(0)
    h.run([{ type: 'moveSelection', delta: -1 }])
    expect(h.state().selectedIndex).toBe(2)
    // Fresh wire data resets the cursor.
    h.run([{ type: 'skillsLoaded', skills: [builtinRev, builtinPack, bridgeSkill] }])
    expect(h.state().selectedIndex).toBe(0)
  })

  it('refs mode: ArrowRight-style ref open filters rows, activation with lazy content fetches the ref', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsLoaded', skills: [bridgeSkill] },
      { type: 'refOpened', skill: bridgeSkill },
    ])
    expect(h.state().mode).toBe('refs')
    expect(h.state().refs).toHaveLength(2)
    h.run([{ type: 'queryChanged', query: 'faq' }])
    expect(h.state().refs).toHaveLength(1)
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'closePanel' },
      {
        kind: 'readRef',
        skillId: 'wsl',
        skillName: 'wsl-setup',
        refPath: 'references/faq.md',
        charsToStrip: 0,
      },
    ])
    expect(h.state().open).toBe(false)
  })

  it('escape closes the skills panel and clears transient install state', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsLoaded', skills: [builtinRev] },
    ])
    h.run([{ type: 'escape' }])
    expect(h.state().open).toBe(false)
    expect(h.state().query).toBe('')
    // A closed palette schedules nothing.
    expect(h.timers.pendingCount).toBe(0)
  })
})

describe('M34 golden scripts — files mode (characterization, diff-free)', () => {
  it('dock open → browse answers → Enter on a file records the recent, closes, reads', () => {
    const h = makeMachine()
    expect(h.run([{ type: 'open', mode: 'files', query: '', tokenLen: 0 }])).toEqual([
      { kind: 'browseDir', dir: '', query: '' },
    ])
    expect(h.state().status).toBe('loading')
    h.run([
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('config.ts'), fileEntry('src', true)],
      },
    ])
    expect(h.state().status).toBe('ready')
    expect(selectableCount(h.state())).toBe(2)
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'recordRecent', entry: { name: 'config.ts', relPath: 'config.ts', isDir: false } },
      { kind: 'closePanel' },
      { kind: 'readFile', entry: fileEntry('config.ts'), charsToStrip: 0 },
    ])
    // The recent is now first in the recents list.
    expect(h.state().recents[0]?.relPath).toBe('config.ts')
  })

  it('inline trigger query debounces the browse 90 ms and strip length rides the effects', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'files', query: '', tokenLen: 0 }])
    h.run([
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('config.ts')],
      },
    ])
    // Flush the M35 preview debounce scheduled by the browse answer so the
    // pending timer below is the browse debounce alone.
    h.timers.tick(120)
    h.effects.length = 0
    // Typing `@conf` = tokenLen 5: the wrapper reports the inline trigger
    // (triggerChanged) and the query; empty-query browse is immediate,
    // typed query debounces 90 ms.
    const ev = h.run([
      { type: 'triggerChanged', tokenLen: 5 },
      { type: 'queryChanged', query: 'conf' },
    ])
    expect(ev).toEqual([])
    expect(h.timers.pendingCount).toBe(1)
    h.timers.tick(90)
    expect(h.effects.at(-1)).toEqual({ kind: 'browseDir', dir: '', query: 'conf' })
    h.run([
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('config.ts')],
      },
    ])
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'recordRecent', entry: { name: 'config.ts', relPath: 'config.ts', isDir: false } },
      { kind: 'closePanel' },
      { kind: 'readFile', entry: fileEntry('config.ts'), charsToStrip: 5 },
    ])
  })

  it('Enter on a directory records the recent and navigates (panel stays open)', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('src', true)],
      },
    ])
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 0, meta: false }])).toEqual([
      { kind: 'recordRecent', entry: { name: 'src', relPath: 'src', isDir: true } },
      { kind: 'browseDir', dir: 'src', query: '' },
    ])
    expect(h.state().dir).toBe('src')
    expect(h.state().open).toBe(true)
    expect(h.state().query).toBe('')
    expect(h.state().status).toBe('loading')
  })

  it('the git-diff synthetic row packs the diff and never records a recent', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      {
        type: 'browseLoaded',
        dir: 'myrepo',
        rootLabel: '~',
        zeroServer: false,
        entries: [{ name: 'Git diff', relPath: '__git_diff__', isDir: false }],
      },
    ])
    // Non-root dir + empty query: the parent row comes first (parity with
    // the closure's browse assembly), the bridge's git-diff entry follows.
    expect(selectableCount(h.state())).toBe(2)
    h.effects.length = 0
    expect(h.run([{ type: 'activate', index: 1, meta: false }])).toEqual([
      { kind: 'closePanel' },
      { kind: 'packGitDiff', dir: 'myrepo', charsToStrip: 0 },
    ])
    expect(h.state().recents).toEqual([])
  })

  it('recents render as the top rows, dedupe against the browse list at the root, and clear', () => {
    const h = makeMachine([
      { name: 'config.ts', relPath: 'config.ts', isDir: false },
      { name: 'README.md', relPath: 'README.md', isDir: false },
    ])
    h.run([
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('config.ts'), fileEntry('src', true)],
      },
    ])
    // The recent config.ts is surfaced once (deduped from the browse rows).
    expect(selectableCount(h.state())).toBe(3)
    // Recents cap at 5: recording a sixth entry drops the oldest.
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']) {
      h.run([{ type: 'activate', index: 0, meta: false }])
      h.run([
        {
          type: 'browseLoaded',
          dir: '',
          rootLabel: '~',
          zeroServer: false,
          entries: [fileEntry(name), fileEntry('src', true)],
        },
      ])
    }
    expect(h.state().recents.length).toBeLessThanOrEqual(5)
    h.effects.length = 0
    expect(h.run([{ type: 'clearRecentsRequested' }])).toEqual([{ kind: 'clearRecents' }])
    expect(h.state().recents).toEqual([])
  })

  it('the parent folder row exists only for a non-root dir with an empty query', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      {
        type: 'browseLoaded',
        dir: 'src/lib',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('util.ts')],
      },
    ])
    // browseLoaded with dir prepends the synthetic parent row.
    expect(selectableCount(h.state())).toBe(2)
    expect(h.state().browse[0]?.name).toBe('.. (Parent folder)')
    h.run([{ type: 'queryChanged', query: 'ut' }])
    h.run([
      {
        type: 'browseLoaded',
        dir: 'src/lib',
        rootLabel: '~',
        zeroServer: false,
        entries: [fileEntry('util.ts')],
      },
    ])
    expect(h.state().browse[0]?.name).toBe('util.ts')
  })

  it('zero-server fallback keeps the mode alive with the local entries', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'files', query: '', tokenLen: 0 },
      {
        type: 'browseLoaded',
        dir: '',
        rootLabel: 'Downloads',
        zeroServer: true,
        entries: [fileEntry('notes.md')],
      },
    ])
    expect(h.state().zeroServerFs).toBe(true)
    expect(h.state().status).toBe('ready')
    h.effects.length = 0
    // Folder pick is the zero-server recovery action (M35 extends it).
    expect(h.run([{ type: 'folderPickRequested' }])).toEqual([{ kind: 'requestFolderPick' }])
  })

  it('bridge errors land in the error status with the message for the recovery UI', () => {
    const h = makeMachine()
    h.run([
      { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
      { type: 'skillsErrored', message: 'Local bridge unreachable' },
    ])
    expect(h.state().status).toBe('error')
    expect(h.state().errorMessage).toBe('Local bridge unreachable')
    // Retry re-issues the load.
    h.effects.length = 0
    expect(h.run([{ type: 'retryRequested' }])).toEqual([{ kind: 'loadSkills' }])
    expect(h.state().status).toBe('loading')
  })
})

describe('M34 property — the machine never reaches an invalid state', () => {
  it('under random event streams: selection in range, invariants on query filter and recents', () => {
    const skillArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 6 }),
      name: fc.string({ minLength: 1, maxLength: 8 }),
      description: fc.string({ maxLength: 10 }),
      smartLength: fc.nat(500),
      fullLength: fc.nat(900),
      refCount: fc.nat(3),
      quarantined: fc.boolean(),
      smartContent: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
    })
    const events: fc.Arbitrary<PaletteEvent> = fc.oneof(
      fc.constant({ type: 'open', mode: 'skills', query: '', tokenLen: 0 } as PaletteEvent),
      fc.constant({ type: 'open', mode: 'files', query: '', tokenLen: 0 } as PaletteEvent),
      fc.constant({ type: 'escape' } as PaletteEvent),
      fc.constant({ type: 'close' } as PaletteEvent),
      fc.record({
        type: fc.constant('queryChanged'),
        query: fc.string({ maxLength: 6 }),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('moveSelection'),
        delta: fc.integer({ min: -3, max: 3 }),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('setSelection'),
        index: fc.nat(6),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('activate'),
        index: fc.nat(6),
        meta: fc.boolean(),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('skillsLoaded'),
        skills: fc.array(skillArb, { maxLength: 4 }),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('remoteResults'),
        skills: fc.array(fc.constant(remote), { maxLength: 3 }),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.record({
        type: fc.constant('browseLoaded'),
        dir: fc.constantFrom('', 'src', 'src/lib'),
        rootLabel: fc.constant('~'),
        zeroServer: fc.boolean(),
        entries: fc.array(
          fc.record({
            name: fc.string({ minLength: 1, maxLength: 6 }),
            relPath: fc.string({ minLength: 1, maxLength: 8 }),
            isDir: fc.boolean(),
          }),
          { maxLength: 4 }
        ),
      }) as fc.Arbitrary<PaletteEvent>,
      fc.constant({ type: 'remoteSettled' } as PaletteEvent),
      fc.constant({ type: 'recentsChanged', recents: [] } as PaletteEvent),
      fc.record({
        type: fc.constant('refOpened'),
        skill: fc.constant(bridgeSkill),
      }) as fc.Arbitrary<PaletteEvent>
    )
    fc.assert(
      fc.property(fc.array(events, { maxLength: 40 }), (script) => {
        const h = makeMachine()
        for (const ev of script) {
          h.run([ev])
          const s = h.state()
          // Mode domain.
          expect(['skills', 'refs', 'files']).toContain(s.mode)
          // Selection never escapes the live row count while open; a closed
          // panel resets to 0.
          if (s.open) {
            expect(s.selectedIndex).toBeGreaterThanOrEqual(0)
            expect(s.selectedIndex).toBeLessThan(Math.max(1, selectableCount(s)))
          } else {
            expect(s.selectedIndex).toBe(0)
          }
          // Recents never exceed the cap.
          expect(s.recents.length).toBeLessThanOrEqual(5)
          // The derived (rendered) skill rows always match the query.
          const q = s.query.toLowerCase().trim()
          for (const sk of filterSkills(s.skills, q)) {
            expect(
              sk.name.toLowerCase().includes(q) || sk.description.toLowerCase().includes(q)
            ).toBe(true)
          }
          // Installing keys are unique.
          expect(new Set(s.installing).size).toBe(s.installing.length)
        }
      }),
      { numRuns: 200 }
    )
  })
})
