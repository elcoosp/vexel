/**
 * session-modes — the M93 mode bar (linkedom DOM tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M93.md):
 *   - "Mode picker and indicator in the composer." — the bar mounts a
 *     shadow-DOM host (data-vexel-ui) with the picker, the placement
 *     selector and the Apply control; the indicator mirrors the state.
 *   - "Instruction placement strategy … configurable." — the placement
 *     selector feeds the compose decision table (first message vs each).
 *   - "Guard against mode text leaking into exports unless chosen." —
 *     with a mode active, the export dialog gains the include switch
 *     (default OFF) and the rendered document carries no preface unless
 *     the switch is turned on.
 *   - "Indicator always reflects true state." — select, apply, exit and
 *     a hydrated store all move the indicator in lockstep.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initSessionModes } from '../../src/features/session-modes-bar'
import {
  modePrefaceOpen,
  resolveLiveSessionMode,
  type SessionModesStorePort,
  type ThreadModeMemory,
} from '../../src/features/session-modes'
import { openExportDialog } from '../../src/features/export-dialog'
import { initLiveSettings } from '../../src/settings/store'
import { memoryAreaPort } from '../../src/storage/store'

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms))

const THREAD = 'example.com/chat/abc'

const originalCreateElement = document.createElement.bind(document)

interface CapturedDownload {
  name: string
  blob: Blob
}

let downloads: CapturedDownload[] = []
let notifications: Array<{ title: string; kind: string }> = []
let lastBlob: Blob = new Blob([])

function installDownloadCapture(): void {
  document.createElement = ((tag: string) => {
    const el = originalCreateElement(tag)
    if (tag === 'a') {
      const anchor = el as HTMLAnchorElement
      anchor.click = () => {
        downloads.push({ name: anchor.download, blob: lastBlob })
      }
    }
    return el
  }) as typeof document.createElement
  globalThis.URL.createObjectURL = ((blob: Blob) => {
    lastBlob = blob
    return 'blob:export'
  }) as typeof URL.createObjectURL
  globalThis.URL.revokeObjectURL = () => {}
}

const notifyFn = (input: { title: string; kind: string }): void => {
  notifications.push(input)
}

function barHost(): HTMLElement | null {
  return document.querySelector('vexel-session-modes')
}

function barShadow(): ShadowRoot | null {
  return barHost()?.shadowRoot ?? null
}

function picker(): HTMLSelectElement | null {
  return barShadow()?.querySelector('.mode-picker') ?? null
}

function placement(): HTMLSelectElement | null {
  return barShadow()?.querySelector('.mode-placement') ?? null
}

function applyButton(): HTMLButtonElement | null {
  return barShadow()?.querySelector('.mode-apply') ?? null
}

function indicator(): HTMLElement | null {
  return barShadow()?.querySelector('.mode-indicator') ?? null
}

/**
 * linkedom's <select> exposes a getter-only `value`; tests drive the
 * selection through the option elements (the one setter every engine
 * honors).
 */
function chooseOption(sel: HTMLSelectElement, value: string): void {
  for (const opt of Array.from(sel.options)) {
    if (opt.value === value) {
      opt.selected = true
      return
    }
  }
}

function composer(): HTMLTextAreaElement {
  const ta = originalCreateElement('textarea')
  ta.value = 'the draft text'
  document.body.appendChild(ta)
  return ta
}

beforeEach(() => {
  document.body.innerHTML = ''
  downloads = []
  notifications = []
  lastBlob = new Blob([])
  installDownloadCapture()
})

afterEach(() => {
  document.body.innerHTML = ''
  document.createElement = originalCreateElement
})

describe('M93 — the mode bar (picker, indicator, placement, apply)', () => {
  it('mounts the picker, placement selector, apply control and indicator in a shadow host', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    expect(barHost()?.getAttribute('data-vexel-ui')).toBe('true')
    expect(picker()?.getAttribute('aria-label')).toContain('session mode')
    expect(picker()?.options.length).toBe(4) // Off + the three built-ins
    expect(placement()?.options.length).toBe(2)
    expect(applyButton()?.getAttribute('aria-label')).toContain('Apply')
    expect(indicator()?.textContent).toContain('none')
    dispose()
  })

  it('selecting a mode composes the first-message preface into the composer and moves the indicator', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(ta.value).toContain(modePrefaceOpen('architect-mode'))
    expect(ta.value).toContain('the draft text')
    expect(indicator()?.textContent).toContain('Architect')
    expect(select.value).toBe('architect-mode')
    expect(resolveLiveSessionMode(THREAD)?.modeId).toBe('architect-mode')
    dispose()
  })

  it('first-message placement refuses a second preface and says so', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const once = ta.value
    applyButton()?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(ta.value).toBe(once)
    expect(notifications.at(-1)?.title).toContain('first message')
    dispose()
  })

  it('every-message placement applies the preface on every Apply', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const place = placement() as HTMLSelectElement
    chooseOption(place, 'every-message')
    place.dispatchEvent(new Event('change', { bubbles: true }))
    applyButton()?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(ta.value.split(modePrefaceOpen('architect-mode')).length).toBe(3) // two prefaces
    applyButton()?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(ta.value.split(modePrefaceOpen('architect-mode')).length).toBe(4) // three prefaces
    dispose()
  })

  it('choosing Off exits the mode: the indicator resets and the memory clears', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(resolveLiveSessionMode(THREAD)).not.toBeNull()
    chooseOption(select, '')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(resolveLiveSessionMode(THREAD)).toBeNull()
    expect(indicator()?.textContent).toContain('none')
    dispose()
  })

  it('hydrates from the store so a reloaded page resumes the thread mode', async () => {
    const ta = composer()
    const saved: ThreadModeMemory[] = []
    const store: SessionModesStorePort = {
      load: async () => ({
        [THREAD]: { modeId: 'reviewer-mode', placement: 'every-message', appliedTurns: 1 },
      }),
      save: async (memory) => {
        saved.push(memory)
      },
    }
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, store, activeInput: () => ta }
    )
    await settle()
    expect(indicator()?.textContent).toContain('Reviewer')
    expect(resolveLiveSessionMode(THREAD)?.modeId).toBe('reviewer-mode')
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(saved.length).toBe(1)
    expect(saved[0]?.[THREAD]?.modeId).toBe('architect-mode')
    dispose()
  })

  it('dispose removes the bar and stops reacting to the picker', () => {
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    dispose()
    expect(barHost()).toBeNull()
    const orphan = composer()
    const select = picker()
    expect(select).toBeNull()
    // No listeners left: re-init and dispose must not resurrect the old one.
    const dispose2 = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    dispose2()
    expect(orphan.value).toBe('the draft text')
  })
})

// ---------------------------------------------------------------------------
// The export guard — "Guard against mode text leaking into exports unless
// chosen."
// ---------------------------------------------------------------------------

function modeThread(): void {
  document.body.innerHTML = `
    <main>
      <div class="CKgc1d" data-scope-id="turn">
        <div jsname="eFVkfb">[[vexel-mode:architect-mode]]
You are acting as a software architect for this thread.
[[/vexel-mode]]

Ship the login page</div>
        <div data-subtree="aimc"><p>Answer one.</p></div>
      </div>
      <div class="CKgc1d" data-scope-id="turn">
        <div jsname="eFVkfb">Now the tests</div>
        <div data-subtree="aimc"><p>Answer two.</p></div>
      </div>
    </main>
  `
}

function dialogShadow(): ShadowRoot | null {
  // The dialog host is a plain div; the session-mode bar mounts its own
  // vexel-session-modes host and must not match.
  return document.querySelector('div[data-vexel-ui="true"]')?.shadowRoot ?? null
}

const byText = (text: string): HTMLElement | null =>
  [...(dialogShadow()?.querySelectorAll('button') ?? [])].find(
    (el) => el.textContent?.trim() === text
  ) ?? null

describe('M93 — the export dialog guards the mode text', () => {
  it('with no mode active the dialog has no include switch and exports unchanged', async () => {
    const controller = initLiveSettings({ ports: { area: memoryAreaPort() } })
    await controller.ready()
    modeThread()
    openExportDialog(notifyFn)
    expect(dialogShadow()?.querySelector('.mode-include-switch')).toBeNull()
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    const text = await downloads[0]!.blob.text()
    expect(text).toContain('Ship the login page')
  })

  it('with a mode active the preface is stripped by default and kept when opted in', async () => {
    const controller = initLiveSettings({ ports: { area: memoryAreaPort() } })
    await controller.ready()
    // Stub the dialog's thread key (the module reads document.URL).
    Object.defineProperty(document, 'URL', {
      value: 'https://' + THREAD,
      configurable: true,
    })
    modeThread()
    const ta = composer()
    const dispose = initSessionModes(
      { ui: { notify: notifyFn } },
      { threadKey: () => THREAD, activeInput: () => ta }
    )
    const select = picker() as HTMLSelectElement
    chooseOption(select, 'architect-mode')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    openExportDialog(notifyFn)
    const modeSwitch = dialogShadow()?.querySelector('.mode-include-switch') as HTMLElement | null
    expect(modeSwitch).not.toBeNull()
    // Default OFF: the preface stays out of the export.
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    let text = await downloads[0]!.blob.text()
    expect(text).toContain('Ship the login page')
    expect(text).not.toContain('[[vexel-mode:architect-mode]]')
    // Opt in: the preface rides along.
    downloads = []
    openExportDialog(notifyFn)
    const modeSwitch2 = dialogShadow()?.querySelector('.mode-include-switch') as HTMLElement | null
    modeSwitch2?.setAttribute('aria-checked', 'true')
    modeSwitch2?.setAttribute('checked', '')
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    text = await downloads[0]!.blob.text()
    expect(text).toContain('[[vexel-mode:architect-mode]]')
    dispose()
    delete (document as { URL?: unknown }).URL
  })
})
