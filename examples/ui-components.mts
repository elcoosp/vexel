/**
 * M30 example — the Shadow-DOM primitive library and the position engine.
 *
 * Walks the seam M30 adds, dependency-free: `VxElement` reactive props
 * (attribute ⇄ property with typed coercion), the twelve WAI-ARIA
 * primitives (button, icon-button, menu, listbox, popover, dialog,
 * tooltip, toast, tabs, input, switch, chip), roving-tabindex keyboard
 * patterns driven headlessly, and the positioning engine's
 * flip/shift/size + sticky-region math as pure rect functions. The DOM
 * half runs on linkedom globals (installed before the component import),
 * the same shape the dom suites drive.
 *
 * Run: node examples/ui-components.mts
 */
import { parseHTML } from 'linkedom'

// Realm setup FIRST: the primitives register against the global registry
// that exists when their module evaluates, and the component runtime
// references the standard DOM classes — install linkedom's, like
// packages/extension/test/setup-linkedom.ts does.
const dom = parseHTML('<!doctype html><html><head></head><body><main></main></body></html>')
const install: Record<string, unknown> = {
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Text: dom.Text,
  DocumentFragment: dom.DocumentFragment,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  HTMLSlotElement: dom.HTMLSlotElement,
  ShadowRoot: dom.ShadowRoot,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  MutationObserver: dom.MutationObserver,
}
for (const [k, v] of Object.entries(install)) {
  if (typeof v === 'function') (globalThis as Record<string, unknown>)[k] = v
}
;(globalThis as Record<string, unknown>).customElements = dom.window.customElements
// linkedom has no KeyboardEvent (setup-linkedom.ts mocks one over Event).
const LinkedomEvent = dom.Event as unknown as new (t: string) => Event
class RealmKeyboardEvent extends LinkedomEvent {
  key: string
  constructor(key: string) {
    super('keydown')
    this.key = key
  }
}
;(globalThis as Record<string, unknown>).KeyboardEvent = RealmKeyboardEvent

const { computePosition, oppositePlacement } = await import('../packages/ui/src/index.ts')
await import('../packages/ui/src/index.ts')

const doc = dom.document as unknown as Document

// 1. The twelve primitive families are registered custom elements.
const FAMILIES = [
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
const registered = FAMILIES.filter((tag) => dom.window.customElements.get(tag))
console.log(
  'registered primitive tags: ' +
    String(registered.length) +
    '/' +
    String(FAMILIES.length) +
    ' (button, icon-button, menu, listbox, popover, dialog, tooltip, toast, tabs, input, switch, chip)'
)

// 2. Reactive props: attribute ⇄ property with typed coercion + reflection.
const chip = doc.createElement('vx-chip') as unknown as HTMLElement & {
  selectable: boolean
  selected: boolean
}
chip.setAttribute('selectable', '')
chip.setAttribute('label', 'review-pr')
chip.textContent = '/review-pr'
doc.body.appendChild(chip)
const selectEvents: boolean[] = []
chip.addEventListener('vx-select', (e) => selectEvents.push((e as CustomEvent).detail.selected))
const chipButton = chip.shadowRoot?.querySelector('button')
chipButton?.click()
const pressed = chip.shadowRoot?.querySelector('button')?.getAttribute('aria-pressed')
console.log(
  'chip toggle: selected=' +
    String(chip.selected) +
    ' aria-pressed=' +
    String(pressed) +
    ' events=' +
    String(selectEvents.length)
)

// 3. Roving tabindex: the listbox pattern without a live page.
const list = doc.createElement('vx-listbox') as unknown as HTMLElement
for (const name of ['SKILL.md', 'references/api.md']) {
  const opt = doc.createElement('vx-option') as HTMLElement
  opt.setAttribute('value', name)
  opt.textContent = name
  list.appendChild(opt)
}
doc.body.appendChild(list)
const options = Array.from(list.querySelectorAll('vx-option')) as HTMLElement[]
// Keyboard events go to the listbox host: the handler resolves the active
// option from its own state (the RealmKeyboardEvent mock above is the
// realm's keydown).
const press = (el: Element, key: string): boolean =>
  el.dispatchEvent(new RealmKeyboardEvent(key) as unknown as Event)
let change: { index: number; value: string } | null = null
list.addEventListener('vx-change', (e) => (change = (e as CustomEvent).detail))
press(list, 'ArrowDown')
press(list, 'Enter')
console.log(
  'listbox keyboard: active option "' +
    String(options[1]!.textContent) +
    '" → Enter selects "' +
    String(change ? change.value : '?') +
    '" (vx-change index ' +
    String(change ? change.index : -1) +
    ')'
)

// 4. The position engine: pure rect math — flip, shift, size, sticky avoid.
const res = computePosition({
  anchor: { x: 120, y: 420, width: 560, height: 90 },
  floating: { width: 480, height: 360 },
  viewport: { width: 1280, height: 800 },
  placement: 'bottom-start',
  avoidRects: [{ x: 0, y: 0, width: 1280, height: 84 }],
  offset: 10,
  padding: 12,
})
console.log(
  'position engine: ' +
    res.placement +
    ' → (' +
    String(res.x) +
    ', ' +
    String(res.y) +
    ') maxHeight=' +
    String(res.maxHeight) +
    ' | opposite(bottom-start)=' +
    oppositePlacement('bottom-start')
)
