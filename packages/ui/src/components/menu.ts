/**
 * M30 (milestones/M30.md) — Menu primitive (WAI-ARIA menu pattern).
 *
 * `vx-menu` carries role=menu and manages roving tabindex over its slotted
 * `vx-menu-item` children (role=menuitem): ArrowUp/ArrowDown/ Home/End
 * move among enabled items, Enter/Space activate the focused item through
 * `vx-select`, Escape emits `vx-close`. Positioning composes with
 * `vx-popover`; the menu owns only the pattern.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const MENU_ITEM_CSS = `
:host { display: block; }
:host([hidden]) { display: none; }
.wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  padding: 7px 12px;
  border-radius: var(--vx-radius-row, 11px);
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--vx-on-surface, #1f1f1f);
  cursor: pointer;
  min-height: max(32px, var(--vx-touch-min, 0px));
  overflow: hidden;
}
.wrap:hover { background: var(--vx-surface-hover, #f1f3f4); }
.wrap:focus-visible { outline: none; background: var(--vx-accent-soft, #e8f0fe); color: var(--vx-accent-text, #1967d2); }
:host([disabled]) .wrap { opacity: 0.5; cursor: default; }
:host([danger]) .wrap { color: var(--vx-danger, #c5221f); }
@media (prefers-reduced-motion: reduce) {
  .wrap { transition: none; }
}
`

export class VxMenuItemElement extends VxElement {
  static override vxProps: VxProps = {
    value: { type: 'string', reflect: true },
    disabled: { type: 'boolean' },
    danger: { type: 'boolean' },
  }

  protected override vxRender(): void {
    const root = this.vxShadow(MENU_ITEM_CSS)
    this.setAttribute('role', 'menuitem')
    this.setAttribute('tabindex', '-1')
    const wrap = this.ownerDocument.createElement('div')
    wrap.className = 'wrap'
    wrap.setAttribute('part', 'item')
    wrap.append(this.ownerDocument.createElement('slot'))
    root.append(wrap)
  }
}

defineVxElement('vx-menu-item', VxMenuItemElement)

const MENU_CSS = `
:host { display: flex; flex-direction: column; min-width: 180px; padding: 6px; gap: 2px; }
:host([hidden]) { display: none; }
`

export class VxMenuElement extends VxElement {
  static override vxProps: VxProps = {}

  #activeIndex = 0

  protected override vxRender(): void {
    const root = this.vxShadow(MENU_CSS)
    this.setAttribute('role', 'menu')
    root.append(this.ownerDocument.createElement('slot'))
    this.addEventListener('keydown', (e) => this.#onKeyDown(e as KeyboardEvent))
  }

  protected override vxConnected(): void {
    this.#syncRoving(0)
  }

  get items(): VxMenuItemElement[] {
    return Array.from(this.querySelectorAll('vx-menu-item')) as VxMenuItemElement[]
  }

  get activeIndex(): number {
    return this.#activeIndex
  }

  set activeIndex(index: number) {
    this.#syncRoving(index)
  }

  #enabledItems(): VxMenuItemElement[] {
    return this.items.filter((item) => !item.hasAttribute('disabled'))
  }

  #syncRoving(index: number): void {
    const items = this.items
    if (items.length === 0) return
    const clamped = Math.max(0, Math.min(index, items.length - 1))
    this.#activeIndex = clamped
    for (let i = 0; i < items.length; i++) {
      const enabled = !items[i]!.hasAttribute('disabled')
      items[i]!.setAttribute('tabindex', i === clamped && enabled ? '0' : '-1')
    }
  }

  #move(from: number, delta: 1 | -1 | 'first' | 'last'): void {
    const items = this.items
    const enabled = this.#enabledItems()
    if (items.length === 0 || enabled.length === 0) return
    let target: VxMenuItemElement | undefined
    if (delta === 'first') target = enabled[0]
    else if (delta === 'last') target = enabled[enabled.length - 1]
    else {
      let idx = Math.max(0, Math.min(from, items.length - 1))
      for (let steps = 0; steps < items.length; steps++) {
        idx = (idx + delta + items.length) % items.length
        const candidate = items[idx]!
        if (!candidate.hasAttribute('disabled')) {
          target = candidate
          break
        }
      }
    }
    if (target) {
      this.#syncRoving(items.indexOf(target))
      target.focus()
    }
  }

  #onKeyDown(e: KeyboardEvent): void {
    // Keyboard events arrive on the focused item (real usage) — move and
    // activate relative to that target so the pattern works no matter which
    // item currently hosts focus.
    const targetItem = e.target instanceof Element ? e.target.closest('vx-menu-item') : null
    const items = this.items
    const from = targetItem ? items.indexOf(targetItem as VxMenuItemElement) : this.#activeIndex
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      this.#move(from, 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      this.#move(from, -1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      this.#move(from, 'first')
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      this.#move(from, 'last')
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const item = targetItem instanceof VxMenuItemElement ? targetItem : items[this.#activeIndex]
      if (item && !item.hasAttribute('disabled')) {
        const index = items.indexOf(item)
        this.emit('vx-select', { value: item.getAttribute('value') ?? '', index })
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      this.emit('vx-close', { reason: 'escape' })
    }
  }
}

defineVxElement('vx-menu', VxMenuElement)
