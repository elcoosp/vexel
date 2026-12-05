/**
 * M0.3 (milestones/M0.md, BUG-05 + BUG-06) — the large-paste pipeline never
 * loses the paste and targets the composer's own attachment input.
 *
 * M0.md BUG-05 pins:
 *   "(a) Picks the **first** `input[type=file]` on the page — on Google that
 *   can be the Lens/image-search input. (b) Assigns `input.files = …`,
 *   **replacing** attachments already added. (c) The drag-event fallback shows
 *   "Attached file" without verifying anything attached. (d) The paste is
 *   `preventDefault`-ed **before** the upload succeeds, so a failed attach
 *   **loses the user's text**. (e) Same-second pastes get identical file names."
 *
 * M0.md BUG-06 pins:
 *   "`contenteditable="plaintext-only"` and `contenteditable=""` are not
 *   matched … Use `el.isContentEditable`; test with all three values."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  interceptLargePaste,
  resolvePromptInput,
  uploadAsTextFile,
} from '../../src/features/file-upload'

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
class MockDE extends Event {
  dataTransfer: unknown
  constructor(t: string, i?: { dataTransfer?: unknown }) {
    super(t, i)
    this.dataTransfer = i?.dataTransfer
  }
}

describe('M0.3 BUG-06 — resolvePromptInput matches every editable variant', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('matches contenteditable="true", "plaintext-only" and "" plus textarea', () => {
    document.body.innerHTML = `
      <textarea id="ta"></textarea>
      <div id="ce-true" contenteditable="true"></div>
      <div id="ce-plain" contenteditable="plaintext-only"></div>
      <div id="ce-empty" contenteditable=""></div>
    `
    for (const id of ['ta', 'ce-true', 'ce-plain', 'ce-empty']) {
      const el = document.getElementById(id)
      expect(resolvePromptInput(el)).toBe(el)
    }
  })
})

describe('M0.3 BUG-05 — the paste pipeline targets the composer and never lies', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
    ;(globalThis as Record<string, unknown>).DragEvent = MockDE
  })

  it('prefers the file input inside the composer over a page-wide Lens input', () => {
    document.body.innerHTML = `
      <input type="file" id="lens-input" />
      <form id="composer">
        <textarea id="prompt"></textarea>
        <input type="file" id="form-input" />
      </form>
    `
    const prompt = document.getElementById('prompt') as HTMLElement
    const ok = uploadAsTextFile('body', prompt, () => {})
    expect(ok).toBe(true)
    const formInput = document.getElementById('form-input') as HTMLInputElement
    const lensInput = document.getElementById('lens-input') as HTMLInputElement
    expect(formInput.files?.length).toBe(1)
    expect((formInput.files?.[0] as File | undefined)?.name.startsWith('prompt-')).toBe(true)
    expect(lensInput.files?.length ?? 0).toBe(0)
  })

  it('merges with attachments already present instead of replacing them', () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const existing = new File(['old'], 'existing.txt', { type: 'text/plain' })
    const dt = new MockDT()
    dt.items.add(existing)
    const formInput = document.getElementById('form-input') as HTMLInputElement
    formInput.files = dt.files as unknown as FileList

    const prompt = document.getElementById('prompt') as HTMLElement
    expect(uploadAsTextFile('new body', prompt, () => {})).toBe(true)
    const names = Array.from(formInput.files ?? []).map((f) => f.name)
    expect(names).toContain('existing.txt')
    expect(names.length).toBe(2)
  })

  it('returns false when nothing accepted the file (no input, drop not handled)', () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLElement
    const toasts: Array<{ msg: string; kind?: string }> = []
    expect(uploadAsTextFile('body', prompt, (m, o) => toasts.push({ msg: m, kind: o?.kind }))).toBe(
      false
    )
  })

  it('reports success for the drag fallback only when the drop is accepted', () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLElement

    // Nothing listens for the drop → not attached.
    expect(uploadAsTextFile('body', prompt, () => {})).toBe(false)

    // A listener that accepts the drop → attached.
    prompt.addEventListener('drop', (e) => e.preventDefault())
    expect(uploadAsTextFile('body', prompt, () => {})).toBe(true)
  })

  it('gives same-second pastes distinct file names', () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLElement
    expect(uploadAsTextFile('one', prompt, () => {})).toBe(true)
    expect(uploadAsTextFile('two', prompt, () => {})).toBe(true)
    const formInput = document.getElementById('form-input') as HTMLInputElement
    const names = Array.from(formInput.files ?? []).map((f) => f.name)
    expect(new Set(names).size).toBe(2)
  })

  it('interceptLargePaste attaches only on success — the paste text is never lost', () => {
    document.body.innerHTML = `
      <input type="file" id="lens-input" disabled />
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLElement
    // 9000 chars > MAX_SAFE_LENGTH (8000): intercepted, attached, paste prevented by the caller.
    expect(interceptLargePaste(prompt, 'x'.repeat(9000), () => {})).toBe('attached')

    // Same paste but the composer input refuses (disabled) and nothing
    // handles the drop → kept as text, no data loss.
    const formInput = document.getElementById('form-input') as HTMLInputElement
    formInput.disabled = true
    expect(interceptLargePaste(prompt, 'y'.repeat(9000), () => {})).toBe('kept')
  })
})
