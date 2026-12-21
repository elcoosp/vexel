/**
 * M30 (milestones/M30.md) task 1 — "Base `VxElement` with reactive props,
 * event typing and `adoptedStyleSheets`."
 *
 * The registry pins the twelve primitives and the WAI-ARIA pattern families
 * ("Implement the twelve primitives with WAI-ARIA patterns (listbox, menu,
 * dialog, tabs) and roving tabindex").
 */
import { describe, expect, it } from 'vitest'
import { VxElement, defineVxElement } from '../../src/components/base'
import '../../src/components/index'

interface ReactiveTestElement extends VxElement {
  greeting: string
  count: number
  flag: boolean
}

const TAG = 'vx-base-test'

class ReactiveTestElementImpl extends VxElement {
  static override vxProps = {
    greeting: { type: 'string', reflect: true, default: 'hi' },
    count: { type: 'number', reflect: true, default: 0 },
    flag: { type: 'boolean', reflect: true },
  } as const
}

if (!customElements.get(TAG)) customElements.define(TAG, ReactiveTestElementImpl)

const make = (): ReactiveTestElement =>
  document.createElement(TAG) as unknown as ReactiveTestElement

describe('M30 — VxElement reactive props', () => {
  it('applies declared defaults', () => {
    const el = make()
    expect(el.greeting).toBe('hi')
    expect(el.count).toBe(0)
    expect(el.flag).toBe(false)
  })

  it('coerces attributes to the declared property type', () => {
    const el = make()
    el.setAttribute('greeting', 'yo')
    el.setAttribute('count', '42')
    el.setAttribute('flag', '')
    expect(el.greeting).toBe('yo')
    expect(el.count).toBe(42)
    expect(el.flag).toBe(true)
  })

  it('reflects property writes back to attributes', () => {
    const el = make()
    el.greeting = 'hey'
    el.count = 7
    el.flag = true
    expect(el.getAttribute('greeting')).toBe('hey')
    expect(el.getAttribute('count')).toBe('7')
    expect(el.hasAttribute('flag')).toBe(true)
    el.flag = false
    expect(el.hasAttribute('flag')).toBe(false)
  })

  it('renders into an open shadow root that adopts the shared theme sheet', () => {
    const el = make() as unknown as HTMLElement & { shadowRoot: ShadowRoot }
    document.body.appendChild(el)
    expect(el.shadowRoot).toBeTruthy()
    // adoptedStyleSheets when constructable sheets exist (happy-dom), else a
    // theme <style> fallback — either way the tokens reach the shadow root.
    const adopted = el.shadowRoot.adoptedStyleSheets
    const fallbackStyle = el.shadowRoot.querySelector('style[data-vexel-theme-sheet]')
    expect(adopted.length > 0 || fallbackStyle !== null).toBe(true)
    el.remove()
  })

  it('emits composed CustomEvents with typed detail', () => {
    const el = make() as unknown as VxElement
    let seen: { type: string; detail: unknown; composed: boolean; bubbles: boolean } | null = null
    el.addEventListener('vx-test', (e: Event) => {
      const ce = e as CustomEvent
      seen = { type: ce.type, detail: ce.detail, composed: ce.composed, bubbles: ce.bubbles }
    })
    el.emit('vx-test', { value: 3 })
    expect(seen).not.toBeNull()
    expect(seen!.type).toBe('vx-test')
    expect(seen!.detail).toEqual({ value: 3 })
    expect(seen!.composed).toBe(true)
    expect(seen!.bubbles).toBe(true)
  })
})

describe('M30 — the twelve primitives are registered custom elements', () => {
  const TWELVE = [
    'vx-button',
    'vx-icon-button',
    'vx-menu',
    'vx-menu-item',
    'vx-listbox',
    'vx-option',
    'vx-popover',
    'vx-dialog',
    'vx-tooltip',
    'vx-toast',
    'vx-toast-host',
    'vx-tabs',
    'vx-tab',
    'vx-tab-panel',
    'vx-input',
    'vx-switch',
    'vx-chip',
  ]
  it('every primitive tag is registered (Menu/Listbox/Tabs ship their item elements)', () => {
    for (const tag of TWELVE) {
      expect(customElements.get(tag), tag).toBeDefined()
    }
  })
})

describe('M30 — defineVxElement realm guard', () => {
  it('is a no-op when customElements is absent or null (content-script isolated worlds)', () => {
    // Chromium exposes NO custom-element registry in an isolated content-script
    // world (customElements is null) and a DOM-less node process has none either.
    // Registering there must never throw: the palette/boot chunk imports the
    // primitives that self-register at module evaluation.
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'customElements')
    Object.defineProperty(globalThis, 'customElements', { value: null, configurable: true })
    try {
      expect(() =>
        defineVxElement('vx-realm-guard-probe', class extends HTMLElement {})
      ).not.toThrow()
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'customElements', descriptor)
      else delete (globalThis as { customElements?: unknown }).customElements
    }
    expect(customElements.get('vx-realm-guard-probe')).toBeUndefined()
  })
})
