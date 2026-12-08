/**
 * M37 (milestones/M37.md) — the keyboard shortcut cheat sheet.
 *
 * "Cheat sheet overlay and docs generated from the registry." The overlay
 * renders the LIVE registry (defaults + settings remaps, platform-correct
 * display) grouped by `when` context, as an accessible shadow-DOM dialog:
 * role=dialog + aria-modal, focus trap and restore via the M31 a11y seam,
 * Esc/backdrop close. The docs table (`docs/shortcuts.md`) is generated
 * from the same registry by scripts/generate-shortcuts-docs.ts and pinned
 * by a docs-match-code test.
 *
 * The binding lives in the central keymap (registry id help.cheatSheet);
 * the chrome.commands global command (`toggle-cheat-sheet`, M37 scope
 * "chrome.commands for global ones") reaches the page through the
 * background → tabs.sendMessage bridge and toggles the same overlay.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { focusablesIn, saveFocus, trapTabKey } from '@vexel/ui'
import { formatComboForDisplay, parseCombo, type WhenContext } from '@vexel/core'
import { getShortcutCenter } from './shortcut-center.ts'
import type { NotifyFn } from './notify.ts'

const COMMAND_MESSAGE_TYPE = 'cheat-sheet-toggle'

const DESCRIPTIONS: Record<string, () => string> = {
  'thread.scrollLastPrompt': () => t`Scroll to your last prompt`,
  'thread.nextPrompt': () => t`Jump to the next prompt`,
  'thread.prevPrompt': () => t`Jump to the previous prompt`,
  'thread.nextCodeBlock': () => t`Jump to the next code block`,
  'thread.prevCodeBlock': () => t`Jump to the previous code block`,
  'notify.history': () => t`Open the notification history drawer`,
  'history.open': () => t`Open the prompt history panel`,
  'library.open': () => t`Open the thread library panel`,
  'help.cheatSheet': () => t`Show this cheat sheet`,
  'palette.close': () => t`Close the palette`,
  'palette.next': () => t`Move the selection down`,
  'palette.prev': () => t`Move the selection up`,
  'palette.expand': () => t`Preview the selected file`,
  'palette.dirUp': () => t`Go to the parent folder`,
  'palette.attach': () => t`Attach the selected entry`,
  'palette.toggleMulti': () => t`Toggle multi-select on the selected rows`,
}

const SECTION_LABELS: Record<WhenContext, () => string> = {
  global: () => t`On the page (never while typing)`,
  'palette-open': () => t`While the palette is open`,
}

const OVERLAY_CSS = `
:host { all: initial; }
.backdrop { position: fixed; inset: 0; z-index: 2147483646; display: none; align-items: center; justify-content: center; background: rgba(32, 33, 36, 0.45); backdrop-filter: blur(2px); font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
.backdrop.open { display: flex; }
.panel { background: #ffffff; color: #202124; width: 460px; max-width: calc(100vw - 32px); max-height: min(70vh, 520px); overflow-y: auto; border-radius: 14px; border: 1px solid #dadce0; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3); padding: 18px 20px 14px; }
h2 { margin: 0 0 2px; font-size: 16px; font-weight: 600; }
.hint { margin: 0 0 12px; font-size: 12px; color: #5f6368; }
.section { margin: 12px 0 6px; font-size: 11px; font-weight: 700; letter-spacing: 0.4px; text-transform: uppercase; color: #1a73e8; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 2px; border-bottom: 1px solid #f1f3f4; }
.row:last-child { border-bottom: none; }
.label { font-size: 13px; color: #202124; }
.keys { display: inline-flex; gap: 4px; flex-shrink: 0; }
kbd { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-weight: 600; line-height: 1; background: #f1f3f4; border: 1px solid #dadce0; border-bottom-width: 2px; padding: 3px 6px; border-radius: 5px; color: #3c4043; white-space: nowrap; }
.close { position: absolute; top: 12px; right: 14px; border: none; background: transparent; color: #5f6368; font-size: 16px; cursor: pointer; padding: 4px; line-height: 1; }
`

let overlay: { host: HTMLElement; backdrop: HTMLElement; restore: () => void } | null = null

function closeCheatSheet(): void {
  if (!overlay) return
  overlay.restore()
  overlay.host.remove()
  overlay = null
}

function openCheatSheet(): void {
  if (overlay) {
    closeCheatSheet()
    return
  }
  const center = getShortcutCenter()
  const host = document.createElement('div')
  host.id = 'vexel-cheat-sheet-host'
  host.dataset.vexelUi = 'cheat-sheet'
  const root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = OVERLAY_CSS
  const backdrop = document.createElement('div')
  backdrop.className = 'backdrop'
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', t`Keyboard shortcuts`)
  const title = document.createElement('h2')
  title.textContent = t`Keyboard shortcuts`
  const hint = document.createElement('p')
  hint.className = 'hint'
  hint.textContent = t`Remap the page shortcuts in the options page; the browser-level shortcut is managed on the extensions page.`
  panel.append(title, hint)
  const bindings = center.bindings()
  const platform = center.platform()
  for (const when of ['global', 'palette-open'] as const) {
    const section = document.createElement('div')
    section.className = 'section'
    section.textContent = SECTION_LABELS[when]()
    panel.append(section)
    for (const binding of bindings.filter((b) => b.when === when)) {
      const row = document.createElement('div')
      row.className = 'row'
      const label = document.createElement('span')
      label.className = 'label'
      label.textContent = DESCRIPTIONS[binding.id]?.() ?? binding.id
      const keys = document.createElement('span')
      keys.className = 'keys'
      const combo = parseCombo(binding.combo, platform)
      for (const part of (combo ? formatComboForDisplay(combo, platform) : binding.combo).split(
        '+'
      )) {
        const kbd = document.createElement('kbd')
        kbd.textContent = part
        keys.append(kbd)
      }
      row.append(label, keys)
      panel.append(row)
    }
  }
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close`)
  closeBtn.textContent = '×'
  closeBtn.addEventListener('click', () => closeCheatSheet())
  panel.append(closeBtn)
  backdrop.append(panel)
  root.append(style, backdrop)
  document.body.appendChild(host)

  const restore = saveFocus(document)
  overlay = { host, backdrop, restore }
  backdrop.classList.add('open')
  // Move focus into the dialog (first focusable = the close control); the
  // saved trigger is restored on close (BUG-30 semantics via saveFocus).
  const focusables = focusablesIn(panel)
  focusables[0]?.focus()

  const onKeydown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      closeCheatSheet()
      return
    }
    if (kev.key === 'Tab') trapTabKey(ev, panel)
  }
  backdrop.addEventListener('keydown', onKeydown)
  backdrop.addEventListener('mousedown', (ev) => {
    if (ev.target === backdrop) closeCheatSheet()
  })
}

/** Toggle the overlay (the binding and the chrome.commands bridge call this). */
export function toggleCheatSheet(): void {
  if (overlay) closeCheatSheet()
  else openCheatSheet()
}

/** True while the overlay is open (tests). */
export function isCheatSheetOpen(): boolean {
  return overlay !== null
}

/** Feature init: central-keymap binding + the chrome.commands bridge. */
export function initCheatSheet(_notify: NotifyFn): () => void {
  const center = getShortcutCenter()
  const offBinding = center.register('help.cheatSheet', () => toggleCheatSheet())
  const onMessage = (message: unknown): void => {
    if (
      !!message &&
      typeof message === 'object' &&
      (message as { type?: string }).type === COMMAND_MESSAGE_TYPE
    ) {
      toggleCheatSheet()
    }
  }
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        runtime?: {
          onMessage?: {
            addListener?: (fn: (message: unknown) => void) => void
            removeListener?: (fn: (message: unknown) => void) => void
          }
        }
      }
    }
  ).chrome?.runtime?.onMessage
  chromeApi?.addListener?.(onMessage)
  return () => {
    offBinding()
    chromeApi?.removeListener?.(onMessage)
    closeCheatSheet()
  }
}
