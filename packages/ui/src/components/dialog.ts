/**
 * M30 (milestones/M30.md) — Dialog primitive (WAI-ARIA dialog pattern).
 *
 * role=dialog + aria-modal + an accessible name (the `label` property), a
 * backdrop in modal mode, a Tab focus trap that cycles among the
 * focusable controls inside the dialog (shadow parts and slotted light
 * DOM), initial focus on the first control, focus restore on close, and a
 * cancelable `vx-cancel` before `vx-close` (Escape). BUG-30's semantics
 * move from the hand-rolled onboarding overlay into the shared primitive.
 *
 * The trap/restore implementation is shared with M31's focus manager
 * (`../a11y/focus`), so the keyboard model has one owner.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'
import { focusablesIn, trapTabKey, saveFocus, restoreFocus } from '../a11y/focus.ts'
const DIALOG_CSS = `
:host { display: contents; }
:host([hidden]) { display: none; }
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483645;
  background: rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(6px);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
}
:host([open]) .backdrop { display: flex; }
.box {
  width: 100%;
  max-width: 480px;
  background: var(--vx-surface, rgba(255, 255, 255, 0.98));
  border: 1px solid var(--vx-border, rgba(0, 0, 0, 0.08));
  border-radius: var(--vx-radius-panel, 22px);
  box-shadow: var(--vx-shadow-popover, 0 24px 60px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06));
  overflow: hidden;
  color: var(--vx-on-surface, #1f1f1f);
}
:host([mode='non-modal']) .backdrop { background: transparent; backdrop-filter: none; padding: 0; align-items: flex-start; justify-content: flex-start; }
`

export class VxDialogElement extends VxElement {
  static override vxProps: VxProps = {
    open: { type: 'boolean' },
    label: { type: 'string', reflect: true },
    mode: { type: 'string', reflect: true, default: 'modal' },
    closeOnEscape: { type: 'boolean', default: true },
  }

  #restore: (() => void) | null = null
  #suppressClose = false
  #box: HTMLElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(DIALOG_CSS)
    const doc = this.ownerDocument
    const backdrop = doc.createElement('div')
    backdrop.className = 'backdrop'
    backdrop.setAttribute('part', 'backdrop')
    const box = doc.createElement('div')
    box.setAttribute('part', 'dialog')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.append(doc.createElement('slot'))
    backdrop.append(box)
    root.append(backdrop)
    this.#box = box
    this.#syncLabel()
    // The modal dialog owns the keyboard while open: Tab containment and
    // Escape run at the document capture phase (M0.3 BUG-30 pattern). Real
    // keyboard events are composed, so slotted light DOM keydowns land here.
    document.addEventListener('keydown', this.#onDocKeydown, true)
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        e.stopPropagation()
        this.#closeVia('outside')
      }
    })
  }

  protected override vxDisconnected(): void {
    document.removeEventListener('keydown', this.#onDocKeydown, true)
    if (this.#restore) {
      this.#restore()
      this.#restore = null
    }
  }

  protected override vxChanged(name: string): void {
    if (name === 'open') this.#applyOpenState()
    if (name === 'label') this.#syncLabel()
  }

  get box(): HTMLElement | null {
    return this.#box
  }

  #syncLabel(): void {
    const box = this.box
    if (!box) return
    const label = String(this.vxValue('label') ?? '')
    if (label) box.setAttribute('aria-label', label)
    else box.removeAttribute('aria-label')
  }

  #applyOpenState(): void {
    const box = this.#box
    if (!box) return
    if (this.hasAttribute('open')) {
      this.#syncLabel()
      this.#restore = saveFocus(this.ownerDocument ?? document)
      // Initial focus: the first focusable control inside the dialog.
      const focusables = focusablesIn(box)
      const first = focusables[0]
      if (first) first.focus()
      else box.focus()
      this.emit('vx-open')
    } else {
      if (this.#restore) {
        this.#restore()
        this.#restore = null
      }
      // Escape/backdrop/setter close paths emit their own typed reason;
      // only an attribute removal from outside reports 'programmatic'.
      if (this.#suppressClose) this.#suppressClose = false
      else this.emit('vx-close', { reason: 'programmatic' })
    }
  }

  /** Close with a typed reason exactly once (attribute + event). */
  #closeVia(reason: string): void {
    if (!this.hasAttribute('open')) return
    this.#suppressClose = true
    this.removeAttribute('open')
    this.emit('vx-close', { reason })
  }

  #onDocKeydown = (e: Event): void => {
    if (!this.hasAttribute('open')) return
    const ke = e as KeyboardEvent
    // M31 nuance: while the modal is open the dialog owns the keyboard —
    // Tab containment and Escape both run at the capture phase (the M0.3
    // BUG-30 pattern). The document binding and the host binding can both
    // see one physical event (real browsers) — the first trap preventDefaults
    // it, the second skips.
    if (ke.defaultPrevented) return
    if (ke.key === 'Tab') {
      const box = this.#box
      if (box) trapTabKey(ke, box)
      return
    }
    if (ke.key !== 'Escape') return
    if (this.vxValue('closeOnEscape') === false) return
    const cancel = this.emit('vx-cancel', { reason: 'escape' })
    if (!cancel) return // preventDefault keeps the dialog open
    this.#closeVia('escape')
    ke.preventDefault() // consumed — the second capture binding must skip it
  }

  get open(): boolean {
    return this.hasAttribute('open')
  }

  set open(value: boolean) {
    if (value) this.setAttribute('open', '')
    else if (this.hasAttribute('open')) this.removeAttribute('open')
  }
}

// restoreFocus is part of the a11y module's public surface (M31).
export { restoreFocus }
defineVxElement('vx-dialog', VxDialogElement)
