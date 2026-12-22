/**
 * M37 (milestones/M37.md) — the cheat-sheet overlay (dom project).
 *
 * Acceptance criterion: "Cheat sheet lists all bindings." Pinned here at
 * the DOM level: the overlay opens through the central keymap binding
 * (help.cheatSheet), is an accessible dialog (role + aria-label), lists
 * both `when` contexts with platform-correct combos, and closes via Escape
 * (the M31 focus seam restores the trigger). The chrome.commands bridge
 * (background → tabs.sendMessage → onMessage) drives the same toggle.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { formatComboForDisplay, parseCombo } from '@vexel/core'
import {
  initCheatSheet,
  isCheatSheetOpen,
  toggleCheatSheet,
} from '../../src/features/cheat-sheet.ts'
import { detectShortcutPlatform } from '../../src/features/shortcut-center.ts'
import '../../src/i18n'

function overlay(): Element | null {
  return document.querySelector('[data-vexel-ui="cheat-sheet"]')
}

const noop = (): void => {}

afterEach(() => {
  if (isCheatSheetOpen()) toggleCheatSheet()
})

/** Install a chrome.runtime.onMessage capture (the bridge the bg uses). */
function captureRuntimeMessages(): Array<(message: unknown) => void> {
  const listeners: Array<(message: unknown) => void> = []
  ;(globalThis as unknown as { chrome?: unknown }).chrome = {
    runtime: {
      onMessage: {
        addListener: (fn: (message: unknown) => void) => listeners.push(fn),
        removeListener: (fn: (message: unknown) => void) => {
          const i = listeners.indexOf(fn)
          if (i >= 0) listeners.splice(i, 1)
        },
      },
    },
  }
  return listeners
}

describe('M37 — the cheat-sheet overlay', () => {
  it('opens through the registry binding, renders as an accessible dialog, and closes on Escape', () => {
    const dispose = initCheatSheet(noop)
    try {
      expect(overlay()).toBeNull()
      // The binding dispatch: Alt+/ (the default help.cheatSheet combo).
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', altKey: true, bubbles: true })
      )
      expect(isCheatSheetOpen()).toBe(true)
      const panel = overlay()!.shadowRoot!.querySelector('[role="dialog"]')
      expect(panel).toBeTruthy()
      expect(panel!.getAttribute('role')).toBe('dialog')
      expect(panel!.getAttribute('aria-label')).toBeTruthy()
      const text = panel!.textContent ?? ''
      // Both contexts are listed; kbd parts split combos. The display form is
      // platform-correct (⌥ on apple, "Alt" elsewhere), so derive it from the
      // same engine instead of hard-coding one platform.
      const platform = detectShortcutPlatform()
      const shown = (combo: string): string =>
        (formatComboForDisplay(parseCombo(combo, platform)!, platform) ?? '').replaceAll('+', '')
      expect(text).toContain(shown('Alt+/'))
      expect(text).toContain(shown('Alt+N'))
      expect(text).toContain(shown('Alt+ArrowDown'))
      expect(text).toContain(shown('Escape'))
      expect(text).toContain('While the palette is open')
      expect(text).toContain('On the page (never while typing)')
      // Escape closes (the overlay owns the key while open).
      panel!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(isCheatSheetOpen()).toBe(false)
      expect(overlay()).toBeNull()
    } finally {
      dispose()
    }
  })

  it('the chrome.commands bridge message toggles the same overlay', () => {
    const listeners = captureRuntimeMessages()
    const dispose = initCheatSheet(noop)
    try {
      expect(listeners.length).toBe(1)
      // The background pushes { type: 'cheat-sheet-toggle' } through
      // chrome.tabs.sendMessage; the page-side listener toggles.
      listeners[0]!({ type: 'cheat-sheet-toggle' })
      expect(isCheatSheetOpen()).toBe(true)
      listeners[0]!({ type: 'cheat-sheet-toggle' })
      expect(isCheatSheetOpen()).toBe(false)
      // Unrelated messages are ignored.
      listeners[0]!({ type: 'something-else' })
      expect(isCheatSheetOpen()).toBe(false)
    } finally {
      dispose()
      delete (globalThis as unknown as { chrome?: unknown }).chrome
    }
  })

  it('dispose closes the overlay and unregisters', () => {
    captureRuntimeMessages()
    const dispose = initCheatSheet(noop)
    toggleCheatSheet()
    expect(isCheatSheetOpen()).toBe(true)
    dispose()
    expect(isCheatSheetOpen()).toBe(false)
    expect(overlay()).toBeNull()
  })
})
