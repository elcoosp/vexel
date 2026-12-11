/**
 * M30 (milestones/M30.md) — Chip primitive.
 *
 * Selectable chips are a real `<button aria-pressed>` (toggle-button
 * pattern); removable chips add a sibling remove control named after the
 * `label` property ("no icon-only control without name", M31 bar pulled
 * forward into the primitive). The label text renders through a slot.
 */
import { VxElement, defineVxElement, type VxProps } from './base.ts'

const CHIP_CSS = `
:host { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; }
:host([hidden]) { display: none; }
button.chip {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  height: max(24px, var(--vx-touch-min, 0px));
  border-radius: var(--vx-radius-pill, 999px);
  border: 1px solid var(--vx-accent-border, #d2e3fc);
  background: var(--vx-accent-tint, #f0f6ff);
  color: var(--vx-accent-text, #1967d2);
  font-family: var(--vx-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  font-weight: 500;
  cursor: default;
  max-width: 100%;
  overflow: hidden;
}
:host([selectable]) button.chip { cursor: pointer; transition: background-color 0.14s ease, border-color 0.14s ease; }
:host([selectable]) button.chip:hover { background: var(--vx-accent-soft, #e8f0fe); }
button.chip[aria-pressed='true'] {
  background: var(--vx-accent-soft, #e8f0fe);
  border-color: var(--vx-accent-border-strong, #4285f4);
}
:host([accent='false']) button.chip {
  background: var(--vx-surface-hover, #f1f3f4);
  border-color: var(--vx-border, #dadce0);
  color: var(--vx-on-surface, #1f1f1f);
}
button.chip:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
span.label { display: inline-flex; min-width: 0; overflow: hidden; }
button.remove {
  all: unset;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border-radius: var(--vx-radius-pill, 999px);
  font-size: 9px;
  font-weight: 600;
  color: var(--vx-on-surface-muted, #5f6368);
  cursor: pointer;
}
button.remove:hover { background: rgba(197, 34, 31, 0.08); color: var(--vx-danger, #c5221f); }
button.remove:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-focus-ring, rgba(26, 115, 232, 0.3)); }
button.remove[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) {
  :host([selectable]) button.chip { transition: none; }
}
`

export class VxChipElement extends VxElement {
  static override vxProps: VxProps = {
    label: { type: 'string', reflect: true },
    selectable: { type: 'boolean' },
    selected: { type: 'boolean' },
    removable: { type: 'boolean' },
    accent: { type: 'boolean', default: true },
  }

  #chip: HTMLButtonElement | null = null
  #remove: HTMLButtonElement | null = null

  protected override vxRender(): void {
    const root = this.vxShadow(CHIP_CSS)
    const doc = this.ownerDocument
    this.#chip = doc.createElement('button')
    this.#chip.setAttribute('part', 'chip')
    this.#chip.type = 'button'
    const slot = doc.createElement('slot')
    const labelSpan = doc.createElement('span')
    labelSpan.className = 'label'
    labelSpan.append(slot)
    this.#chip.append(labelSpan)
    if (this.hasAttribute('selectable')) {
      this.#chip.setAttribute('aria-pressed', this.hasAttribute('selected') ? 'true' : 'false')
    }
    this.#chip.addEventListener('click', () => {
      if (!this.hasAttribute('selectable')) return
      this.selected = !this.selected
    })

    this.#remove = doc.createElement('button')
    this.#remove.setAttribute('part', 'remove')
    this.#remove.type = 'button'
    this.#remove.className = 'remove'
    const label = String(this.vxValue('label') ?? '')
    this.#remove.setAttribute('aria-label', 'Remove ' + (label || 'item'))
    this.#remove.textContent = '✕'
    this.#remove.hidden = !this.hasAttribute('removable')
    this.#remove.addEventListener('click', (e) => {
      e.stopPropagation()
      this.emit('vx-remove')
    })

    root.append(this.#chip, this.#remove)
  }

  protected override vxChanged(name: string): void {
    if (!this.#chip) return
    if (name === 'selected' && this.hasAttribute('selectable')) {
      this.#chip.setAttribute('aria-pressed', this.hasAttribute('selected') ? 'true' : 'false')
    }
    if (name === 'removable' && this.#remove) {
      this.#remove.hidden = !this.hasAttribute('removable')
    }
    if (name === 'label' && this.#remove) {
      this.#remove.setAttribute('aria-label', 'Remove ' + String(this.vxValue('label') ?? 'item'))
    }
  }

  get selected(): boolean {
    return this.hasAttribute('selected')
  }

  set selected(value: boolean) {
    const prev = this.selected
    if (value) this.setAttribute('selected', '')
    else this.removeAttribute('selected')
    if (prev !== value) this.emit('vx-select', { selected: value })
  }
}

defineVxElement('vx-chip', VxChipElement)
