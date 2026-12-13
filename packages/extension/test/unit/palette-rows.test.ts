/**
 * M34 (milestones/M34.md) — the pure row model and the virtualized window.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "View: palette-ui on primitives; virtualized list for > 200 items."
 *
 * `buildRows` is the single source of the selectable order (recents section,
 * parent row, browse rows, skills + remote section, refs) — the view renders
 * descriptors, keyboard/pointer selection indexes into the same list, and the
 * windower caps rendered rows above 200 items.
 */
import { describe, expect, it } from 'vitest'
import { buildRows, computeWindow } from '../../src/features/palette/rows'
import type { PaletteState } from '../../src/features/palette/machine'
import type { BrowseEntry, SkillItem } from '../../src/features/palette-ui'

const skill = (over: Partial<SkillItem> & { id: string; name: string }): SkillItem => ({
  description: 'the ' + over.id + ' skill',
  smartLength: 120,
  fullLength: 340,
  refCount: 0,
  ...over,
})

function baseState(over: Partial<PaletteState> = {}): PaletteState {
  return {
    open: true,
    mode: 'files',
    query: '',
    tokenLen: 0,
    status: 'ready',
    errorMessage: null,
    skills: [],
    remoteSkills: [],
    remoteSearching: false,
    filteredSkills: [],
    activeSkill: null,
    refs: [],
    browse: [],
    dir: '',
    rootLabel: '~',
    zeroServerFs: false,
    recents: [],
    selectedIndex: 0,
    installing: [],
    removing: [],
    confirmDeleteId: null,
    selectedPaths: [],
    preview: null,
    ...over,
  }
}

describe('M34 — buildRows (single selectable order)', () => {
  it('files mode: at a non-root dir the parent row comes first and recents hide', () => {
    const entries: BrowseEntry[] = [
      { name: '.. (Parent folder)', relPath: 'src', isDir: true },
      { name: 'util.ts', relPath: 'util.ts', isDir: false },
    ]
    const rows = buildRows(
      baseState({
        dir: 'src/lib',
        browse: entries,
        // Recents only surface at the root (parity with the closure's
        // getActiveRecentEntries guard).
        recents: [{ name: 'old.ts', relPath: 'old.ts', isDir: false }],
      })
    )
    const items = rows.filter((r) => r.kind === 'item')
    expect(items[0]).toMatchObject({ title: '.. (Parent folder)', section: 'browse' })
    expect(items[1]).toMatchObject({ title: 'util.ts', section: 'browse' })
    expect(rows.filter((r) => r.kind === 'section')).toEqual([])
  })

  it('files mode: recents dedupe against browse rows at the root dir', () => {
    const rows = buildRows(
      baseState({
        dir: '',
        browse: [
          { name: 'config.ts', relPath: 'config.ts', isDir: false },
          { name: 'src', relPath: 'src', isDir: true },
        ],
        recents: [{ name: 'config.ts', relPath: 'config.ts', isDir: false }],
      })
    )
    const items = rows.filter((r) => r.kind === 'item')
    expect(items.map((r) => (r.kind === 'item' ? r.title : ''))).toEqual(['config.ts', 'src'])
    expect(items[0]).toMatchObject({ section: 'recent' })
    expect(items[1]).toMatchObject({ section: 'browse' })
  })

  it('files mode: the git-diff row carries the git badge and the pack action', () => {
    const rows = buildRows(
      baseState({
        browse: [{ name: 'Git diff', relPath: '__git_diff__', isDir: false }],
      })
    )
    expect(rows[0]).toMatchObject({
      kind: 'item',
      id: '__git_diff__',
      badge: 'Git',
      action: 'pack-git-diff',
    })
  })

  it('skills mode: local rows then the remote section with install actions', () => {
    const rows = buildRows(
      baseState({
        mode: 'skills',
        skills: [skill({ id: 'rev', name: 'review-pr' })],
        filteredSkills: [skill({ id: 'rev', name: 'review-pr' })],
        remoteSkills: [{ id: 'r1', name: 'docker-helper', repo: 'elcoosp/skills' }],
        remoteSearching: false,
      })
    )
    const items = rows.filter((r) => r.kind === 'item')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ kind: 'item', title: 'review-pr', icon: 'skill' })
    expect(items[1]).toMatchObject({
      kind: 'item',
      title: 'docker-helper',
      icon: 'remote-skill',
      action: 'install',
    })
    expect(rows.some((r) => r.kind === 'section' && r.id === 'remote')).toBe(true)
  })

  it('skills mode: the remote search placeholder row shows while searching with no results', () => {
    const rows = buildRows(
      baseState({
        mode: 'skills',
        filteredSkills: [],
        remoteSkills: [],
        remoteSearching: true,
      })
    )
    expect(rows.some((r) => r.kind === 'section' && r.searching === true)).toBe(true)
    expect(rows.filter((r) => r.kind === 'item')).toHaveLength(0)
  })

  it('skills mode: quarantined rows carry the review action and the quarantine badge', () => {
    const rows = buildRows(
      baseState({
        mode: 'skills',
        filteredSkills: [skill({ id: 'wsl', name: 'wsl-setup', quarantined: true })],
      })
    )
    expect(rows[0]).toMatchObject({ kind: 'item', action: 'review', badge: 'quarantine' })
  })

  it('skills mode: non-builtin rows carry the uninstall action, confirm state included', () => {
    const rows = buildRows(
      baseState({
        mode: 'skills',
        filteredSkills: [skill({ id: 'wsl', name: 'wsl-setup' })],
        confirmDeleteId: 'wsl',
      })
    )
    expect(rows[0]).toMatchObject({ kind: 'item', action: 'uninstall-confirm' })
  })

  it('refs mode: rows come from the active skill refs with size badges', () => {
    const rows = buildRows(
      baseState({
        mode: 'refs',
        activeSkill: skill({
          id: 'wsl',
          name: 'wsl-setup',
          refCount: 1,
          refMeta: [{ relPath: 'references/steps.md', length: 500 }],
        }),
        refs: [{ relPath: 'references/steps.md', length: 500 }],
      })
    )
    expect(rows[0]).toMatchObject({
      kind: 'item',
      title: 'references/steps.md',
      badge: '500 c',
      icon: 'ref',
    })
  })
})

describe('M34 — computeWindow (virtualized list for > 200 items)', () => {
  const many = (n: number) =>
    buildRows(
      baseState({
        browse: Array.from({ length: n }, (_, i) => ({
          name: 'f' + i + '.ts',
          relPath: 'f' + i + '.ts',
          isDir: false,
        })),
      })
    )

  it('lists at or under 200 items render in full (no behavior change)', () => {
    const rows = many(200)
    const win = computeWindow(rows, { viewport: 280, scrollTop: 0, rowHeight: 44 })
    expect(win.start).toBe(0)
    expect(win.end).toBe(rows.length)
    expect(win.padTop).toBe(0)
    expect(win.padBottom).toBe(0)
  })

  it('lists above 200 items render only the visible window plus overscan', () => {
    const rows = many(400)
    // The synthetic recents/parent/section rows are absent; 400 item rows.
    const itemRows = rows.filter((r) => r.kind === 'item').length
    expect(itemRows).toBe(400)
    const win = computeWindow(rows, { viewport: 280, scrollTop: 880, rowHeight: 44 })
    expect(win.end - win.start).toBeLessThan(rows.length)
    expect(win.padTop).toBe(win.start * 44)
    expect(win.padBottom).toBe((rows.length - win.end) * 44)
    // The selected row is always inside the rendered window.
    const selected = rows.findIndex((r) => r.kind === 'item' && r.index === 300)
    const at = computeWindow(rows, { viewport: 280, scrollTop: 44 * 300, rowHeight: 44 })
    expect(at.start).toBeLessThanOrEqual(selected)
    expect(at.end).toBeGreaterThan(selected)
  })
})

// M90 (milestones/M90.md): "Verified publishers via signed manifests
// (sigstore/minisign) and badge UI." — the remote row carries the
// verification state; only manifest-verified rows badge as verified.
describe('M90 — the remote-skill verified badge', () => {
  it('verified remote rows carry badgeParts.verified; unsigned do not', () => {
    const rows = buildRows(
      baseState({
        mode: 'skills',
        remoteSkills: [
          {
            id: 'a',
            name: 'verified-skill',
            repo: 'acme/skills',
            installs: '2.5K',
            verification: 'verified',
          },
          { id: 'b', name: 'unsigned-skill', repo: 'ghost/skills', installs: '10' },
        ],
      })
    )
    const verified = rows.find((r) => r.kind === 'item' && r.title === 'verified-skill')
    expect(verified).toMatchObject({
      kind: 'item',
      badgeParts: { repo: 'acme/skills', verified: true },
    })
    const unsigned = rows.find((r) => r.kind === 'item' && r.title === 'unsigned-skill')
    if (unsigned?.kind !== 'item') throw new Error('unsigned row missing')
    expect(unsigned.badgeParts?.verified ?? false).toBe(false)
  })
})
