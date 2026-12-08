/**
 * M62 (milestones/M62.md) — the copy actions wired into the navigation
 * rail v2: the per-turn hover affordance opens the copy menu, the menu
 * writes through the clipboard fallbacks, and the two new global
 * shortcuts ("Keyboard shortcuts" scope task) copy the active turn — plain
 * or as a prompt-ready context block.
 *
 * The suite drives the REAL adapter over the selector-table fixture (the
 * same harness as m60-thread-rail.dom.test.ts), so the copy model reads
 * the M49 response model exactly as it does on the live page.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetSharedObserverHub } from '../../src/features/observer-hub'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'
import { initThreadTools } from '../../src/features/thread-tools'
import { getShortcutCenter } from '../../src/features/shortcut-center'

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))

let adapter: SiteAdapter | null = null
let written: string[] = []

function fixture(): void {
  document.body.innerHTML = `
    <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
      <div jsname="eFVkfb"><div jsname="y5v2y">How do I configure vite?</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <h2>Plugins</h2>
        <p>Use the plugin array.</p>
        <div data-hveid="c1"><pre><code class="language-ts">const answer = 42</code></pre></div>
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

function railHost(): ShadowRoot | null {
  return document.getElementById('vexel-toc-host')?.shadowRoot ?? null
}

function menuItems(): string[] {
  return Array.from(railHost()?.querySelectorAll('[role="menuitem"]') ?? []).map(
    (item) => item.textContent ?? ''
  )
}

beforeEach(() => {
  resetSharedObserverHub()
  fixture()
  Element.prototype.scrollIntoView = () => {}
  adapter = createGoogleAiModeAdapter({ doc: document })
  written = []
  const nav = globalThis.navigator as unknown as {
    clipboard: { writeText: (t: string) => Promise<void> }
  }
  nav.clipboard = {
    writeText: async (text: string) => {
      written.push(text)
    },
  }
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
  resetSharedObserverHub()
  getShortcutCenter().dispose()
  document.getElementById('vexel-toc-host')?.remove()
  document.body.replaceChildren()
})

describe('M62 — the rail copy affordances (linkedom)', () => {
  it('every turn head carries the hover affordance; it offers the per-turn actions', async () => {
    initThreadTools({ adapter: adapter! })
    const copyBtns = railHost()?.querySelectorAll('.row .copy-btn') ?? []
    // Turn 0 head + turn 0 code row + turn 1 head (heading children have none).
    expect(copyBtns.length).toBe(3)
    copyBtns[0]!.dispatchEvent(new Event('click', { bubbles: true }))
    const menu = railHost()?.querySelector('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(menuItems()).toEqual([
      'Copy turn',
      'Copy answer',
      'Copy prompt',
      'Copy code',
      'Copy as context',
    ])
    // Escape closes the menu.
    const first = menu?.querySelector('[role="menuitem"]')
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(railHost()?.querySelector('[role="menu"]')).toBeNull()
  })

  it('code rows offer the raw code copy and copy the exact block', async () => {
    initThreadTools({ adapter: adapter! })
    // Turn 0: prompt head + heading child + code child → three affordances.
    const copyBtns = railHost()?.querySelectorAll('.row .copy-btn') ?? []
    expect(copyBtns.length).toBe(3)
    copyBtns[1]!.dispatchEvent(new Event('click', { bubbles: true }))
    const copyCode = Array.from(railHost()?.querySelectorAll('[role="menuitem"]') ?? []).find(
      (item) => item.textContent === 'Copy code'
    )
    expect(copyCode).toBeTruthy()
    copyCode!.dispatchEvent(new Event('click', { bubbles: true }))
    await settle(10)
    expect(written).toEqual(['const answer = 42'])
  })

  it('the menu "Copy answer" writes the clean Markdown of that turn', async () => {
    initThreadTools({ adapter: adapter! })
    ;(railHost()?.querySelector('.row .copy-btn') as HTMLElement | null)?.dispatchEvent(
      new Event('click', { bubbles: true })
    )
    const copyAnswer = Array.from(railHost()?.querySelectorAll('[role="menuitem"]') ?? []).find(
      (item) => item.textContent === 'Copy answer'
    )
    copyAnswer!.dispatchEvent(new Event('click', { bubbles: true }))
    await settle(10)
    expect(written).toEqual([
      '## Plugins\n\nUse the plugin array.\n\n```ts\nconst answer = 42\n```',
    ])
  })

  it('Alt+Shift+C copies the last turn when nothing is active; Alt+Shift+X copies the context block', async () => {
    initThreadTools({ adapter: adapter! })
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        bubbles: true,
      })
    )
    await settle(10)
    expect(written.length).toBe(1)
    expect(written[0]).toBe('Second question\n\nA plain answer with no sections.')
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'x',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        bubbles: true,
      })
    )
    await settle(10)
    expect(written.length).toBe(2)
    expect(written[1]).toContain('#### File: vexel-turn-0001.md')
  })

  it('a copy menu that is already open closes before another opens', async () => {
    initThreadTools({ adapter: adapter! })
    const copyBtns = railHost()?.querySelectorAll('.row .copy-btn') ?? []
    copyBtns[0]!.dispatchEvent(new Event('click', { bubbles: true }))
    expect(railHost()?.querySelectorAll('[role="menu"]').length).toBe(1)
    copyBtns[1]!.dispatchEvent(new Event('click', { bubbles: true }))
    expect(railHost()?.querySelectorAll('[role="menu"]').length).toBe(1)
  })
})
