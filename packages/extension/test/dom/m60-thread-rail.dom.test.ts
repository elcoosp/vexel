/**
 * M60 (milestones/M60.md) — the navigation rail v2 on the linkedom fixture.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   "Rail reflects the live thread within one frame of mutations."
 *
 * The suite drives the REAL observer hub (linkedom MutationObserver +
 * the frame polyfill) and the REAL adapter over the selector-table
 * fixture, asserting: the tree semantics (role=tree/treeitem/group with
 * aria-level/aria-expanded), the rail items (prompts, H2/H3, code blocks
 * with filenames), the search-within-rail filter, the keyboard navigation
 * (arrows, n/p/c/C through the pure decision table), the collapsible turn
 * groups, and the detached-turn contract through the M59 index.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetSharedObserverHub } from '../../src/features/observer-hub'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'
import { buildTurnIndex, setActiveTurnIndex } from '../../src/features/turn-index'
import { initThreadTools } from '../../src/features/thread-tools'

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))

let adapter: SiteAdapter | null = null

function fixture(): void {
  document.body.innerHTML = `
    <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
      <div jsname="eFVkfb"><div jsname="y5v2y">How do I configure vite?</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>Intro prose about the config.</p>
        <h2>Plugins</h2>
        <p>Use the plugin array.</p>
        <div data-hveid="c1"><pre><code class="language-ts">// vite.config.ts
export default {}</code></pre></div>
        <h3>Build target</h3>
        <pre><code class="language-py"># scripts/build.py
print(1)</code></pre>
      </div>
    </div>
    <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-1">
      <div jsname="eFVkfb"><div jsname="y5v2y">Second question</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>A plain answer with no sections.</p>
      </div>
    </div>
  `
}

function rowsOf(host: Element | null): Element[] {
  return Array.from(host?.shadowRoot?.querySelectorAll('[role="treeitem"]') ?? [])
}

function rowLabel(row: Element): string {
  return row.querySelector('.label')?.textContent ?? ''
}

beforeEach(() => {
  resetSharedObserverHub()
  fixture()
  Element.prototype.scrollIntoView = () => {}
  adapter = createGoogleAiModeAdapter({ doc: document })
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
  document.getElementById('vexel-toc-host')?.remove()
  resetSharedObserverHub()
})

describe('M60 — the navigation rail v2 (tree semantics + items)', () => {
  it('renders the outline as a tree: prompts, H2/H3, code blocks with filenames', () => {
    const dispose = initThreadTools({ adapter: adapter! })
    const host = document.getElementById('vexel-toc-host')
    const tree = host?.shadowRoot?.querySelector('[role="tree"]')
    expect(tree).toBeTruthy()
    expect(tree?.getAttribute('aria-label')?.length ?? 0).toBeGreaterThan(0)
    const top = rowsOf(host).filter((row) => row.getAttribute('aria-level') === '1')
    // Turn 0 prompt, turn 1 prompt (the plain turn navigates by its prompt).
    expect(top.length).toBe(2)
    expect(rowLabel(top[0]!)).toBe('How do I configure vite?')
    expect(top[0]!.getAttribute('aria-expanded')).toBe('true')
    const group = top[0]!.nextElementSibling
    expect(group?.getAttribute('role')).toBe('group')
    const children = Array.from(group?.querySelectorAll('[role="treeitem"]') ?? [])
    expect(children.map(rowLabel)).toEqual([
      'Plugins',
      'vite.config.ts',
      'Build target',
      'scripts/build.py',
    ])
    expect(children.every((row) => row.getAttribute('aria-level') === '2')).toBe(true)
    expect(children[1]!.getAttribute('data-entry-id')).toBe('vexel-turn-0-block-3')
    dispose?.()
  })

  it('reflects a new turn within one frame of its mutation (observer-driven)', async () => {
    const dispose = initThreadTools({ adapter: adapter! })
    expect(rowsOf(document.getElementById('vexel-toc-host')).length).toBe(6)
    document.body.insertAdjacentHTML(
      'beforeend',
      `
      <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-2">
        <div jsname="eFVkfb"><div jsname="y5v2y">Third question</div></div>
        <div data-subtree="aimc" data-container-id="main-col"><p>Third answer.</p></div>
      </div>
    `
    )
    await settle()
    const top = rowsOf(document.getElementById('vexel-toc-host')).filter(
      (row) => row.getAttribute('aria-level') === '1'
    )
    expect(top.length).toBe(3)
    expect(rowLabel(top[2]!)).toBe('Third question')
    dispose?.()
  })

  it('searches within the rail and reports empty state', () => {
    const dispose = initThreadTools({ adapter: adapter! })
    const host = document.getElementById('vexel-toc-host')
    const search = host?.shadowRoot?.querySelector('.rail-search') as HTMLInputElement
    search.value = 'plugins'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const visible = rowsOf(host)
    expect(visible.length).toBe(1)
    expect(rowLabel(visible[0]!)).toBe('Plugins')
    search.value = 'zzz-not-there'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(
      host?.shadowRoot?.querySelector('.no-matches')?.textContent?.length ?? 0
    ).toBeGreaterThan(0)
    search.value = ''
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(rowsOf(host).length).toBe(6)
    dispose?.()
  })

  it('collapses a turn group (aria-expanded, hidden group)', () => {
    const dispose = initThreadTools({ adapter: adapter! })
    const host = document.getElementById('vexel-toc-host')
    const head = rowsOf(host)[0]!
    expect(head.getAttribute('aria-expanded')).toBe('true')
    const chevron = head.querySelector('.chevron')!
    chevron.dispatchEvent(new Event('click', { bubbles: true }))
    expect(head.getAttribute('aria-expanded')).toBe('false')
    const group = head.nextElementSibling!
    expect(group.hidden).toBe(true)
    // APG tree pattern: ArrowRight re-expands the collapsed parent.
    head.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    )
    expect(group.hidden).toBe(false)
    expect(head.getAttribute('aria-expanded')).toBe('true')
    dispose?.()
  })

  it('navigates by keyboard: arrows, next/prev prompt and code block', () => {
    const dispose = initThreadTools({ adapter: adapter! })
    const host = document.getElementById('vexel-toc-host')!
    const rows = rowsOf(host)
    const key = (row: Element, key: string): void => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
    // linkedom's shadow root does not track activeElement; the keyboard
    // contract asserts on the selection state the handlers maintain.
    const selectedId = () =>
      host.shadowRoot!.querySelector('[aria-selected="true"]')?.getAttribute('data-entry-id')
    const groupRow = (index: number): HTMLElement =>
      rows[0]!.nextElementSibling!.querySelectorAll('[role="treeitem"]')[index]! as HTMLElement
    // Roving tabindex starts on the first row; ↓ walks the visible entries
    // relative to the row the event fired on.
    const first = rows[0] as HTMLElement
    first.focus()
    key(first, 'ArrowDown')
    expect(selectedId()).toBe('vexel-turn-0-block-1')
    key(groupRow(0), 'ArrowDown')
    expect(selectedId()).toBe('vexel-turn-0-block-3')
    key(groupRow(1), 'ArrowUp')
    expect(selectedId()).toBe('vexel-turn-0-block-1')
    // `n`/`p` run next/prev prompt through the pure decision table from the
    // current selection (not the event target).
    key(groupRow(0), 'n')
    expect(selectedId()).toBe('vexel-turn-1')
    key(groupRow(0), 'p')
    expect(selectedId()).toBe('vexel-turn-0')
    // `c`/`C` run next/prev code block.
    key(groupRow(0), 'c')
    expect(selectedId()).toBe('vexel-turn-0-block-3')
    key(groupRow(0), 'c')
    expect(selectedId()).toBe('vexel-turn-0-block-5')
    key(groupRow(0), 'C')
    expect(selectedId()).toBe('vexel-turn-0-block-3')
    // Enter jumps to the turn root of the selection.
    const scrolls: Element[] = []
    Element.prototype.scrollIntoView = function () {
      scrolls.push(this as Element)
    }
    const scrolled = (): Element | undefined => scrolls.at(-1)
    key(groupRow(0), 'p')
    // Enter on the selected prompt row jumps to the turn root.
    key(rows[0]!, 'Enter')
    expect(scrolled()?.id).toBe('turn-0')
    dispose?.()
  })

  it('targets heading/code entries at their own elements', () => {
    const dispose = initThreadTools({ adapter: adapter! })
    const host = document.getElementById('vexel-toc-host')!
    const rows = rowsOf(host)
    const scrolls: Element[] = []
    Element.prototype.scrollIntoView = function () {
      scrolls.push(this as Element)
    }
    const scrolled = (): Element | undefined => scrolls.at(-1)
    const group = rows[0]!.nextElementSibling!
    const codeRow = Array.from(group.querySelectorAll('[role="treeitem"]')).find(
      (row) => row.getAttribute('data-entry-id') === 'vexel-turn-0-block-3'
    ) as HTMLElement
    codeRow.focus()
    codeRow.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    expect(scrolled()?.tagName).toBe('PRE')
    expect(scrolled()?.querySelector('code')?.className).toContain('language-ts')
    dispose?.()
  })

  it('keeps detached turns navigable through the M59 index', async () => {
    setActiveTurnIndex(buildTurnIndex(['Old detached turn about webpack', 'Second question text']))
    const root = document.querySelector('#turn-0') as HTMLElement
    root.dataset.vexelPruned = '1'
    root.textContent = ''
    const dispose = initThreadTools({ adapter: adapter! })
    await settle()
    const host = document.getElementById('vexel-toc-host')
    const top = rowsOf(host).filter((row) => row.getAttribute('aria-level') === '1')
    expect(top.length).toBe(2)
    expect(rowLabel(top[0]!)).toContain('Old detached turn about webpack')
    // The jump targets the detached root (children restore on approach).
    const scrolls: Element[] = []
    Element.prototype.scrollIntoView = function () {
      scrolls.push(this as Element)
    }
    const scrolled = (): Element | undefined => scrolls.at(-1)
    ;(top[0] as HTMLElement).focus()
    ;(top[0] as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    expect(scrolled()?.id).toBe('turn-0')
    dispose?.()
    setActiveTurnIndex(buildTurnIndex([]))
  })
})
