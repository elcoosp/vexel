/**
 * M30 (milestones/M30.md) — Input primitive.
 *
 * The label is REAL (a `<label for>` pointing at the inner input, the M31
 * "screen-reader labels" bar), the value is reflected, `vx-change` mirrors
 * native input events with the current value, and `invalid` surfaces as
 * `aria-invalid`. The inner element is exposed (`input` getter) for rich
 * keyboard flows like the code-save path autocompletion.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const INPUT_CSS = `
:host { display: inline-flex; flex-direction: column; gap: 4px; min-width: 0; }
:host([hidden]) { display: none; }
label {
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 11px;
  font-weight: 600;
  color: var(--vx-on-surface-muted, #5f6368);
}
label[data-empty] { display: none; }
.shell {
  display: flex;
  align-items: center;
  gap: 7px;
  box-sizing: border-box;
  height: max(32px, var(--vx-touch-min, 0px));
  padding: 0 10px;
  border-radius: var(--vx-radius-chip, 10px);
  background: var(--vx-surface-subtle, #f8f9fa);
  border: 1px solid var(--vx-border, #dadce0);
  transition: border-color 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease;
}
.shell:focus-within {
  background: var(--vx-surface-solid, #ffffff);
  border-color: var(--vx-accent, #1a73e8);
  box-shadow: 0 0 0 3px var(--vx-focus-ring, rgba(26, 115, 232, 0.14));
}
:host([invalid]) .shell {
  border-color: var(--vx-danger, #c5221f);
  box-shadow: 0 0 0 3px rgba(197, 34, 31, 0.14);
}
input {
  all: unset;
  flex: 1;
  min-width: 0;
  color: var(--vx-on-surface, #1f1f1f);
  font-family: var(--vx-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12.5px;
  font-weight: 500;
}
:host([mono='false']) input { font-family: var(--vx-font-sans, "Google Sans", sans-serif); }
input::placeholder { color: var(--vx-on-surface-subtle, #80868b); }
button.clear {
  all: unset;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: var(--vx-radius-pill, 999px);
  background: var(--vx-surface-hover, #f1f3f4);
  color: var(--vx-on-surface-muted, #5f6368);
  cursor: pointer;
  font-size: 10px;
}
button.clear:hover { color: var(--vx-on-surface, #1f1f1f); }
button.clear[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) {
  .shell { transition: none; }
}
`

let inputSeq = 0

export class VxInputElement extends VxElement {
  static override vxProps: VxProps = {
    label: { type: 'string', reflect: true },
    value: { type: 'string', reflect: true },
    placeholder: { type: 'string' },
    type: { type: 'string' },
    mono: { type: 'boolean', default: true },
    invalid: { type: 'boolean' },
    disabled: { type: 'boolean' },
    clearable: { type: 'boolean' },
  }

  #input: HTMLInputElement | null = null
  #clear: HTMLButtonElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(INPUT_CSS)
    const doc = this.ownerDocument
    const label = doc.createElement('label')
    const labelText = String(this.vxValue('label') ?? '')
    label.textContent = labelText
    if (!labelText) label.setAttribute('data-empty', '')

    const shell = doc.createElement('div')
    shell.className = 'shell'

    this.#input = doc.createElement('input')
    this.#input.id = 'vx-input-' + String(++inputSeq)
    this.#input.setAttribute('part', 'input')
    this.#input.setAttribute('type', String(this.vxValue('type') || 'text'))
    this.#input.setAttribute('autocomplete', 'off')
    this.#input.setAttribute('spellcheck', 'false')
    const placeholder = String(this.vxValue('placeholder') ?? '')
    if (placeholder) this.#input.setAttribute('placeholder', placeholder)
    this.#input.value = String(this.vxValue('value') ?? '')
    this.#input.setAttribute('aria-invalid', this.hasAttribute('invalid') ? 'true' : 'false')
    if (this.hasAttribute('disabled')) this.#input.disabled = true
    label.setAttribute('for', this.#input.id)

    this.#clear = doc.createElement('button')
    this.#clear.className = 'clear'
    this.#clear.setAttribute('part', 'clear')
    this.#clear.type = 'button'
    this.#clear.setAttribute('aria-label', 'Clear')
    this.#clear.textContent = '✕'
    this.#clear.hidden = true
    this.#clear.addEventListener('click', (e) => {
      e.stopPropagation()
      this.value = ''
      if (this.#input) this.#input.focus()
    })

    shell.append(this.#input, this.#clear)
    root.append(label, shell)

    this.#input.addEventListener('input', () => {
      this.value = this.#input?.value ?? ''
      this.emit('vx-change', { value: this.#input?.value ?? '' })
    })
  }

  protected override vxChanged(name: string): void {
    if (!this.#input) return
    if (name === 'value') this.#input.value = String(this.vxValue('value') ?? '')
    if (name === 'placeholder') {
      const placeholder = String(this.vxValue('placeholder') ?? '')
      if (placeholder) this.#input.setAttribute('placeholder', placeholder)
      else this.#input.removeAttribute('placeholder')
    }
    if (name === 'invalid') {
      this.#input.setAttribute('aria-invalid', this.hasAttribute('invalid') ? 'true' : 'false')
    }
    if (name === 'disabled') this.#input.disabled = this.hasAttribute('disabled')
    this.#syncClear()
  }

  #syncClear(): void {
    if (!this.#clear || !this.#input) return
    this.#clear.hidden = !this.hasAttribute('clearable') || this.#input.value.length === 0
  }

  get value(): string {
    return String(this.vxValue('value') ?? '')
  }

  set value(value: string) {
    this.vxSetValue('value', value)
    if (this.#input) this.#input.value = String(value ?? '')
    this.#syncClear()
  }

  /** The inner native input for rich keyboard flows (selection, keys). */
  get input(): HTMLInputElement {
    if (!this.#input) throw new Error('vx-input not rendered (not connected)')
    return this.#input
  }
}

defineVxElement('vx-input', VxInputElement)
