/**
 * M41 (milestones/M41.md) — "Adapter API to list composer attachments and
 * remove them."
 *
 * M41.md acceptance criteria pinned here (quoted verbatim):
 *   - "Removing in the panel removes the real attachment." ← the adapter
 *     chip-removal path is what the panel falls back to; the click on the
 *     host's own remove control must be VERIFIED (the risk mitigation:
 *     "simulate user click on host remove control via adapter, verify").
 *
 * The adapter is constructed over an injected linkedom document (the M7
 * test pattern) so the composer fixture drives attachments() and
 * removeAttachment() without chrome.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  createGoogleAiModeAdapter,
  resetActiveAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'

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

function composerFixture(withChips: number): { doc: Document; plate: HTMLElement } {
  const doc = parseHTML('<!doctype html><html><head></head><body></body></html>').document
  doc.body.innerHTML = `
    <form role="search" id="form">
      <div data-xid="aim-mars-input-plate" id="plate">
        <textarea></textarea>
      </div>
      <input type="file" id="form-input" />
    </form>
  `
  const plate = doc.getElementById('plate') as HTMLElement
  for (let i = 0; i < withChips; i++) {
    const chip = doc.createElement('div')
    chip.setAttribute('role', 'listitem')
    chip.setAttribute('title', 'file-' + i + '.bin')
    chip.textContent = 'file-' + i + '.bin'
    const control = doc.createElement('button')
    control.setAttribute('jsname', 'remove-' + i)
    chip.append(control)
    plate.append(chip)
  }
  return { doc, plate }
}

beforeEach(() => {
  resetActiveAdapter()
})

describe('M41 — adapter.attachments(): the composer tray, chips + input files', () => {
  it('lists host chips with names and remove controls (data read, never label matching)', () => {
    const { doc } = composerFixture(2)
    const adapter = createGoogleAiModeAdapter({ doc })
    const items = adapter.attachments?.() ?? []
    expect(items).toHaveLength(2)
    expect(items[0]?.name).toBe('file-0.bin')
    expect(items[0]?.removeControl).not.toBeNull()
    expect(items[0]?.file).toBeNull()
    expect(items[1]?.removeControl?.getAttribute('jsname')).toBe('remove-1')
  })

  it('lists file-input-backed attachments with their File handles', () => {
    const { doc } = composerFixture(0)
    const input = doc.getElementById('form-input') as HTMLInputElement
    const dt = new MockDT()
    dt.items.add(new File(['abc'], 'paste-1234abcd.txt', { type: 'text/plain' }))
    input.files = dt.files as unknown as FileList
    const adapter = createGoogleAiModeAdapter({ doc })
    const items = adapter.attachments?.() ?? []
    expect(items).toHaveLength(1)
    expect(items[0]?.name).toBe('paste-1234abcd.txt')
    expect(items[0]?.file?.name).toBe('paste-1234abcd.txt')
    expect(items[0]?.removeControl).toBeNull()
  })

  it('returns [] outside a composer (degrades, never throws)', () => {
    const doc = parseHTML('<!doctype html><html><head></head><body></body></html>').document
    const adapter = createGoogleAiModeAdapter({ doc })
    expect(adapter.attachments?.() ?? []).toEqual([])
  })
})

describe('M41 — adapter.removeAttachment(): click, then VERIFY', () => {
  it('clicks the chip remove control and verifies the chip left the DOM', async () => {
    const { doc } = composerFixture(1)
    const adapter = createGoogleAiModeAdapter({ doc })
    const [chip] = adapter.attachments?.() ?? []
    expect(chip).toBeTruthy()
    // The host does not react to a synthetic click in the fixture — wire
    // the chip to behave like the real tray: the control removes the chip.
    chip!.removeControl?.addEventListener('click', () => chip!.root.remove())
    const ok = await (adapter.removeAttachment?.(chip!) ?? Promise.resolve(false))
    expect(ok).toBe(true)
    expect(chip!.root.isConnected).toBe(false)
  })

  it('returns false when the chip survives the click (fail-closed, not hopeful)', async () => {
    const { doc } = composerFixture(1)
    const adapter = createGoogleAiModeAdapter({ doc })
    const [chip] = adapter.attachments?.() ?? []
    // No click handler — the chip never leaves; the adapter must NOT claim
    // success (the panel then keeps the row and the user retries).
    const ok = await (adapter.removeAttachment?.(chip!) ?? Promise.resolve(false))
    expect(ok).toBe(false)
    expect(chip!.root.isConnected).toBe(true)
  })

  it('input-backed attachments have no host control — removal goes through the file seam', async () => {
    const { doc } = composerFixture(0)
    const input = doc.getElementById('form-input') as HTMLInputElement
    const dt = new MockDT()
    dt.items.add(new File(['abc'], 'paste-1234abcd.txt'))
    input.files = dt.files as unknown as FileList
    const adapter = createGoogleAiModeAdapter({ doc })
    const [att] = adapter.attachments?.() ?? []
    expect(att?.removeControl).toBeNull()
    expect(await (adapter.removeAttachment?.(att!) ?? Promise.resolve(false))).toBe(false)
  })
})
