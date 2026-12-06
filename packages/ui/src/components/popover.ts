/**
 * M30 (milestones/M30.md) — Popover primitive.
 *
 * A positioned floating panel: `open` shows it, the position engine
 * (flip/shift/size + sticky-region avoidance) places it against `anchor`
 * (a selector resolved from the anchor root), Escape and outside
 * pointerdown close it with a typed reason. Panel chrome rides the tokens;
 * hosts restyle via `part="panel"` and CSS custom properties.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'
import { computePosition, positionFloating, type Placement } from './position.ts'

const POPOVER_CSS = `
:host { display: contents; }
:host([hidden]) { display: none; }
.panel {
  position: fixed;
  z-index: 2147483645;
  box-sizing: border-box;
  margin: 0;
  min-width: 120px;
  background: var(--vx-surface, rgba(255, 255, 255, 0.98));
  backdrop-filter: blur(18px);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: var(--vx-radius-panel, 22px);
  box-shadow: var(--vx-shadow-popover, 0 20px 48px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  color: var(--vx-on-surface, #1f1f1f);
  display: none;
  flex-direction: column;
  overflow: hidden;
}
:host([open]) .panel { display: flex; }
::slotted(*) { max-height: 100%; }
`

export class VxPopoverElement extends VxElement {
  static override vxProps: VxProps = {
    open: { type: 'boolean' },
    placement: { type: 'string', reflect: true, default: 'bottom-start' },
    anchor: { type: 'string' },
    offset: { type: 'number' },
    padding: { type: 'number' },
    closeOnEscape: { type: 'boolean', default: true },
    closeOnOutsideClick: { type: 'boolean', default: true },
    avoid: { type: 'string' },
    maxHeight: { type: 'number' },
  }

  #panel: HTMLDivElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(POPOVER_CSS)
    this.#panel = this.ownerDocument.createElement('div')
    this.#panel.setAttribute('part', 'panel')
    this.#panel.append(this.ownerDocument.createElement('slot'))
    root.append(this.#panel)
  }

  protected override vxConnected(): void {
    document.addEventListener('keydown', this.#onDocKeydown, true)
    document.addEventListener('pointerdown', this.#onDocPointerdown, true)
    this.#applyPosition()
  }

  protected override vxDisconnected(): void {
    document.removeEventListener('keydown', this.#onDocKeydown, true)
    document.removeEventListener('pointerdown', this.#onDocPointerdown, true)
  }

  protected override vxChanged(name: string): void {
    if (name === 'open') {
      if (!this.hasAttribute('open')) this.#announcedOpen = false
      this.#applyPosition()
    }
    if (name === 'placement' && this.hasAttribute('open')) this.#applyPosition()
  }

  #anchorEl(): Element | null {
    // Programmatic anchor (set by hosts that hold the element directly, e.g.
    // the code-save drawer anchoring a header outside its own tree).
    if (this.#anchorElement) return this.#anchorElement
    const selector = String(this.vxValue('anchor') ?? '')
    if (!selector) return null
    const root = this.getRootNode() as Document | ShadowRoot | null
    return (root?.querySelector(selector) as Element | null) ?? null
  }

  #anchorElement: Element | null = null

  /** Anchor the panel to a live element (overrides the `anchor` selector). */
  set anchorElement(el: Element | null) {
    this.#anchorElement = el
    if (this.hasAttribute('open')) this.#applyPosition()
  }

  get anchorElement(): Element | null {
    return this.#anchorElement
  }

  #avoidRects(): { x: number; y: number; width: number; height: number }[] {
    const selector = String(this.vxValue('avoid') ?? '')
    if (!selector) return []
    const root = this.getRootNode() as Document | ShadowRoot | null
    if (!root || typeof root.querySelectorAll !== 'function') return []
    const out: { x: number; y: number; width: number; height: number }[] = []
    for (const el of Array.from(root.querySelectorAll(selector))) {
      const r = (el as HTMLElement).getBoundingClientRect()
      if (r.width > 0 && r.height > 0)
        out.push({ x: r.left, y: r.top, width: r.width, height: r.height })
    }
    return out
  }

  #applyPosition(): void {
    if (!this.hasAttribute('open') || !this.#panel) return
    const anchorEl = this.#anchorEl()
    const placement = String(this.vxValue('placement') ?? 'bottom-start') as Placement
    if (anchorEl) {
      positionFloating(this.#panel, anchorEl, {
        placement,
        offset: Number(this.vxValue('offset') ?? 8) || 8,
        padding: Number(this.vxValue('padding') ?? 12) || 12,
        maxHeight: this.hasAttribute('max-height') ? Number(this.vxValue('maxHeight')) : null,
        avoidRects: this.#avoidRects(),
      })
    }
    // vx-open announces the open TRANSITION, not every reposition.
    if (!this.#announcedOpen) {
      this.#announcedOpen = true
      this.emit('vx-open')
    }
  }

  #announcedOpen = false

  #onDocKeydown = (e: Event): void => {
    if (!this.hasAttribute('open')) return
    const ke = e as KeyboardEvent
    if (ke.key !== 'Escape') return
    if (this.vxValue('closeOnEscape') === false) return
    ke.stopPropagation()
    this.removeAttribute('open')
    this.emit('vx-close', { reason: 'escape' })
  }

  #onDocPointerdown = (e: Event): void => {
    if (!this.hasAttribute('open')) return
    if (this.vxValue('closeOnOutsideClick') === false) return
    const path = e.composedPath ? e.composedPath() : []
    if (path.includes(this) || path.includes(this.#panel ?? this)) return
    const anchorEl = this.#anchorEl()
    if (anchorEl && path.includes(anchorEl)) return
    this.removeAttribute('open')
    this.emit('vx-close', { reason: 'outside' })
  }

  /** Reposition against the anchor (call after content/anchor size changes). */
  reposition(): void {
    this.#applyPosition()
  }

  get open(): boolean {
    return this.hasAttribute('open')
  }

  set open(value: boolean) {
    if (value) this.setAttribute('open', '')
    else if (this.hasAttribute('open')) {
      this.removeAttribute('open')
      this.emit('vx-close', { reason: 'programmatic' })
    }
  }
}

// Re-exported for hosts that position custom panels (the palette popover).
export { computePosition, positionFloating }
defineVxElement('vx-popover', VxPopoverElement)
