/**
 * M30 (milestones/M30.md) — Tooltip primitive.
 *
 * A hover/focus hint around its slotted trigger: `label` is the bubble text
 * (also the accessible description — the trigger gets `aria-describedby`
 * wired to the tooltip's role=tooltip bubble while it is visible). Shows
 * after `show-delay` ms on focusin/pointerenter, hides on
 * focusout/pointerleave/Escape. Positioning rides the shared engine.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'
import { positionFloating } from './position.ts'
import { focusablesIn } from '../a11y/focus.ts'

const TOOLTIP_CSS = `
:host { display: inline-flex; }
:host([hidden]) { display: none; }
.bubble {
  position: fixed;
  z-index: 2147483646;
  box-sizing: border-box;
  display: none;
  align-items: center;
  gap: 8px;
  max-width: 280px;
  background: var(--vx-surface, rgba(255, 255, 255, 0.98));
  backdrop-filter: blur(18px);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, rgba(0, 0, 0, 0.08));
  padding: 6px 12px;
  border-radius: var(--vx-radius-chip, 10px);
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  box-shadow: var(--vx-shadow-floating, 0 8px 24px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.05));
  pointer-events: none;
}
:host([open]) .bubble { display: inline-flex; }
`

let tooltipSeq = 0

export class VxTooltipElement extends VxElement {
  static override vxProps: VxProps = {
    label: { type: 'string', reflect: true },
    open: { type: 'boolean' },
    placement: { type: 'string', reflect: true, default: 'top' },
    'show-delay': { type: 'number', default: 150 },
  }

  #bubble: HTMLDivElement | null = null
  #timer: number | undefined
  #described: HTMLElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(TOOLTIP_CSS)
    const triggerSlot = this.ownerDocument.createElement('slot')
    triggerSlot.setAttribute('aria-hidden', 'true')
    this.#bubble = this.ownerDocument.createElement('div')
    this.#bubble.setAttribute('part', 'bubble')
    this.#bubble.setAttribute('role', 'tooltip')
    root.append(triggerSlot, this.#bubble)
    document.addEventListener('keydown', this.#onDocKeydown, true)
    this.addEventListener('pointerenter', this.#scheduleShow)
    this.addEventListener('pointerleave', this.#hideNow)
    this.addEventListener('focusin', this.#scheduleShow)
    this.addEventListener('focusout', this.#hideNow)
  }

  protected override vxDisconnected(): void {
    document.removeEventListener('keydown', this.#onDocKeydown, true)
    if (this.#timer !== undefined) {
      globalThis.clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }

  protected override vxChanged(name: string): void {
    if (name === 'open') this.#applyOpen()
    if (name === 'label' && this.#bubble) {
      this.#bubble.textContent = String(this.vxValue('label') ?? '')
    }
  }

  /** The element to describe: the trigger's deep focusable (or the host). */
  #triggerEl(): HTMLElement | null {
    const root = this.vxRoot
    if (!root) return null
    const slot = root.querySelector('slot')
    const assigned = slot?.assignedElements?.() ?? []
    const trigger =
      (assigned[0] as HTMLElement | undefined) ??
      (this.firstElementChild as HTMLElement | null) ??
      this
    if (trigger === this) return this
    const inner = focusablesIn(trigger)[0]
    return inner ?? trigger
  }

  #scheduleShow = (): void => {
    if (this.#timer !== undefined) return
    const delay = Number(this.vxValue('show-delay') ?? 150) || 0
    this.#timer = globalThis.setTimeout(() => {
      this.#timer = undefined
      this.open = true
    }, delay) as unknown as number
  }

  #hideNow = (): void => {
    if (this.#timer !== undefined) {
      globalThis.clearTimeout(this.#timer)
      this.#timer = undefined
    }
    this.open = false
  }

  #applyOpen(): void {
    if (!this.#bubble) return
    if (this.hasAttribute('open')) {
      this.#bubble.textContent = String(this.vxValue('label') ?? '')
      const trigger = this.#triggerEl()
      if (trigger) {
        if (!this.#bubble.id) this.#bubble.id = 'vx-tip-' + String(++tooltipSeq)
        trigger.setAttribute('aria-describedby', this.#bubble.id)
        this.#described = trigger
      }
      if (trigger) {
        positionFloating(this.#bubble, trigger, {
          placement: String(this.vxValue('placement') ?? 'top') as 'top',
          offset: 6,
          padding: 8,
        })
      }
    } else if (this.#described) {
      this.#described.removeAttribute('aria-describedby')
      this.#described = null
    }
  }

  #onDocKeydown = (e: Event): void => {
    if (!this.hasAttribute('open')) return
    if ((e as KeyboardEvent).key !== 'Escape') return
    this.open = false
  }

  get open(): boolean {
    return this.hasAttribute('open')
  }

  set open(value: boolean) {
    if (value) this.setAttribute('open', '')
    else if (this.hasAttribute('open')) this.removeAttribute('open')
  }
}

defineVxElement('vx-tooltip', VxTooltipElement)
