/**
 * M30 (milestones/M30.md) — collection primitives: Menu, Listbox, Tabs.
 *
 * "Implement the twelve primitives with WAI-ARIA patterns (listbox, menu,
 * dialog, tabs) and roving tabindex." Each collection owns its pattern's
 * roles plus roving tabindex over its slotted item children.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import '../../src/components/index'

const key = (el: Element, k: string): boolean =>
  !el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('M30 — vx-menu / vx-menu-item (menu pattern)', () => {
  function buildMenu(): { menu: HTMLElement; items: HTMLElement[] } {
    const menu = document.createElement('vx-menu') as unknown as HTMLElement
    const names = ['Review', 'Apply', 'Download']
    for (const name of names) {
      const item = document.createElement('vx-menu-item') as unknown as HTMLElement
      item.setAttribute('value', name.toLowerCase())
      item.textContent = name
      menu.appendChild(item)
    }
    document.body.appendChild(menu)
    return { menu, items: Array.from(menu.querySelectorAll('vx-menu-item')) }
  }

  it('carries the menu/menuitem roles', () => {
    const { menu, items } = buildMenu()
    expect(menu.getAttribute('role')).toBe('menu')
    for (const item of items) expect(item.getAttribute('role')).toBe('menuitem')
  })

  it('roving tabindex: the active item is tabbable, the rest are -1', () => {
    const { menu, items } = buildMenu()
    document.body.appendChild(menu)
    expect(items[0]!.getAttribute('tabindex')).toBe('0')
    expect(items[1]!.getAttribute('tabindex')).toBe('-1')
    expect(items[2]!.getAttribute('tabindex')).toBe('-1')
    key(items[1]!, 'ArrowDown')
    expect(items[0]!.getAttribute('tabindex')).toBe('-1')
    expect(items[2]!.getAttribute('tabindex')).toBe('0')
    key(items[2]!, 'ArrowDown')
    expect(items[0]!.getAttribute('tabindex')).toBe('0')
  })

  it('ArrowUp/ArrowDown/Home/End follow the WAI-ARIA menu pattern', () => {
    const { menu, items } = buildMenu()
    document.body.appendChild(menu)
    key(items[1]!, 'ArrowUp')
    expect(items[0]!.getAttribute('tabindex')).toBe('0')
    key(items[1]!, 'End')
    expect(items[2]!.getAttribute('tabindex')).toBe('0')
    key(items[2]!, 'Home')
    expect(items[0]!.getAttribute('tabindex')).toBe('0')
  })

  it('Enter on the focused item emits vx-select with its value', () => {
    const { menu, items } = buildMenu()
    const seen: string[] = []
    menu.addEventListener('vx-select', (e) => seen.push((e as CustomEvent).detail.value))
    document.body.appendChild(menu)
    key(items[1]!, 'Enter')
    expect(seen).toEqual(['apply'])
  })

  it('Escape emits vx-close', () => {
    const { menu } = buildMenu()
    let closed = 0
    menu.addEventListener('vx-close', () => closed++)
    document.body.appendChild(menu)
    key(menu, 'Escape')
    expect(closed).toBe(1)
  })

  it('disabled items are skipped by the arrow keys', () => {
    const { menu, items } = buildMenu()
    items[1]!.setAttribute('disabled', '')
    document.body.appendChild(menu)
    key(items[0]!, 'ArrowDown')
    expect(items[2]!.getAttribute('tabindex')).toBe('0')
    expect(items[1]!.getAttribute('tabindex')).toBe('-1')
  })
})

describe('M30 — vx-listbox / vx-option (listbox pattern)', () => {
  function buildListbox(multiple = false): { list: HTMLElement; options: HTMLElement[] } {
    const list = document.createElement('vx-listbox') as unknown as HTMLElement
    if (multiple) list.setAttribute('multiple', '')
    for (const name of ['src/a.ts', 'src/b.ts', 'src/c.ts']) {
      const opt = document.createElement('vx-option') as unknown as HTMLElement
      opt.setAttribute('value', name)
      opt.textContent = name
      list.appendChild(opt)
    }
    document.body.appendChild(list)
    return { list, options: Array.from(list.querySelectorAll('vx-option')) }
  }

  it('carries the listbox/option roles with aria-selected state', () => {
    const { list, options } = buildListbox()
    expect(list.getAttribute('role')).toBe('listbox')
    for (const opt of options) {
      expect(opt.getAttribute('role')).toBe('option')
      expect(opt.getAttribute('aria-selected')).toBe('false')
    }
  })

  it('roving tabindex + arrow keys move the active option', () => {
    const { options } = buildListbox()
    expect(options[0]!.getAttribute('tabindex')).toBe('0')
    key(options[0]!, 'ArrowDown')
    expect(options[1]!.getAttribute('tabindex')).toBe('0')
    expect(options[0]!.getAttribute('tabindex')).toBe('-1')
  })

  it('Enter selects the active option and emits vx-change', () => {
    const { list, options } = buildListbox()
    const seen: Array<{ index: number; value: string }> = []
    list.addEventListener('vx-change', (e) => seen.push((e as CustomEvent).detail))
    document.body.appendChild(list)
    key(options[1]!, 'Enter')
    expect(options[1]!.getAttribute('aria-selected')).toBe('true')
    expect(seen).toEqual([{ index: 1, value: 'src/b.ts' }])
  })

  it('activeIndex is drivable programmatically (host-owned navigation)', () => {
    const { list, options } = buildListbox()
    const vx = list as unknown as { activeIndex: number }
    vx.activeIndex = 2
    expect(options[2]!.getAttribute('tabindex')).toBe('0')
    key(options[2]!, 'Enter')
    expect(options[2]!.getAttribute('aria-selected')).toBe('true')
  })

  it('multiple listboxes toggle selections with aria-multiselectable', () => {
    const { list, options } = buildListbox(true)
    expect(list.getAttribute('aria-multiselectable')).toBe('true')
    key(options[0]!, 'Enter')
    key(options[1]!, 'Enter')
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    expect(options[1]!.getAttribute('aria-selected')).toBe('true')
  })
})

describe('M30 — vx-tabs / vx-tab / vx-tab-panel (tabs pattern)', () => {
  function buildTabs(): { tabs: HTMLElement; tabEls: HTMLElement[]; panels: HTMLElement[] } {
    const tabs = document.createElement('vx-tabs') as unknown as HTMLElement
    const panels: HTMLElement[] = []
    const names = ['skills', 'files']
    for (const name of names) {
      const tab = document.createElement('vx-tab') as unknown as HTMLElement
      tab.setAttribute('name', name)
      tab.setAttribute('panel', 'panel-' + name)
      tab.textContent = name
      tabs.appendChild(tab)
      const panel = document.createElement('vx-tab-panel') as unknown as HTMLElement
      panel.setAttribute('name', 'panel-' + name)
      panel.textContent = name + ' content'
      document.body.appendChild(panel)
      panels.push(panel)
    }
    document.body.appendChild(tabs)
    return {
      tabs,
      tabEls: Array.from(tabs.querySelectorAll('vx-tab')),
      panels,
    }
  }

  it('carries the tablist/tab/tabpanel roles with aria-selected', () => {
    const { tabs, tabEls, panels } = buildTabs()
    expect(tabs.getAttribute('role')).toBe('tablist')
    expect(tabEls[0]!.getAttribute('role')).toBe('tab')
    expect(tabEls[0]!.getAttribute('aria-selected')).toBe('true')
    expect(tabEls[1]!.getAttribute('aria-selected')).toBe('false')
    for (const p of panels) expect(p.getAttribute('role')).toBe('tabpanel')
  })

  it('tabs reference their panels (aria-controls) and panels point back', () => {
    const { tabEls, panels } = buildTabs()
    expect(tabEls[0]!.getAttribute('aria-controls')).toBe('panel-skills')
    expect(panels[0]!.getAttribute('aria-labelledby')).toBe(tabEls[0]!.id)
  })

  it('ArrowRight/ArrowLeft move and auto-activate (roving tabindex)', () => {
    const { tabEls } = buildTabs()
    key(tabEls[0]!, 'ArrowRight')
    expect(tabEls[1]!.getAttribute('aria-selected')).toBe('true')
    expect(tabEls[1]!.getAttribute('tabindex')).toBe('0')
    expect(tabEls[0]!.getAttribute('tabindex')).toBe('-1')
    key(tabEls[1]!, 'ArrowLeft')
    expect(tabEls[0]!.getAttribute('aria-selected')).toBe('true')
  })

  it('selection emits vx-change and toggles panel visibility (hidden attr)', () => {
    const { tabs, tabEls, panels } = buildTabs()
    const seen: Array<{ index: number; name: string }> = []
    tabs.addEventListener('vx-change', (e) => seen.push((e as CustomEvent).detail))
    document.body.appendChild(tabs)
    expect(panels[0]!.hasAttribute('hidden')).toBe(false)
    expect(panels[1]!.hasAttribute('hidden')).toBe(true)
    key(tabEls[0]!, 'ArrowRight')
    expect(seen).toEqual([{ index: 1, name: 'files' }])
    expect(panels[0]!.hasAttribute('hidden')).toBe(true)
    expect(panels[1]!.hasAttribute('hidden')).toBe(false)
  })

  it('selectedTab is settable programmatically (the palette drives it)', () => {
    const { tabs, tabEls } = buildTabs()
    const vx = tabs as unknown as { selectedTab: number }
    vx.selectedTab = 1
    expect(tabEls[1]!.getAttribute('aria-selected')).toBe('true')
  })
})
