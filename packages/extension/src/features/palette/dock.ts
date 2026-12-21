/**
 * M34 (milestones/M34.md) — the palette dock (toolbar button + anchoring).
 *
 * Split out of the closure so the wrapper only wires events. The dock is
 * the shared vx-button primitive (M30) with the kbd-key hints and the
 * press/release spring (M32). Mounting walks the adapter's structural
 * anchors (A.toolbarRow / A.toolbarChips / A.searchForm) — never obfuscated
 * class names — and falls back to fixed positioning next to the composer
 * plate. The ResizeObserver on the plate re-positions the popover; it is
 * guarded because the linkedom test environment does not ship one.
 */
import { adoptVexelTheme, defineVxElement, VxButtonElement } from '@vexel/ui'
import { t } from '@lingui/core/macro'
import { AI_MODE_ANCHORS as A } from '../../adapters/google-ai-mode/selectors.ts'
import { animate } from '../waapi.ts'
import { createLucideIcon } from '../icons.ts'
import { DOCK_CSS } from '../palette-ui.ts'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)

export interface PaletteDock {
  readonly dockHost: HTMLElement
  /** True when the dock button toggles the panel (vs. the inline trigger). */
  setOpenUi(open: boolean): void
  setReposition(fn: () => void): void
  mountIntoInput(activeInput: HTMLElement | null, findVisibleInput: () => HTMLElement | null): void
  anchorRect(
    activeInput: HTMLElement | null,
    findVisibleInput: () => HTMLElement | null
  ): DOMRect | null
  setKeyLights(mode: 'skills' | 'files' | 'refs', open: boolean): void
  disconnect(): void
}

export function createPaletteDock(onOpenToggle: () => void): PaletteDock {
  const dockHost = document.createElement('span')
  dockHost.id = 'vexel-input-dock-host'
  const dockShadow = dockHost.attachShadow({ mode: 'open' })
  adoptVexelTheme(dockShadow)
  const dockStyle = document.createElement('style')
  dockStyle.textContent = DOCK_CSS

  const dockBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  dockBtn.className = 'dock-btn'
  dockBtn.setAttribute('variant', 'soft')
  dockBtn.setAttribute('size', 'sm')
  dockBtn.setAttribute('aria-label', t`Vexel — Skills (/) & Files (@)`)
  const zapIcon = createLucideIcon('zap', 13, '#1a73e8')
  dockBtn.append(zapIcon, document.createTextNode('Vexel'))

  const keysWrap = document.createElement('span')
  keysWrap.className = 'dock-keys'
  const kSlash = document.createElement('kbd')
  kSlash.textContent = '/'
  const kAt = document.createElement('kbd')
  kAt.textContent = '@'
  keysWrap.append(kSlash, kAt)
  dockBtn.appendChild(keysWrap)

  dockShadow.append(dockStyle, dockBtn)
  dockBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onOpenToggle()
  })
  dockBtn.addEventListener('pointerdown', () => {
    animate(dockBtn, { scale: 0.95 }, { preset: 'press' })
  })
  dockBtn.addEventListener('pointerup', () => {
    animate(dockBtn, { scale: 1 }, { preset: 'release' })
  })
  dockBtn.addEventListener('pointerleave', () => {
    animate(dockBtn, { scale: 1 }, { preset: 'release' })
  })

  let observedPlate: HTMLElement | null = null
  let repositionHandler: (() => void) | null = null
  const plateObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (repositionHandler) repositionHandler()
        })
      : null

  function findPlate(input: HTMLElement): HTMLElement {
    return input.closest(A.composerPlateSelector) || input.parentElement || input
  }

  return {
    dockHost,
    setOpenUi(open: boolean): void {
      dockBtn.classList.toggle('active', open)
    },
    setReposition(fn: () => void): void {
      repositionHandler = fn
    },
    setKeyLights(mode, open): void {
      const filesMode = mode === 'files'
      kSlash.classList.toggle('lit', open && !filesMode)
      kAt.classList.toggle('lit', open && filesMode)
    },
    mountIntoInput(activeInput, findVisibleInput) {
      if (observedPlate && !observedPlate.isConnected) {
        plateObserver?.disconnect()
        observedPlate = null
      }
      const input = activeInput && document.contains(activeInput) ? activeInput : findVisibleInput()
      if (!input) return
      const plate = findPlate(input)
      if (plate !== observedPlate) {
        plateObserver?.disconnect()
        plateObserver?.observe(plate)
        observedPlate = plate
      }
      const toolbarRow = plate.querySelector(A.toolbarRow)
      if (toolbarRow) {
        if (dockHost.parentElement !== toolbarRow) {
          dockHost.style.position = ''
          dockHost.style.top = ''
          dockHost.style.left = ''
          const chipsContainer = toolbarRow.querySelector(A.toolbarChips)
          if (chipsContainer) {
            toolbarRow.insertBefore(dockHost, chipsContainer)
          } else {
            toolbarRow.appendChild(dockHost)
          }
          animate(dockBtn, { opacity: 1, scale: 1 }, { preset: 'enter' })
        }
        return
      }
      const searchForm = input.closest(A.searchForm) as HTMLElement | null
      if (searchForm && !input.closest(A.composerPlate)) {
        const inputRect = input.getBoundingClientRect()
        let row: HTMLElement | null = input.parentElement
        while (row && row !== searchForm) {
          const cs = window.getComputedStyle(row)
          const rightCtrl = Array.from(row.querySelectorAll('button, [role="button"]')).find(
            (el) => {
              const h = el as HTMLElement
              if (dockHost.contains(h) || h.offsetParent === null) return false
              const r = h.getBoundingClientRect()
              return r.width >= 16 && r.height >= 16 && r.left >= inputRect.right - 24
            }
          ) as HTMLElement | undefined
          if (cs.display.includes('flex') && cs.flexWrap !== 'wrap' && rightCtrl) {
            const rightBranch = Array.from(row.children).find(
              (ch) => ch !== dockHost && ch.contains(rightCtrl)
            )
            if (rightBranch) {
              if (dockHost.parentElement !== row || dockHost.nextSibling !== rightBranch) {
                dockHost.style.position = ''
                dockHost.style.top = ''
                dockHost.style.left = ''
                dockHost.style.flexShrink = '0'
                dockHost.style.alignSelf = 'center'
                dockHost.style.marginLeft = '4px'
                dockHost.style.marginRight = '6px'
                row.insertBefore(dockHost, rightBranch)
                animate(dockBtn, { opacity: 1, scale: 1 }, { preset: 'enter' })
              }
              return
            }
          }
          row = row.parentElement
        }
      }
      if (dockHost.parentElement !== document.body) {
        document.body.appendChild(dockHost)
      }
      const rect = plate.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        dockHost.style.position = 'fixed'
        dockHost.style.zIndex = '2147483645'
        dockHost.style.flexShrink = ''
        dockHost.style.alignSelf = ''
        dockHost.style.marginLeft = ''
        dockHost.style.marginRight = ''
        dockHost.style.top = rect.bottom + 8 + 'px'
        dockHost.style.left = Math.max(12, rect.right - 122) + 'px'
      }
    },
    anchorRect(activeInput, findVisibleInput) {
      const input = activeInput && document.contains(activeInput) ? activeInput : findVisibleInput()
      if (!input) return null
      const rect = findPlate(input).getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return null
      return rect
    },
    disconnect(): void {
      plateObserver?.disconnect()
      observedPlate = null
    },
  }
}
