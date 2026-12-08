/**
 * M60 (milestones/M60.md) — the navigation rail v2 over the thread model.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M60.md): "Rail reflects the live thread within one frame of
 * mutations." / "100% of turns navigable regardless of virtualization." /
 * "No fixed-delay refresh timers." Scope: "collapsible; search within
 * rail", "Accessible tree semantics".
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { initThreadTools } from '../../src/features/thread-tools'
import { resetSharedObserverHub } from '../../src/features/observer-hub'

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms))

const SOURCE = readFileSync(new URL('../../src/features/thread-tools.ts', import.meta.url), 'utf8')

function oneTurn(prompt: string, heading: string): string {
  return (
    '<div class="CKgc1d" data-scope-id="turn">' +
    '<div jsname="eFVkfb">' +
    prompt +
    '</div>' +
    '<div data-subtree="aimc" data-container-id="main-col">' +
    '<div role="heading" aria-level="2">' +
    heading +
    '</div>' +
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

const promptsIn = (root: ShadowRoot | null) =>
  Array.from(root?.querySelectorAll('[role="treeitem"][aria-level="1"]') ?? [])

describe('M60 — the navigation rail v2 (linkedom)', () => {
  it('reflects a new turn within one frame of the mutation (observer-driven, no timers)', async () => {
    document.body.innerHTML = threadHtml(1)
    initThreadTools()
    expect(promptsIn(railHost()).length).toBe(1)
    // The mutation alone must refresh the rail — no fixed-delay burst, no
    // Enter/click accelerator in this test.
    document.body.insertAdjacentHTML('beforeend', oneTurn('question 1', 'Setup 1'))
    await settle()
    expect(promptsIn(railHost()).length).toBe(2)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(4)
  })

  it('pin M60: no fixed-delay refresh timers remain in thread-tools', () => {
    // Acceptance criterion: "No fixed-delay refresh timers." The M0-era
    // burst (Array(150, 550, 1400, 2700) via scheduleSyncBurst) and the
    // scheduleToc setTimeout chain are gone; guard tests match code, not
    // comments (the no-feature-timers convention).
    const stripped = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
      .join('\n')
    expect(stripped).not.toContain('scheduleSyncBurst')
    expect(stripped).not.toContain('scheduleToc')
    expect(stripped).not.toContain('setTimeout')
  })

  it('groups are collapsible via the toggle and the state survives refreshes', async () => {
    document.body.innerHTML = threadHtml(2)
    initThreadTools()
    const host = railHost()
    expect(host?.querySelectorAll('[role="treeitem"]').length).toBe(4)
    const toggle = host?.querySelector('.group-toggle')
    expect(toggle).toBeTruthy()
    toggle?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle(10)
    // Collapsed: the first turn's children drop out, its prompt stays.
    const after = railHost()
    expect(after?.querySelectorAll('[role="treeitem"]').length).toBe(3)
    // A refresh (the observer deliveries fire constantly in a live thread)
    // must not resurrect the children — state keys on the stable group id.
    document.body.insertAdjacentHTML('beforeend', oneTurn('question 2', 'Setup 2'))
    await settle()
    const refreshed = railHost()
    // Turn 0 stays collapsed (1 prompt), turns 1 and 2 render prompt +
    // heading child (2 × 2) — the collapse state survived the refresh.
    const prompts = promptsIn(refreshed)
    expect(prompts.length).toBe(3)
    expect(refreshed?.querySelectorAll('[role="treeitem"]').length).toBe(5)
    expect(prompts[0]?.getAttribute('aria-expanded')).toBe('false')
  })

  it('search within rail filters over labels and filenames', async () => {
    document.body.innerHTML = threadHtml(3)
    initThreadTools()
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
    expect(railHost()?.querySelector('.rail-empty')?.textContent?.length ?? 0).toBeGreaterThan(0)
    // Clearing restores the grouped rail.
    search!.value = ''
    search!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(10)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(6)
  })

  it('handles pruned/virtualized turns without dropping their ticks', async () => {
    document.body.innerHTML = threadHtml(2)
    const root = document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')[0]!
    root.dataset.vexelPruned = '1'
    initThreadTools()
    await settle(10)
    // The detached turn still owns its prompt tick (100%-of-turns) — its
    // children are off-DOM so only the prompt surfaces.
    expect(promptsIn(railHost()).length).toBe(2)
    expect(railHost()?.querySelectorAll('[role="treeitem"]').length).toBe(3)
  })
})

afterEach(() => {
  resetSharedObserverHub()
  document.body.innerHTML = ''
})
