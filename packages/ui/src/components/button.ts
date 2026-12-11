/**
 * M30 (milestones/M30.md) — Button and IconButton primitives.
 *
 * Both render their REAL native `<button>` inside the shadow root (part=
 * "button"), so platform semantics — focus, disabled, form submission,
 * native click — stay intact while the visual layer rides the shared
 * `--vx-*` tokens. IconButton enforces an accessible name: an icon-only
 * control without a label is a M31 violation, so `label` is the contract.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

export type VxButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft'
export type VxButtonSize = 'sm' | 'md'

const BUTTON_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif);
  letter-spacing: -0.01em;
  white-space: nowrap;
  height: max(34px, var(--vx-touch-min, 0px));
  padding: 0 16px;
  border-radius: var(--vx-radius-pill, 999px);
  font-size: 12.5px;
  font-weight: 600;
  background: var(--vx-accent, #1a73e8);
  color: #ffffff;
  border: 1px solid transparent;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}
:host([variant='secondary']) button {
  background: var(--vx-surface-solid, #ffffff);
  color: var(--vx-on-surface-secondary, #3c4043);
  border-color: var(--vx-border, #dadce0);
  font-weight: 500;
}
:host([variant='ghost']) button {
  background: transparent;
  color: var(--vx-on-surface-muted, #5f6368);
  border-color: transparent;
}
:host([variant='ghost']) button:hover {
  background: var(--vx-surface-hover, #f1f3f4);
  color: var(--vx-on-surface, #1f1f1f);
}
:host([variant='danger']) button {
  background: var(--vx-danger, #c5221f);
  color: #ffffff;
}
:host([variant='soft']) button {
  background: var(--vx-accent-soft, #e8f0fe);
  color: var(--vx-accent-text, #1967d2);
  border-color: var(--vx-accent-border, #c6dafc);
}
:host([variant='secondary']) button:hover,
:host([variant='soft']) button:hover {
  border-color: var(--vx-accent-border-strong, #4285f4);
}
:host([variant='primary']) button:hover { background: var(--vx-accent-hover, #1557b0); }
:host([size='sm']) button { height: max(28px, var(--vx-touch-min, 0px)); padding: 0 11px; font-size: 12px; }
:host([shape='square']) button { border-radius: var(--vx-radius-chip, 8px); }
button:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
button:active { transform: scale(0.985); }
/* M31 axe: the loading state adds NO extra opacity dimming on top of the
   disabled look — the double blend dropped white-on-accent below the
   contrast floor (axe color-contrast, serious). */
button[disabled] { cursor: default; opacity: 0.55; }
.spinner {
  width: 11px; height: 11px; flex-shrink: 0;
  border: 1.8px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  opacity: 0.75;
}
@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
  button:active { transform: none; }
}
`

export interface VxButton {
  variant: VxButtonVariant
  size: VxButtonSize
  shape: 'pill' | 'square'
  disabled: boolean
  loading: boolean
}

export class VxButtonElement extends VxElement {
  static override vxProps: VxProps = {
    variant: { type: 'string', reflect: true, default: 'primary' },
    size: { type: 'string', reflect: true, default: 'md' },
    shape: { type: 'string', reflect: true, default: 'pill' },
    type: { type: 'string' },
    disabled: { type: 'boolean' },
    loading: { type: 'boolean' },
  }

  #button: HTMLButtonElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(BUTTON_CSS)
    this.#button = this.ownerDocument.createElement('button')
    this.#button.setAttribute('part', 'button')
    const type = String(this.vxValue('type') || 'button')
    this.#button.setAttribute('type', type === 'submit' ? 'submit' : 'button')
    this.#button.append(this.ownerDocument.createElement('slot'))
    if (this.hasAttribute('loading')) {
      this.#button.prepend(this.ownerDocument.createElement('span'))
      this.#button.firstElementChild!.className = 'spinner'
    }
    this.#button.disabled = this.hasAttribute('disabled')
    root.append(this.#button)
  }

  protected override vxChanged(name: string): void {
    if (!this.#button) return
    if (name === 'disabled') this.#button.disabled = this.hasAttribute('disabled')
    if (name === 'loading') {
      const existing = this.#button.querySelector('.spinner')
      if (this.hasAttribute('loading') && !existing) {
        const spinner = this.ownerDocument.createElement('span')
        spinner.className = 'spinner'
        this.#button.prepend(spinner)
      } else if (!this.hasAttribute('loading') && existing) {
        existing.remove()
      }
      this.#button.disabled = this.hasAttribute('disabled') || this.hasAttribute('loading')
    }
  }

  /** The native button (for programmatic focus / disabled checks). */
  get button(): HTMLButtonElement {
    if (!this.#button) throw new Error('vx-button not rendered (not connected)')
    return this.#button
  }
}

defineVxElement('vx-button', VxButtonElement)

const ICON_BUTTON_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  width: max(34px, var(--vx-touch-min, 0px));
  height: max(34px, var(--vx-touch-min, 0px));
  border-radius: var(--vx-radius-pill, 999px);
  background: transparent;
  color: var(--vx-on-surface-muted, #5f6368);
  border: 1px solid transparent;
  transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}
:host([variant='soft']) button {
  background: var(--vx-surface-solid, #ffffff);
  border-color: var(--vx-border, #dadce0);
}
:host([variant='soft']) button:hover {
  background: var(--vx-surface-hover, #f1f3f4);
  color: var(--vx-accent-text, #1967d2);
}
:host(:not([variant='soft'])) button:hover {
  background: var(--vx-surface-hover, #f1f3f4);
  color: var(--vx-on-surface, #1f1f1f);
}
:host([size='sm']) button { width: max(28px, var(--vx-touch-min, 0px)); height: max(28px, var(--vx-touch-min, 0px)); }
button:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
button:active { transform: scale(0.96); }
button[disabled] { cursor: default; opacity: 0.55; }
@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
  button:active { transform: none; }
}
`

export class VxIconButtonElement extends VxElement {
  static override vxProps: VxProps = {
    label: { type: 'string', reflect: true },
    size: { type: 'string', reflect: true, default: 'md' },
    variant: { type: 'string', reflect: true, default: 'ghost' },
    disabled: { type: 'boolean' },
  }

  #button: HTMLButtonElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(ICON_BUTTON_CSS)
    this.#button = this.ownerDocument.createElement('button')
    this.#button.setAttribute('part', 'button')
    this.#button.setAttribute('aria-label', String(this.vxValue('label') ?? ''))
    this.#button.disabled = this.hasAttribute('disabled')
    this.#button.append(this.ownerDocument.createElement('slot'))
    root.append(this.#button)
  }

  protected override vxChanged(name: string): void {
    if (!this.#button) return
    if (name === 'label')
      this.#button.setAttribute('aria-label', String(this.vxValue('label') ?? ''))
    if (name === 'disabled') this.#button.disabled = this.hasAttribute('disabled')
  }
}

defineVxElement('vx-icon-button', VxIconButtonElement)
