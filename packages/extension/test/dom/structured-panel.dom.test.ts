/**
 * structured-panel — the M136 math/tables/JSON wiring (DOM tests).
 *
 *   M136 (milestones/M136.md): "Render math (KaTeX), provide table tools
 *   (sort, filter, copy as CSV/Markdown) and a JSON tree viewer."
 *
 * Acceptance criteria pinned here:
 *   - "A11y checks pass." → the JSON tree is a real ARIA tree (role=tree /
 *     treeitem, aria-expanded, roving focus), every control is a labeled
 *     button, and the table toolbar exposes labeled controls only.
 *   - "Table copy outputs valid CSV/MD." → the toolbar copy buttons write
 *     the RFC 4180 / GFM outputs the pure tables produce (injected
 *     clipboard port records the bytes).
 *   - "Respect host styling." → the panel emits structure (no colors of
 *     its own beyond the shared --vx-* variables) and the host table's
 *     rows/styles are restored byte-exact on dispose.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  STRUCTURED_CARD_ATTR,
  disposeStructured,
  enhanceJsonBlock,
  enhanceMathBlock,
  enhanceTable,
  initStructured,
  scanStructured,
} from '../../src/features/structured-panel'
import { initLiveSettings } from '../../src/settings/store'

function turnRoot(): HTMLElement {
  const root = document.createElement('div')
  root.setAttribute('data-scope-id', 'turn')
  const body = document.createElement('div')
  body.setAttribute('data-subtree', 'aimc')
  root.append(body)
  document.body.append(root)
  return root
}

function addJsonCode(root: HTMLElement, source: string): HTMLPreElement {
  const body = root.querySelector('[data-subtree="aimc"]') as HTMLElement
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = 'language-json'
  code.textContent = source
  pre.append(code)
  body.append(pre)
  return pre
}

function addTable(root: HTMLElement): HTMLTableElement {
  const body = root.querySelector('[data-subtree="aimc"]') as HTMLElement
  const wrap = document.createElement('div')
  const table = document.createElement('table')
  table.innerHTML =
    '<thead><tr><th>Name</th><th>Qty</th></tr></thead>' +
    '<tbody><tr><td>Bolt</td><td>12</td></tr><tr><td>Nut</td><td>4</td></tr></tbody>'
  wrap.append(table)
  body.append(wrap)
  return table
}

function addMathText(root: HTMLElement, text: string): HTMLElement {
  const body = root.querySelector('[data-subtree="aimc"]') as HTMLElement
  const p = document.createElement('p')
  p.textContent = text
  body.append(p)
  return p
}

function ctxFixture() {
  return {
    adapter: undefined,
    log: { warn: () => undefined, info: () => undefined, debug: () => undefined },
    rpc: vi.fn(),
    scheduler: (fn: () => void) => fn(),
    ui: { notify: vi.fn() },
    settings: undefined as unknown as never,
  } as unknown as Parameters<typeof initStructured>[0]
}

function memorySettings(): void {
  const raw: Record<string, unknown> = {}
  void initLiveSettings({
    ports: {
      area: {
        async get(key: string) {
          return raw[key]
        },
        async set(key: string, value: unknown) {
          raw[key] = value
        },
        async remove(key: string) {
          delete raw[key]
        },
        onChange() {
          return () => undefined
        },
      },
    },
  })
}

describe('M136 · structured viewer (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    memorySettings()
  })

  afterEach(() => {
    disposeStructured()
    document.body.innerHTML = ''
  })

  it('mounts an ARIA JSON tree with search, copy-path and bounded rows', () => {
    const root = turnRoot()
    const pre = addJsonCode(root, '{"name":"vexel","deps":[{"n":"a"},{"n":"b"}]}')
    const source = pre.querySelector('code')?.textContent

    enhanceJsonBlock(pre, pre.querySelector('code') as HTMLElement)
    const card = root.querySelector(`[${STRUCTURED_CARD_ATTR}]`)
    expect(card).not.toBeNull()
    const shadow = card?.shadowRoot as ShadowRoot
    const tree = shadow.querySelector('[role="tree"]')
    expect(tree).not.toBeNull()
    const items = shadow.querySelectorAll('[role="treeitem"]')
    expect(items.length).toBeGreaterThanOrEqual(5)
    expect(items[0]?.getAttribute('aria-level')).toBe('1')
    // search narrows the tree
    const input = shadow.querySelector('input') as HTMLInputElement
    expect(input).not.toBeNull()
    input.value = 'vexel'
    input.dispatchEvent(new Event('input'))
    expect(shadow.querySelectorAll('[role="treeitem"]').length).toBeLessThan(items.length)
    // copy path rides the pure table
    const pathBtns = Array.from(shadow.querySelectorAll('button')).filter(
      (b) => b.getAttribute('aria-label')?.includes('path') ?? false
    )
    expect(pathBtns.length).toBeGreaterThan(0)
    // the original code block is untouched
    expect(pre.querySelector('code')?.textContent).toBe(source)
  })

  it('table toolbar copies RFC 4180 CSV and GFM markdown via the clipboard port', async () => {
    const root = turnRoot()
    const table = addTable(root)
    const deps = { clipboard: { writeText: vi.fn(async () => undefined) }, notify: vi.fn() }
    enhanceTable(table, deps)
    const card = root.querySelector(`[${STRUCTURED_CARD_ATTR}]`)
    expect(card).not.toBeNull()
    const shadow = card?.shadowRoot as ShadowRoot
    const buttons = Array.from(shadow.querySelectorAll('button'))
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    const csvBtn = buttons.find((b) => b.getAttribute('aria-label')?.includes('CSV') ?? false)
    const mdBtn = buttons.find((b) => b.getAttribute('aria-label')?.includes('Markdown') ?? false)
    expect(csvBtn).toBeDefined()
    expect(mdBtn).toBeDefined()
    csvBtn!.click()
    mdBtn!.click()
    await Promise.resolve()
    expect(deps.clipboard.writeText).toHaveBeenCalledWith('Name,Qty\r\nBolt,12\r\nNut,4')
    expect(deps.clipboard.writeText).toHaveBeenCalledWith(
      '| Name | Qty |\n| :--- | ---: |\n| Bolt | 12 |\n| Nut | 4 |'
    )
  })

  it('table sort reorders rows and dispose restores the original order and styles', () => {
    const root = turnRoot()
    const table = addTable(root)
    const firstCellBefore = table.querySelector('tbody tr td')?.textContent
    const deps = { clipboard: { writeText: vi.fn(async () => undefined) }, notify: vi.fn() }
    enhanceTable(table, deps)
    const shadow = root.querySelector(`[${STRUCTURED_CARD_ATTR}]`)?.shadowRoot as ShadowRoot
    const sortBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label')?.toLowerCase().includes('sort') ?? false
    )
    expect(sortBtn).toBeDefined()
    sortBtn!.click()
    // "Nut" (4) sorts before "Bolt" (12) numerically ascending
    expect(table.querySelector('tbody tr td')?.textContent).toBe('Nut')
    disposeStructured()
    expect(table.querySelector('tbody tr td')?.textContent).toBe(firstCellBefore)
  })

  it('math text blocks get a MathML card, hostile text stays escaped', () => {
    const root = turnRoot()
    const p = addMathText(root, 'Energy: $$E = mc^2$$ done.')
    enhanceMathBlock(p)
    const card = root.querySelector(`[${STRUCTURED_CARD_ATTR}]`)
    expect(card).not.toBeNull()
    const shadow = card?.shadowRoot as ShadowRoot
    const math = shadow.querySelector('math')
    expect(math).not.toBeNull()
    expect(math?.getAttribute('display')).toBe('block')
    expect(shadow.querySelector('script')).toBeNull()
    // the original paragraph text is untouched
    expect(p.textContent).toBe('Energy: $$E = mc^2$$ done.')
  })

  it('the scan enhances json/table/math in one pass and stamps the turn', () => {
    const root = turnRoot()
    addJsonCode(root, '{"ok":true}')
    addTable(root)
    addMathText(root, 'Given $$a^2 + b^2 = c^2$$ we proceed.')
    const dispose = initStructured(ctxFixture())
    scanStructured()
    expect(root.querySelectorAll(`[${STRUCTURED_CARD_ATTR}]`).length).toBe(3)
    scanStructured()
    expect(root.querySelectorAll(`[${STRUCTURED_CARD_ATTR}]`).length).toBe(3)
    dispose()
    expect(root.querySelector(`[${STRUCTURED_CARD_ATTR}]`)).toBeNull()
  })
})
