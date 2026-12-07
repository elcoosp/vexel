/**
 * M35 (milestones/M35.md) — the composer-attached chips bar.
 *
 * "Inline chips in composer showing attached context with remove button
 *  (composer-safe)." The bar renders OUTSIDE the editable region — fixed
 *  above the composer plate like the palette popover — because Google's
 *  contenteditable fights inline DOM (the M35 risk note). The ledger
 *  (chips.ts) is pure; this module owns the DOM.
 */
import { t } from '@lingui/core/macro'
import type { ChipLedger, PaletteChip } from './chips.ts'

export interface ChipsBar {
  mount(): void
  positionAbove(rect: DOMRect): void
  /** Re-render the active composer's chips (call after add/remove). */
  render(): void
  /** Show the bar only when the active composer has chips. */
  setActiveComposer(composer: HTMLElement | null): void
  destroy(): void
}

const BAR_CSS = [
  '.vexel-chips-bar { position: fixed; z-index: 2147483645; display: flex; align-items: center; gap: 6px; padding: 4px 8px; background: rgba(255, 255, 255, 0.97); border: 1px solid #dadce0; border-radius: 999px; box-shadow: 0 1px 3px rgba(60, 64, 67, 0.18); font-family: "Google Sans", Roboto, sans-serif; font-size: 11.5px; color: #3c4043; max-width: calc(100vw - 24px); overflow-x: auto; }',
  '.vexel-chips-bar .chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 9px; border-radius: 999px; background: #e8f0fe; color: #1967d2; white-space: nowrap; }',
  '.vexel-chips-bar .chip button { appearance: none; border: none; background: transparent; color: #1967d2; font-size: 11px; line-height: 1; padding: 2px 6px; border-radius: 999px; cursor: pointer; }',
  '.vexel-chips-bar .chip button:hover { background: rgba(26, 115, 232, 0.12); }',
  '.vexel-chips-bar .chips-label { color: #80868b; font-weight: 600; }',
].join('\n')

export function createChipsBar(ledger: ChipLedger): ChipsBar {
  const host = document.createElement('div')
  host.id = 'vexel-chips-bar-host'
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = BAR_CSS
  shadow.append(style)
  const bar = document.createElement('div')
  bar.className = 'vexel-chips-bar'
  bar.hidden = true
  shadow.append(bar)

  let activeComposer: HTMLElement | null = null

  function render(): void {
    bar.replaceChildren()
    if (!activeComposer) {
      bar.hidden = true
      return
    }
    const chips = ledger.list(activeComposer)
    if (chips.length === 0) {
      bar.hidden = true
      return
    }
    bar.hidden = false
    const label = document.createElement('span')
    label.className = 'chips-label'
    label.textContent = t`Attached context`
    bar.appendChild(label)
    for (const chip of chips) bar.appendChild(chipEl(chip))
  }

  function chipEl(chip: PaletteChip): HTMLElement {
    const el = document.createElement('span')
    el.className = 'chip'
    el.append(document.createTextNode(chip.label))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.setAttribute('aria-label', t`Remove ${chip.label} from attached context`)
    remove.textContent = '✕'
    remove.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (activeComposer) ledger.remove(activeComposer, chip.id)
      render()
    })
    el.appendChild(remove)
    return el
  }

  return {
    mount(): void {
      if (!host.isConnected) document.body.appendChild(host)
    },
    positionAbove(rect: DOMRect): void {
      host.style.position = 'fixed'
      host.style.left = Math.max(12, rect.left) + 'px'
      host.style.top = Math.max(12, rect.top - 34) + 'px'
    },
    render,
    setActiveComposer(composer: HTMLElement | null): void {
      activeComposer = composer
      render()
    },
    destroy(): void {
      host.remove()
    },
  }
}
