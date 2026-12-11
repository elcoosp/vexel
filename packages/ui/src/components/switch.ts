/**
 * M30 (milestones/M30.md) — Switch primitive.
 *
 * WAI-ARIA switch pattern: a real `<button role="switch" aria-checked>`
 * so Space/Enter activation is native; the state is the `checked` property
 * (reflected), and `vx-change` carries the new state.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const SWITCH_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  width: max(38px, var(--vx-touch-min, 0px));
  height: max(22px, var(--vx-touch-min, 0px));
  padding: 2px;
  border-radius: var(--vx-radius-pill, 999px);
  background: var(--vx-surface-hover, #f1f3f4);
  border: 1px solid var(--vx-border, #dadce0);
  transition: background-color 0.18s ease, border-color 0.18s ease;
}
button[aria-checked='true'] {
  background: var(--vx-accent, #1a73e8);
  border-color: var(--vx-accent, #1a73e8);
}
button:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
button[disabled] { cursor: default; opacity: 0.5; }
.thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--vx-surface-solid, #ffffff);
  box-shadow: 0 1px 2px rgba(60, 64, 67, 0.3);
  transition: transform 0.18s ease;
}
button[aria-checked='true'] .thumb { transform: translateX(16px); }
@media (prefers-reduced-motion: reduce) {
  button, .thumb { transition: none; }
}
`

export class VxSwitchElement extends VxElement {
  static override vxProps: VxProps = {
    checked: { type: 'boolean' },
    disabled: { type: 'boolean' },
    label: { type: 'string' },
  }

  #button: HTMLButtonElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(SWITCH_CSS)
    this.#button = this.ownerDocument.createElement('button')
    this.#button.setAttribute('part', 'switch')
    this.#button.setAttribute('role', 'switch')
    this.#button.setAttribute('aria-checked', this.hasAttribute('checked') ? 'true' : 'false')
    const label = String(this.vxValue('label') ?? '')
    if (label) this.#button.setAttribute('aria-label', label)
    this.#button.disabled = this.hasAttribute('disabled')
    const thumb = this.ownerDocument.createElement('span')
    thumb.className = 'thumb'
    thumb.setAttribute('aria-hidden', 'true')
    this.#button.append(thumb)
    this.#button.addEventListener('click', () => {
      if (this.hasAttribute('disabled')) return
      this.checked = !this.checked
    })
    root.append(this.#button)
  }

  protected override vxChanged(name: string): void {
    if (!this.#button) return
    if (name === 'checked') {
      this.#button.setAttribute('aria-checked', this.hasAttribute('checked') ? 'true' : 'false')
    }
    if (name === 'disabled') this.#button.disabled = this.hasAttribute('disabled')
    if (name === 'label') {
      const label = String(this.vxValue('label') ?? '')
      if (label) this.#button.setAttribute('aria-label', label)
      else this.#button.removeAttribute('aria-label')
    }
  }

  get checked(): boolean {
    return this.hasAttribute('checked')
  }

  set checked(value: boolean) {
    const prev = this.checked
    if (value) this.setAttribute('checked', '')
    else this.removeAttribute('checked')
    if (prev !== value) this.emit('vx-change', { checked: value })
  }
}

defineVxElement('vx-switch', VxSwitchElement)
