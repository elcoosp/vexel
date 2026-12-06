/**
 * M30 (milestones/M30.md) — Tabs primitive (WAI-ARIA tabs pattern).
 *
 * `vx-tabs` is the tablist: roving tabindex over slotted `vx-tab` children,
 * Arrow Left/Right + Home/End with automatic activation, `aria-controls`
 * pointing at the named `vx-tab-panel`s (which carry `aria-labelledby`
 * back). `vx-change` reports {index, name}; `selectedTab` is settable so
 * hosts (the palette's segmented control) drive it programmatically. The
 * sliding indicator is a single absolutely-positioned part that the active
 * tab's transform moves — no per-tab state.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const TAB_CSS = `
:host { display: inline-flex; align-items: center; position: relative; }
:host([hidden]) { display: none; }
button.tab {
  all: unset;
  box-sizing: border-box;
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12px;
  font-weight: 500;
  padding: 4px 12px;
  cursor: pointer;
  color: var(--vx-on-surface-muted, #5f6368);
  border-radius: var(--vx-radius-pill, 999px);
  transition: color 0.16s ease;
}
button.tab:hover { color: var(--vx-on-surface, #1f1f1f); }
button.tab[aria-selected='true'] { color: var(--vx-accent-text, #1967d2); }
button.tab:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
@media (prefers-reduced-motion: reduce) {
  button.tab { transition: none; }
}
`

export class VxTabElement extends VxElement {
  static override vxProps: VxProps = {
    name: { type: 'string', reflect: true },
    panel: { type: 'string', reflect: true },
  }

  protected override vxRender(): void {
    const root = this.vxShadow(TAB_CSS)
    this.setAttribute('role', 'tab')
    if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '-1')
    this.setAttribute('aria-selected', 'false')
    const button = this.ownerDocument.createElement('button')
    button.className = 'tab'
    button.setAttribute('part', 'tab')
    button.tabIndex = -1
    button.append(this.ownerDocument.createElement('slot'))
    root.append(button)
  }
}

defineVxElement('vx-tab', VxTabElement)

const TAB_PANEL_CSS = `
:host { display: block; }
:host([hidden]) { display: none !important; }
`

export class VxTabPanelElement extends VxElement {
  static override vxProps: VxProps = {
    name: { type: 'string', reflect: true },
  }

  protected override vxRender(): void {
    const root = this.vxShadow(TAB_PANEL_CSS)
    this.setAttribute('role', 'tabpanel')
    root.append(this.ownerDocument.createElement('slot'))
  }
}

defineVxElement('vx-tab-panel', VxTabPanelElement)

const TABS_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
.tablist {
  position: relative;
  display: inline-flex;
  align-items: center;
  background: var(--vx-surface-hover, #f1f3f4);
  padding: 3px;
  border-radius: var(--vx-radius-pill, 999px);
  gap: 2px;
}
.indicator {
  position: absolute;
  top: 3px;
  left: 3px;
  height: calc(100% - 6px);
  border-radius: var(--vx-radius-pill, 999px);
  background: var(--vx-surface-solid, #ffffff);
  box-shadow: 0 1px 3px rgba(60, 64, 67, 0.16);
  pointer-events: none;
  z-index: 0;
  transition: transform 0.22s cubic-bezier(0.2, 0, 0, 1), width 0.22s cubic-bezier(0.2, 0, 0, 1);
  width: 0;
}
@media (prefers-reduced-motion: reduce) {
  .indicator { transition: none; }
}
`

export class VxTabsElement extends VxElement {
  static override vxProps: VxProps = {}

  #indicator: HTMLDivElement | null = null
  #selected = -1

  protected override vxRender(): void {
    const root = this.vxShadow(TABS_CSS)
    this.setAttribute('role', 'tablist')
    const list = this.ownerDocument.createElement('div')
    list.className = 'tablist'
    list.setAttribute('part', 'tablist')
    this.#indicator = this.ownerDocument.createElement('div')
    this.#indicator.className = 'indicator'
    this.#indicator.setAttribute('part', 'indicator')
    list.append(this.#indicator, this.ownerDocument.createElement('slot'))
    root.append(list)
    this.addEventListener('keydown', (e) => this.#onKeyDown(e as KeyboardEvent))
    this.addEventListener('click', (e) => {
      const tab = e.target instanceof Element ? e.target.closest('vx-tab') : null
      if (tab && this.contains(tab)) this.#activate(this.tabs.indexOf(tab as VxTabElement))
    })
    // Panel wiring after children upgrade (panels may be slotted later).
    queueMicrotask(() => this.#syncDom())
  }

  protected override vxConnected(): void {
    if (this.#selected === -1) this.#activate(0, { silent: true })
    else this.#syncDom()
  }

  get tabs(): VxTabElement[] {
    return Array.from(this.querySelectorAll('vx-tab')) as VxTabElement[]
  }

  get selectedTab(): number {
    return this.#selected
  }

  set selectedTab(index: number) {
    this.#activate(index)
  }

  /** Re-read the DOM state (indicator geometry, panels, ids). */
  #syncDom(): void {
    const tabs = this.tabs
    if (tabs.length === 0) return
    const active = Math.max(0, Math.min(this.#selected, tabs.length - 1))
    this.#selected = active
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i]!
      const isActive = i === active
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false')
      tab.setAttribute('tabindex', isActive ? '0' : '-1')
      const panelName = tab.getAttribute('panel') ?? ''
      if (panelName) tab.setAttribute('aria-controls', panelName)
      if (!tab.id) tab.id = 'vx-tab-' + tab.getAttribute('name') + '-' + String(i)
      const panel = this.#findPanel(panelName)
      if (panel) {
        panel.setAttribute('aria-labelledby', tab.id)
        panel.hidden = !isActive
      }
    }
    const tab = tabs[active]!
    if (this.#indicator && typeof (tab as HTMLElement).offsetLeft === 'number') {
      const x = tab.offsetLeft - 3
      const w = tab.offsetWidth
      if (w > 0) {
        this.#indicator.style.transform = 'translateX(' + x + 'px)'
        this.#indicator.style.width = w + 'px'
      }
    }
  }

  #findPanel(name: string): VxTabPanelElement | null {
    if (!name) return null
    const root = this.getRootNode() as Document | ShadowRoot | null
    if (!root) return null
    const scoped = root.querySelector('vx-tab-panel[name="' + name + '"]')
    return (scoped as VxTabPanelElement | null) ?? null
  }

  #activate(index: number, opts?: { silent?: boolean }): void {
    const tabs = this.tabs
    if (tabs.length === 0) return
    const clamped = Math.max(0, Math.min(index, tabs.length - 1))
    const changed = clamped !== this.#selected
    this.#selected = clamped
    this.#syncDom()
    if (changed && !opts?.silent) {
      this.emit('vx-change', {
        index: clamped,
        name: tabs[clamped]!.getAttribute('name') ?? '',
      })
    }
  }

  #onKeyDown(e: KeyboardEvent): void {
    const targetTab = e.target instanceof Element ? e.target.closest('vx-tab') : null
    const tabs = this.tabs
    if (tabs.length === 0) return
    const from = targetTab ? tabs.indexOf(targetTab as VxTabElement) : this.#selected
    let target = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') target = (from + 1) % tabs.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      target = (from - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') target = 0
    else if (e.key === 'End') target = tabs.length - 1
    if (target >= 0) {
      e.preventDefault()
      e.stopPropagation()
      this.#activate(target)
      tabs[target]!.focus()
    }
  }
}

defineVxElement('vx-tabs', VxTabsElement)
