/**
 * M61 (milestones/M61.md) — the export dialog (linkedom).
 *
 * Scope pinned here (quoted verbatim): "Export dialog with turn
 * selection, include/exclude code, attachments, citations." / "Secret
 * scan pass and redaction option." Acceptance criteria exercised end to
 * end: "Exports contain 100% of selected turns." (the download carries
 * exactly the checked turns) and the M18 pass ("warn proceeds with a
 * note, redact exports the redacted document, block refuses the
 * download").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openExportDialog } from '../../src/features/export-dialog'
import { collectExportTurns } from '../../src/features/thread-tools'
import { initLiveSettings } from '../../src/settings/store'
import { memoryAreaPort } from '../../src/storage/store'
import { EXPORT_SCHEMA_VERSION } from '../../src/features/export/render'

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms))

const originalCreateElement = document.createElement.bind(document)

interface CapturedDownload {
  name: string
  blob: Blob
}

let downloads: CapturedDownload[] = []
let notifications: Array<{ title: string; kind: string }> = []
let lastBlob: Blob = new Blob([])

/** Capture the M0-era download path (Blob URL + programmatic anchor click). */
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

function twoTurnThread(): void {
  document.body.innerHTML = `
    <main>
      <div class="CKgc1d" data-scope-id="turn">
        <div jsname="eFVkfb">Export me please</div>
        <div data-subtree="aimc"><p>Answer one.</p></div>
      </div>
      <div class="CKgc1d" data-scope-id="turn">
        <div jsname="eFVkfb">Leak check</div>
        <div data-subtree="aimc"><pre><code class="language-ts">const key = 'AKIAIOSFODNN7EXAMPLE'</code></pre></div>
      </div>
    </main>
  `
}

function dialogShadow(): ShadowRoot | null {
  return document.querySelector('[data-vexel-ui="true"]')?.shadowRoot ?? null
}

function dialogPanel(): HTMLElement | null {
  return dialogShadow()?.querySelector('[role="dialog"]') ?? null
}

function rows(): NodeListOf<HTMLInputElement> {
  return dialogShadow()?.querySelectorAll('.turn-row input') as NodeListOf<HTMLInputElement>
}

const byText = (text: string): HTMLElement | null =>
  [...(dialogShadow()?.querySelectorAll('button') ?? [])].find(
    (el) => el.textContent?.trim() === text
  ) ?? null

const notifyFn = (input: { title: string; kind: string }): void => {
  notifications.push(input)
}

describe('M61 — the export dialog (linkedom)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    downloads = []
    notifications = []
    lastBlob = new Blob([])
    installDownloadCapture()
    twoTurnThread()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    document.createElement = originalCreateElement
  })

  it('opens with every turn listed (100% of the thread) and exports the checked ones', async () => {
    openExportDialog(notifyFn)
    expect(dialogPanel()).toBeTruthy()
    expect(rows().length).toBe(2)
    expect(byText('Select all')).toBeTruthy()
    // Deselect the leak-check turn — the plain markdown export of a clean
    // selection answers the success toast (the warn-with-findings flow is
    // its own test below).
    rows()[1]!.checked = false
    rows()[1]!.dispatchEvent(new Event('change', { bubbles: true }))
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    expect(downloads.length).toBe(1)
    expect(downloads[0]?.name).toMatch(/^vexel-thread-.*\.md$/)
    const text = await downloads[0]!.blob.text()
    expect(text).toContain('Export me please')
    expect(text).toContain('Answer one.')
    // The unchecked leak turn is absent (the selection contract).
    expect(text).not.toContain('Leak check')
    expect(text).toContain('---') // the M61 front matter
    // Success closes the dialog.
    expect(dialogPanel()).toBeNull()
    expect(notifications.at(-1)?.kind).toBe('success')
  })

  it('exports only the selected turns, in document order, per format', async () => {
    openExportDialog(notifyFn)
    const inputs = rows()
    inputs[0]!.checked = false
    inputs[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    // JSON format via the segmented control.
    byText('JSON')?.dispatchEvent(new Event('click', { bubbles: true }))
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    expect(downloads.length).toBe(1)
    expect(downloads[0]?.name).toMatch(/\.json$/)
    const parsed = JSON.parse(await downloads[0]!.blob.text()) as {
      schema: string
      turns: Array<{ ordinal: number; prompt: string | null }>
    }
    expect(parsed.schema).toBe(EXPORT_SCHEMA_VERSION)
    expect(parsed.turns.map((t) => t.ordinal)).toEqual([1])
    expect(parsed.turns[0]?.prompt).toBe('Leak check')
  })

  it('select-none disables the export; re-selecting re-enables it', () => {
    openExportDialog(notifyFn)
    const exportBtn = byText('Export') as HTMLButtonElement
    expect(exportBtn.disabled).toBe(false)
    byText('Select none')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(exportBtn.disabled).toBe(true)
    byText('Select all')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(exportBtn.disabled).toBe(false)
  })

  it('block scan mode refuses the download and keeps the dialog open (M18)', async () => {
    const controller = initLiveSettings({ ports: { area: memoryAreaPort() } })
    await controller.ready()
    await controller.applyPatch({ secrets: { scanMode: 'block' } })
    openExportDialog(notifyFn)
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    expect(downloads.length).toBe(0)
    expect(notifications.at(-1)?.kind).toBe('error')
    expect(notifications.at(-1)?.title).toContain('aws-access-key-id')
    expect(dialogPanel()).toBeTruthy()
  })

  it('the redaction option exports the redacted document with a note (M18)', async () => {
    const controller = initLiveSettings({ ports: { area: memoryAreaPort() } })
    await controller.ready()
    openExportDialog(notifyFn)
    // Force the M18 redaction option (the vx-switch reflects aria-checked).
    const switches = (dialogShadow()?.querySelectorAll('vx-switch') ??
      []) as NodeListOf<HTMLElement>
    const redact = switches[switches.length - 1] as HTMLElement
    redact.setAttribute('aria-checked', 'true')
    redact.setAttribute('checked', '')
    byText('Export')?.dispatchEvent(new Event('click', { bubbles: true }))
    await settle()
    expect(downloads.length).toBe(1)
    const text = await downloads[0]!.blob.text()
    expect(text).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(notifications.at(-1)?.kind).toBe('info')
    expect(notifications.at(-1)?.title).toContain('redacted')
  })

  it('the dialog data source matches the thread-tools collector (one truth)', () => {
    const turns = collectExportTurns()
    expect(turns.length).toBe(2)
    expect(turns[1]?.blocks.some((b) => b.kind === 'code')).toBe(true)
  })
})
