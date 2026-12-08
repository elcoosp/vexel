/**
 * M60 (milestones/M60.md) — the navigation rail v2 over the thread model.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M60.md): "Rail reflects the live thread within one frame of
 * mutations." / "100% of turns navigable regardless of virtualization." /
 * "No fixed-delay refresh timers." Scope: "collapsible; search within
 * rail", "Accessible tree semantics".
 *
 * The suite drives the REAL adapter over the selector-table fixture (the
 * same harness as m60-thread-rail.dom.test.ts — the pre-M60 adapterless
 * fixture in this file pre-dated the M60 rail API and drifted; it now
 * pins the current tree semantics: chevron-collapsed groups that survive
 * observer refreshes, the search filter, and the detached-turn contract
 * through the M59 index).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initThreadTools } from '../../src/features/thread-tools'
import { resetSharedObserverHub } from '../../src/features/observer-hub'
import { getShortcutCenter } from '../../src/features/shortcut-center'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))

let adapter: SiteAdapter | null = null

function oneTurn(prompt: string, heading: string): string {
  return (
    '<div class="CKgc1d" data-scope-id="turn" data-complete="true">' +
    '<div jsname="eFVkfb"><div jsname="y5v2y">' +
    prompt +
    '</div></div>' +
    '<div data-subtree="aimc" data-container-id="main-col">' +
    '<h2>' +
    heading +
    '</h2>' +
    '</div>' +
    '</div>'
  )
}

function threadHtml(count: number): string {
  let turns = ''
  for (let i = 0; i < count; i++) {
    turns += oneTurn('question ' + String(i), 'Setup ' + String(i))
  }
  return `<main>${turns}</main>`
}

function railHost(): ShadowRoot | null {
  return document.getElementById('vexel-toc-host')?.shadowRoot ?? null
}

const headRows = (root: ShadowRoot | null) =>
  Array.from(root?.querySelectorAll('[role="treeitem"][aria-level="1"]') ?? [])

beforeEach(() => {
  resetSharedObserverHub()
  Element.prototype.scrollIntoView = () => {}
  adapter = createGoogleAiModeAdapter({ doc: document })
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
  resetSharedObserverHub()
  getShortcutCenter().dispose()
  document.getElementById('vexel-toc-host')?.remove()
  document.body.replaceChildren()
})

describe('M60 — the navigation rail v2 (linkedom)', () => {
  it('reflects a new turn within one frame of the mutation (observer-driven, no timers)', async () => {
    document.body.innerHTML = threadHtml(1)
    initThreadTools({ adapter: adapter! })
    expect(headRows(railHost()).length).toBe(1)
    // The mutation alone must refresh the rail — no fixed-delay burst, no
    // Enter/click accelerator in this test.
    document.body.insertAdjacentHTML('beforeend', oneTurn('question 1', 'Setup 1'))
    await settle()
    expect(headRows(railHost()).length).toBe(2)
    // Two turns, each a prompt head with one heading child.
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(4)
  })

  it('pin M60: no fixed-delay refresh timers remain in thread-tools', () => {
    // Acceptance criterion: "No fixed-delay refresh timers." The M0-era
    // burst (Array(150, 550, 1400, 2700) via scheduleSyncBurst) and the
    // scheduleToc setTimeout chain are gone; guard tests match code, not
    // comments (the no-feature-timers convention).
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const SOURCE = readFileSync(
      new URL('../../src/features/thread-tools.ts', import.meta.url),
      'utf8'
    )
    const stripped = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
      .join('\n')
    expect(stripped).not.toContain('scheduleSyncBurst')
    expect(stripped).not.toContain('scheduleToc')
    expect(stripped).not.toContain('setTimeout')
  })

  it('groups are collapsible via the chevron and the state survives refreshes', async () => {
    document.body.innerHTML = threadHtml(2)
    initThreadTools({ adapter: adapter! })
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(4)
    const firstHead = headRows(railHost())[0] as HTMLElement
    // The collapse rides the row's chevron (the APG tree affordance): the
    // group element stays in the DOM but is hidden — visible treeitem
    // count drops by the hidden group's children, never by data loss.
    const chevron = firstHead.querySelector('.chevron')
    expect(chevron).toBeTruthy()
    const groupOf = (head: Element): HTMLElement => head.nextElementSibling as HTMLElement
    expect(groupOf(firstHead).getAttribute('role')).toBe('group')
    chevron!.dispatchEvent(new Event('click', { bubbles: true }))
    await settle(10)
    expect(firstHead.getAttribute('aria-expanded')).toBe('false')
    expect(groupOf(firstHead).hidden).toBe(true)
    // A refresh (the observer deliveries fire constantly in a live thread)
    // must not resurrect the children — state keys on the stable ordinal.
    document.body.insertAdjacentHTML('beforeend', oneTurn('question 2', 'Setup 2'))
    await settle()
    // Turn 0 stays collapsed (its group hidden), turns 1 and 2 render
    // prompt + heading child with open groups.
    const heads = headRows(railHost())
    expect(heads.length).toBe(3)
    expect(groupOf(heads[0]!).hidden).toBe(true)
    expect(heads[0]?.getAttribute('aria-expanded')).toBe('false')
    expect(groupOf(heads[1]!).hidden).toBe(false)
    expect(groupOf(heads[2]!).hidden).toBe(false)
  })

  it('search within rail filters over labels and filenames', async () => {
    document.body.innerHTML = threadHtml(3)
    initThreadTools({ adapter: adapter! })
    const search = railHost()?.querySelector('.rail-search') as HTMLInputElement | null
    expect(search).toBeTruthy()
    search!.value = 'question 2'
    search!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(10)
    // Only the matching prompt row survives the filter.
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(1)
    search!.value = 'no-such-rail-item'
    search!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(10)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(0)
    expect(railHost()?.querySelector('.no-matches')?.textContent?.length ?? 0).toBeGreaterThan(0)
    // Clearing restores the grouped rail (3 turns × prompt + heading).
    search!.value = ''
    search!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(10)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(6)
  })

  it('handles pruned/virtualized turns without dropping their ticks', async () => {
    document.body.innerHTML = threadHtml(2)
    const root = document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')[0]!
    root.dataset.vexelPruned = '1'
    initThreadTools({ adapter: adapter! })
    await settle(10)
    // The detached turn still owns its prompt tick (100%-of-turns) — its
    // children are off-DOM so only the index-backed text surfaces.
    expect(headRows(railHost()).length).toBe(2)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(3)
  })
})
