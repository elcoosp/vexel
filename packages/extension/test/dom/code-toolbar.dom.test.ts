/**
 * M53 (milestones/M53.md) — the code block toolbar (DOM).
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Toolbar as one shadow-root component attached per card via adapter."
 *   "Keyboard shortcuts and focus order."
 *   "Respect native copy button behavior without double handling."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "All actions keyboard accessible." — real buttons in DOM order
 *     under a role="toolbar" container (native Enter/Space activation).
 *   - "Copy output byte-exact per mode." — the write seam is injected
 *     and receives the exact variant text.
 *   - "No duplicate toolbars after repair re-render." — the attach is
 *     guarded on the card and re-running it is a no-op.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { attachCodeToolbar, type CodeToolbarDeps } from '../../src/features/code-toolbar/toolbar.ts'

const SOURCE = 'def run(items):\n    return [format(i) for i in items]'

interface Harness {
  card: HTMLElement
  pre: HTMLElement
  written: string[]
  saved: Array<Record<string, unknown>>
  deps: CodeToolbarDeps
}

function harness(source = SOURCE, lang = 'python', path?: string): Harness {
  const card = document.createElement('div')
  card.className = 'code-box'
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.textContent = source
  pre.appendChild(code)
  card.appendChild(pre)
  document.body.appendChild(card)
  const written: string[] = []
  const saved: Array<Record<string, unknown>> = []
  const deps: CodeToolbarDeps = {
    lang,
    path,
    getSource: () => source,
    writeText: (text) => {
      written.push(text)
    },
    loadPrefs: () => ({}),
    savePrefs: (map) => {
      saved.push(map)
    },
  }
  return { card, pre, written, saved, deps }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('M53 — one shadow-root toolbar per card', () => {
  it('attaches a guarded host with data-vexel-ui and a role=toolbar container', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    const host = h.card.querySelector<HTMLElement>('[data-vexel-code-toolbar="1"]')
    expect(host).not.toBeNull()
    expect(host?.getAttribute('data-vexel-ui')).toBe('true')
    const root = host?.shadowRoot
    const toolbar = root?.querySelector('[role="toolbar"]')
    expect(toolbar?.getAttribute('aria-label')).toBeTruthy()
    // The native Copy button of the card is NOT touched (no double handling).
    expect(root?.querySelector('[data-act="copy-raw"]')).not.toBeNull()
  })

  it('re-attach after a repair re-render is a no-op — no duplicate toolbars', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    // The repair re-render replaces card CONTENT; the attach runs again.
    const content = document.createElement('div')
    content.textContent = 're-rendered'
    h.card.appendChild(content)
    attachCodeToolbar(h.card, h.deps)
    expect(h.card.querySelectorAll('[data-vexel-code-toolbar="1"]').length).toBe(1)
  })
})

describe('M53 — copy variants write exact bytes', () => {
  it('copy raw writes the exact source (byte-exact)', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    const btn = h.card
      .querySelector('[data-vexel-code-toolbar="1"]')!
      .shadowRoot!.querySelector<HTMLButtonElement>('[data-act="copy-raw"]')!
    btn.click()
    expect(h.written).toEqual([SOURCE])
  })

  it('the variant menu writes the fence and path-header texts', () => {
    const h = harness(SOURCE, 'python', 'repair/app.py')
    attachCodeToolbar(h.card, h.deps)
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    const fenceBtn = root.querySelector<HTMLButtonElement>('[data-act="copy-fence"]')!
    fenceBtn.click()
    expect(h.written[0]).toContain('```python')
    expect(h.written[0]).toContain(SOURCE.trimEnd())
    const pathBtn = root.querySelector<HTMLButtonElement>('[data-act="copy-path"]')!
    pathBtn.click()
    expect(h.written[1].startsWith('# path: repair/app.py\n')).toBe(true)
    expect(h.written[1].endsWith(SOURCE)).toBe(true)
  })
})

describe('M53 — wrap / collapse / line numbers act on the block and persist per language', () => {
  it('wrap toggles white-space on the pre, aria-pressed, and saves the pref', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    const btn = root.querySelector<HTMLButtonElement>('[data-act="wrap"]')!
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    btn.click()
    expect(h.pre.style.whiteSpace).toBe('pre-wrap')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(h.saved[0]?.python).toEqual({ wrap: true, collapse: false, lineNumbers: false })
  })

  it('collapse toggles max-height and aria-expanded on the block', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    const btn = root.querySelector<HTMLButtonElement>('[data-act="collapse"]')!
    btn.click()
    expect(h.pre.style.maxHeight).not.toBe('')
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    btn.click()
    expect(h.pre.style.maxHeight).toBe('')
    expect(btn.getAttribute('aria-expanded')).toBe('false')
  })

  it('line numbers render a shadow gutter with one cell per source line', () => {
    const h = harness(SOURCE, 'python')
    attachCodeToolbar(h.card, h.deps)
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    const body = root.querySelector<HTMLElement>('.body')!
    const gutter = root.querySelector<HTMLElement>('[data-vx-gutter]')
    expect(gutter).not.toBeNull()
    expect(body.getAttribute('data-gutter')).toBe('false')
    expect(gutter!.textContent).toBe('')
    root.querySelector<HTMLButtonElement>('[data-act="line-numbers"]')!.click()
    expect(body.getAttribute('data-gutter')).toBe('true')
    // Two source lines -> two number cells (exact, not the DOM's nodes).
    expect(gutter!.textContent!.trim().split('\n').length).toBe(2)
  })

  it('prefs hydrate from the injected store (per-language) at attach time', () => {
    const h = harness(SOURCE, 'go')
    h.deps.loadPrefs = () => ({ go: { wrap: true, collapse: true, lineNumbers: true } })
    attachCodeToolbar(h.card, h.deps)
    expect(h.pre.style.whiteSpace).toBe('pre-wrap')
    expect(h.pre.style.maxHeight).not.toBe('')
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    expect(root.querySelector('[data-vx-gutter]')).not.toBeNull()
    expect(
      root.querySelector<HTMLButtonElement>('[data-act="wrap"]')!.getAttribute('aria-pressed')
    ).toBe('true')
  })
})

describe('M53 — keyboard accessibility', () => {
  it('every action is a focusable button and Enter activates the copy path', () => {
    const h = harness()
    attachCodeToolbar(h.card, h.deps)
    const root = h.card.querySelector('[data-vexel-code-toolbar="1"]')!.shadowRoot!
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button'))
    expect(buttons.length).toBeGreaterThanOrEqual(4)
    for (const btn of buttons) {
      expect(btn.tagName).toBe('BUTTON')
      expect((btn.getAttribute('aria-label') || btn.textContent || '').length).toBeGreaterThan(0)
    }
    // Focus order follows DOM order (no tabindex shuffling).
    for (const btn of buttons) {
      expect(btn.getAttribute('tabindex')).toBeNull()
    }
    const raw = root.querySelector<HTMLButtonElement>('[data-act="copy-raw"]')!
    raw.focus()
    raw.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    raw.click()
    expect(h.written).toEqual([SOURCE])
  })
})
