/**
 * M30 (milestones/M30.md) — Listbox primitive (WAI-ARIA listbox pattern).
 *
 * `vx-listbox` carries role=listbox and roving tabindex over its slotted
 * `vx-option` children (role=option): arrows/Home/End move the active
 * option, Enter/Space select it, `vx-change` reports {index, value}.
 * `multiple` switches to aria-multiselectable toggling. The active index is
 * also a settable property so hosts that own navigation (the palette's
 * document-level key handler) can drive the pattern without surrendering
 * the keyboard model.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const OPTION_CSS = `
:host { display: block; }
:host([hidden]) { display: none; }
.wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  padding: 8px 12px;
  border-radius: var(--vx-radius-row, 11px);
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 13px;
  color: var(--vx-on-surface, #1f1f1f);
  cursor: pointer;
  min-height: max(36px, var(--vx-touch-min, 0px));
  overflow: hidden;
}
.wrap:focus-visible { outline: none; background: var(--vx-surface-hover, #f1f3f4); }
:host([aria-selected='true']) .wrap { background: var(--vx-accent-tint, #f0f6ff); color: var(--vx-accent-text, #1967d2); }
.mark { width: 14px; flex-shrink: 0; display: inline-flex; justify-content: center; }
.mark[hidden] { display: none; }
`

export class VxOptionElement extends VxElement {
  static override vxProps: VxProps = {
    value: { type: 'string', reflect: true },
    disabled: { type: 'boolean' },
  }

  protected override vxRender(): void {
    const root = this.vxShadow(OPTION_CSS)
    this.setAttribute('role', 'option')
    if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '-1')
    this.setAttribute('aria-selected', 'false')
    const wrap = this.ownerDocument.createElement('div')
    wrap.className = 'wrap'
    wrap.setAttribute('part', 'option')
    const mark = this.ownerDocument.createElement('span')
    mark.className = 'mark'
    mark.setAttribute('aria-hidden', 'true')
    mark.textContent = '✓'
    mark.hidden = true
    const slot = this.ownerDocument.createElement('slot')
    wrap.append(mark, slot)
    root.append(wrap)
    this.#mark = mark
  }

  #mark: HTMLSpanElement | null = null

  attributeChangedCallback(attr: string, old: string | null, value: string | null): void {
    super.attributeChangedCallback(attr, old, value)
    if (attr === 'aria-selected') this.#syncMark()
  }

  protected override vxChanged(name: string): void {
    if (name === 'aria-selected') this.#syncMark()
    if (name === 'disabled') {
      this.setAttribute('aria-disabled', this.hasAttribute('disabled') ? 'true' : 'false')
    }
  }

  #syncMark(): void {
    if (this.#mark) this.#mark.hidden = this.getAttribute('aria-selected') !== 'true'
  }

  connectedCallback(): void {
    super.connectedCallback()
    this.#syncMark()
  }
}

defineVxElement('vx-option', VxOptionElement)

const LISTBOX_CSS = `
:host { display: flex; flex-direction: column; min-width: 200px; padding: 6px; gap: 2px; }
:host([hidden]) { display: none; }
`

export class VxListboxElement extends VxElement {
  static override vxProps: VxProps = {
    multiple: { type: 'boolean' },
    activeIndex: { type: 'number', default: 0 },
  }

  #multiSelection = new Set<number>()

  protected override vxRender(): void {
    const root = this.vxShadow(LISTBOX_CSS)
    this.setAttribute('role', 'listbox')
    if (this.hasAttribute('multiple')) this.setAttribute('aria-multiselectable', 'true')
    root.append(this.ownerDocument.createElement('slot'))
    this.#syncRoving(Number(this.vxValue('activeIndex') ?? 0))
    this.addEventListener('keydown', (e) => this.#onKeyDown(e as KeyboardEvent))
    this.addEventListener('click', (e) => {
      const option = e.target instanceof Element ? e.target.closest('vx-option') : null
      if (option && this.contains(option)) {
        const index = this.options.indexOf(option as VxOptionElement)
        if (index >= 0) {
          if (this.hasAttribute('multiple')) this.#toggleMulti(index)
          else this.#select(index)
        }
      }
    })
  }

  get options(): VxOptionElement[] {
    return Array.from(this.querySelectorAll('vx-option')) as VxOptionElement[]
  }

  get activeIndex(): number {
    return Number(this.vxValue('activeIndex') ?? 0)
  }

  set activeIndex(index: number) {
    this.#syncRoving(index)
  }

  #syncRoving(index: number): void {
    const options = this.options
    if (options.length === 0) return
    const clamped = Math.max(0, Math.min(index, options.length - 1))
    this.vxSetValue('activeIndex', clamped)
    for (let i = 0; i < options.length; i++) {
      options[i]!.setAttribute(
        'tabindex',
        i === clamped && !options[i]!.hasAttribute('disabled') ? '0' : '-1'
      )
    }
  }

  #select(index: number): void {
    const options = this.options
    const option = options[index]
    if (!option || option.hasAttribute('disabled')) return
    for (let i = 0; i < options.length; i++) {
      options[i]!.setAttribute('aria-selected', i === index ? 'true' : 'false')
    }
    this.emit('vx-change', { index, value: option.getAttribute('value') ?? '' })
  }

  #toggleMulti(index: number): void {
    const options = this.options
    const option = options[index]
    if (!option || option.hasAttribute('disabled')) return
    if (this.#multiSelection.has(index)) this.#multiSelection.delete(index)
    else this.#multiSelection.add(index)
    option.setAttribute('aria-selected', this.#multiSelection.has(index) ? 'true' : 'false')
    this.emit('vx-change', {
      index,
      value: option.getAttribute('value') ?? '',
      selected: this.#multiSelection.has(index),
    })
  }

  #onKeyDown(e: KeyboardEvent): void {
    const targetOption = e.target instanceof Element ? e.target.closest('vx-option') : null
    const options = this.options
    const from = targetOption ? options.indexOf(targetOption as VxOptionElement) : this.activeIndex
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
      if (this.hasAttribute('multiple')) {
        const index = targetOption ? from : this.activeIndex
        this.#toggleMulti(index)
      } else {
        this.#select(targetOption ? from : this.activeIndex)
      }
    }
  }

  #move(from: number, delta: 1 | -1 | 'first' | 'last'): void {
    const options = this.options
    let target = -1
    if (delta === 'first') target = 0
    else if (delta === 'last') target = options.length - 1
    else {
      let idx = Math.max(0, Math.min(from, options.length - 1))
      for (let steps = 0; steps < options.length; steps++) {
        idx = (idx + delta + options.length) % options.length
        if (!options[idx]!.hasAttribute('disabled')) {
          target = idx
          break
        }
      }
    }
    if (target >= 0 && options[target]) {
      this.#syncRoving(target)
      options[target]!.focus()
    }
  }
}

defineVxElement('vx-listbox', VxListboxElement)
