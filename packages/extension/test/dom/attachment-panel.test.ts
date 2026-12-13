/**
 * M41 (milestones/M41.md) — Attachment manager panel: the DOM surface.
 *
 * M41.md scope lines pinned here (quoted verbatim):
 *   "Adapter API to list composer attachments and remove them."
 *   "Panel anchored to the composer with list, per-item size/tokens/secret
 *    status."
 *   "Rename and reorder where the host allows, else re-attach."
 *   "Total budget meter with warnings."
 *   "Keyboard operability and announcements."
 *
 * M41.md acceptance criteria pinned here (quoted verbatim):
 *   - "Removing in the panel removes the real attachment." ← first test.
 *   - "Panel always reflects host state within 300 ms." ← the sync test
 *     (a composer mutation must reach the panel within the window).
 *   - Totals ±5% is pinned on the pure side (attachment-ledger.test.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { AdapterAttachment } from '../../src/adapters/types'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  closeAttachmentPanel,
  getOpenAttachmentPanel,
  openAttachmentPanel,
  type AttachmentPanelDeps,
} from '../../src/features/attachment-panel'
import {
  resetAutomationGateForTests,
  setAutomationKillSwitchProvider,
} from '../../src/features/automation-guardrails'

class MockDT {
  items = {
    files: [] as File[],
    add(f: File) {
      this.files.push(f)
    },
  }
  get files() {
    return this.items.files as unknown as FileList
  }
}

function setFiles(input: HTMLInputElement, files: File[]): void {
  const dt = new MockDT()
  for (const f of files) dt.items.add(f)
  input.files = dt.files as unknown as FileList
}

function composerFixture(): HTMLInputElement {
  document.body.innerHTML = `
    <form id="composer">
      <div data-xid="aim-mars-input-plate" id="plate">
        <textarea id="prompt"></textarea>
      </div>
      <input type="file" id="form-input" />
    </form>
  `
  return document.getElementById('form-input') as HTMLInputElement
}

function deps(overrides?: Partial<AttachmentPanelDeps>): AttachmentPanelDeps {
  const composer = document.getElementById('composer') as HTMLElement
  return {
    composer,
    adapter: undefined,
    notify: () => undefined,
    tokenBudget: 60_000,
    scanMode: 'warn',
    ...overrides,
  }
}

function panelRows(): HTMLElement[] {
  const host = document.querySelector('vexel-attachment-panel')
  if (!host) return []
  const shadow = (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
  return Array.from(shadow.querySelectorAll('.row'))
}

function panelButton(shadow: ShadowRoot, key: string, index = 0): HTMLButtonElement {
  const buttons = Array.from(
    shadow.querySelectorAll<HTMLButtonElement>(`button[data-act="${key}"]`)
  )
  const btn = buttons[index]
  if (!btn) throw new Error(`panel is missing the ${key} action at index ${index}`)
  return btn
}

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-attachment-panel')
  if (!host) throw new Error('the attachment panel is not open')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

beforeEach(() => {
  document.body.innerHTML = ''
  ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  closeAttachmentPanel()
  resetAutomationGateForTests()
})

describe('M41 — "Removing in the panel removes the real attachment"', () => {
  it('remove deletes the file from the composer input and re-renders', () => {
    const input = composerFixture()
    setFiles(input, [
      new File(['one'], 'paste-a1b2c3d4.txt', { type: 'text/plain' }),
      new File(['two'], 'keep-me.txt', { type: 'text/plain' }),
    ])
    openAttachmentPanel(deps())
    expect(panelRows().length).toBe(2)

    panelButton(panelShadow(), 'remove', 0).click()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names).toEqual(['keep-me.txt'])
    expect(panelRows().length).toBe(1)
    expect(panelRows()[0]?.textContent).toContain('keep-me.txt')
  })

  it('remove falls back to the adapter chip removal and verifies', () => {
    composerFixture()
    const chipRoot = document.createElement('div')
    chipRoot.setAttribute('role', 'listitem')
    chipRoot.textContent = 'dropped.bin'
    document.getElementById('plate')?.append(chipRoot)
    const removeControl = document.createElement('button')
    chipRoot.append(removeControl)

    const removed: AdapterAttachment[] = []
    const adapter = {
      id: 'google-ai-mode',
      attachments: () =>
        chipRoot.isConnected
          ? [{ root: chipRoot, name: 'dropped.bin', file: null, removeControl }]
          : [],
      removeAttachment: (att: AdapterAttachment) => {
        removed.push(att)
        att.root.remove()
        return Promise.resolve(true)
      },
    } as unknown as SiteAdapter

    openAttachmentPanel(deps({ adapter }))
    expect(panelRows().length).toBe(1)
    panelButton(panelShadow(), 'remove', 0).click()
    return Promise.resolve().then(() => {
      expect(removed).toHaveLength(1)
      expect(chipRoot.isConnected).toBe(false)
      expect(panelRows().length).toBe(0)
    })
  })

  it('the M96 kill switch blocks the adapter chip removal (guardrails on host automation)', () => {
    composerFixture()
    const chipRoot = document.createElement('div')
    chipRoot.setAttribute('role', 'listitem')
    chipRoot.textContent = 'dropped.bin'
    document.getElementById('plate')?.append(chipRoot)
    const removeControl = document.createElement('button')
    chipRoot.append(removeControl)

    const removed: AdapterAttachment[] = []
    const adapter = {
      id: 'google-ai-mode',
      attachments: () => [{ root: chipRoot, name: 'dropped.bin', file: null, removeControl }],
      removeAttachment: (att: AdapterAttachment) => {
        removed.push(att)
        return Promise.resolve(true)
      },
    } as unknown as SiteAdapter

    // M96: "Kill switch to disable automation globally." — with the switch
    // off, the automated host-control click must NOT happen, and the panel
    // says so instead of silently doing nothing.
    setAutomationKillSwitchProvider(() => true)
    const notes: Array<{ title: string }> = []
    openAttachmentPanel(deps({ adapter, notify: (n) => notes.push(n) }))
    expect(panelRows().length).toBe(1)
    panelButton(panelShadow(), 'remove', 0).click()
    return Promise.resolve().then(() => {
      expect(removed).toHaveLength(0)
      expect(chipRoot.isConnected).toBe(true)
      expect(notes.some((n) => n.title.includes('automation guardrails'))).toBe(true)
    })
  })
})

describe('M41 — "Panel always reflects host state within 300 ms"', () => {
  it('a host chip mutation reaches the panel within the window', async () => {
    const input = composerFixture()
    setFiles(input, [new File(['a'], 'seed.txt', { type: 'text/plain' })])
    openAttachmentPanel(deps())
    expect(panelRows().length).toBe(1)

    const started = Date.now()
    const holder = document.createElement('div')
    holder.setAttribute('data-sn-container', '')
    const chip = document.createElement('div')
    chip.setAttribute('role', 'listitem')
    chip.textContent = 'late-chip.bin'
    holder.append(chip)
    document.getElementById('plate')?.append(holder)

    // Push the sync to a settle point; the panel must have caught up well
    // inside the 300 ms acceptance window.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const elapsed = Date.now() - started
    const texts = panelRows().map((r) => r.textContent ?? '')
    expect(texts.some((t) => t.includes('late-chip.bin'))).toBe(true)
    expect(elapsed).toBeLessThan(300)
  })

  it('a composer file-input change (attachment added elsewhere) re-renders', async () => {
    const input = composerFixture()
    openAttachmentPanel(deps())
    expect(panelRows().length).toBe(0)
    setFiles(input, [new File(['b'], 'later.txt', { type: 'text/plain' })])
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(panelRows().length).toBe(1)
    expect(panelRows()[0]?.textContent).toContain('later.txt')
  })
})

describe('M41 — rename and reorder where the host allows', () => {
  it('rename renames the input-backed attachment in place', async () => {
    const input = composerFixture()
    setFiles(input, [new File(['body'], 'paste-11111111.txt', { type: 'text/plain' })])
    openAttachmentPanel(deps())
    panelButton(panelShadow(), 'rename', 0).click()
    const field = panelShadow().querySelector<HTMLInputElement>('input.name-input')
    expect(field).not.toBeNull()
    field!.value = 'report.py'
    field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    // The rename reads the File bytes before rebuilding it (microtasks).
    await new Promise((resolve) => setTimeout(resolve, 20))
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names).toEqual(['report.py'])
  })

  it('reorder swaps input-backed files in the real DataTransfer order', () => {
    const input = composerFixture()
    setFiles(input, [
      new File(['one'], 'first.txt', { type: 'text/plain' }),
      new File(['two'], 'second.txt', { type: 'text/plain' }),
    ])
    openAttachmentPanel(deps())
    panelButton(panelShadow(), 'down', 0).click()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names).toEqual(['second.txt', 'first.txt'])
  })

  it('chips without a remove control and without rename rights render inert', () => {
    composerFixture()
    const chipRoot = document.createElement('div')
    chipRoot.setAttribute('role', 'listitem')
    chipRoot.textContent = 'locked.bin'
    document.getElementById('plate')?.append(chipRoot)
    openAttachmentPanel(deps())
    const shadow = panelShadow()
    expect(shadow.querySelector('button[data-act="rename"]')).toBeNull()
    expect(shadow.querySelector('button[data-act="remove"]')).toBeNull()
    expect(shadow.querySelector('button[data-act="down"]')).toBeNull()
  })
})

describe('M41 — "Total budget meter with warnings"', () => {
  it('renders the totals line and flags over-budget in the meter', () => {
    const input = composerFixture()
    setFiles(input, [new File(['x'.repeat(9000)], 'big.txt', { type: 'text/plain' })])
    openAttachmentPanel(deps({ tokenBudget: 1000 }))
    const shadow = panelShadow()
    const meter = shadow.querySelector('.meter')
    expect(meter?.textContent).toContain('tokens')
    expect(meter?.classList.contains('over')).toBe(true)
  })
})

describe('M41 — "Keyboard operability and announcements"', () => {
  it('the panel is a labelled dialog with a live region and Escape closes it', () => {
    composerFixture()
    setFiles(document.getElementById('form-input') as HTMLInputElement, [
      new File(['a'], 'one.txt', { type: 'text/plain' }),
    ])
    const handle = openAttachmentPanel(deps())
    const shadow = panelShadow()
    const dialog = shadow.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-label')).toBeTruthy()
    expect(shadow.querySelector('[aria-live="polite"]')).not.toBeNull()
    for (const btn of Array.from(shadow.querySelectorAll('button'))) {
      expect((btn.textContent ?? '').length).toBeGreaterThan(0)
    }
    // Escape closes; so does the explicit close seam (the dock toggle).
    shadow
      .querySelector('.panel')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(getOpenAttachmentPanel()).toBeNull()
    handle.close()
    expect(getOpenAttachmentPanel()).toBeNull()
  })

  it('opening twice replaces the panel (never stacks duplicates)', () => {
    composerFixture()
    openAttachmentPanel(deps())
    openAttachmentPanel(deps())
    expect(document.querySelectorAll('vexel-attachment-panel').length).toBe(1)
  })
})
