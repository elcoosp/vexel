/**
 * M39 (milestones/M39.md) — paste pipeline v2: never lose a paste.
 *
 * M39.md scope lines pinned here (quoted verbatim):
 *   "Composer and its upload input resolved through the adapter; verify the
 *    input belongs to the composer form."
 *   "Merge with existing `files` via `DataTransfer` to preserve attachments."
 *   "Attachment verification: observe an attachment chip/count change within
 *    1.5 s; otherwise restore the pasted text at the caret and notify."
 *   "Fallback chain: file input → synthetic drop → chunked text insert (with
 *    warning) → copy to clipboard and notify."
 *   "Unique naming with content hash short id."
 *   "Use `isContentEditable` and shadow-aware `composedPath()` targeting."
 *
 * M39.md acceptance criteria pinned here (quoted verbatim):
 *   - "No test scenario loses user text."
 *   - "Existing attachments survive a large paste."
 *   - "Wrong-input (Lens) targeting impossible."
 *
 * The M0.3 BUG-05/06 regression classes stay covered (composer-scoped
 * targeting, merge-not-replace, distinct names, verified drop, editable
 * variants) — the pipeline contract around them is the v2 one.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { AI_MODE_ANCHORS as A } from '../../src/adapters/google-ai-mode/selectors.ts'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  interceptLargePaste,
  resolvePasteTarget,
  resolvePromptInput,
  uploadAsTextFile,
  type PastePipelinePorts,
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

function setFiles(input: HTMLInputElement, files: File[]): void {
  const dt = new MockDT()
  for (const f of files) dt.items.add(f)
  input.files = dt.files as unknown as FileList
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

describe('M39 — composer targeting through the adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
    ;(globalThis as Record<string, unknown>).DragEvent = MockDE
  })

  it('uses the composer-form input the adapter plate anchors — never the Lens input', async () => {
    document.body.innerHTML = `
      <form id="lens-form"><input type="file" id="lens-input" /></form>
      <form id="composer-form">
        <div id="plate"><textarea id="prompt"></textarea></div>
        <input type="file" id="form-input" />
      </form>
    `
    const adapter = {
      composer: () => ({
        value: document.getElementById('plate'),
        confidence: 'primary',
        via: 'test',
      }),
    } as unknown as SiteAdapter
    const prompt = document.getElementById('prompt') as HTMLElement
    const ok = await uploadAsTextFile('body', prompt, () => {}, undefined, { adapter })
    expect(ok).toBe(true)
    const formInput = document.getElementById('form-input') as HTMLInputElement
    const lensInput = document.getElementById('lens-input') as HTMLInputElement
    expect(formInput.files?.length).toBe(1)
    expect(lensInput.files?.length ?? 0).toBe(0)
  })

  it('shadow-aware composedPath targeting resolves the editable inside a shadow root', () => {
    document.body.innerHTML = `<div id="host"></div>`
    const host = document.getElementById('host') as HTMLElement
    const shadow = host.attachShadow({ mode: 'open' })
    const inner = document.createElement('textarea')
    shadow.append(inner)
    const ev = new Event('paste', { bubbles: true, composed: true })
    Object.defineProperty(ev, 'target', { value: inner })
    expect(resolvePasteTarget(ev)).toBe(inner)
  })
})

describe('M39 — the fallback chain never loses user text', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
    ;(globalThis as Record<string, unknown>).DragEvent = MockDE
  })

  it('hash-named attachment: composer input verified, merge preserves existing files', async () => {
    document.body.innerHTML = `
      <input type="file" id="lens-input" />
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const existing = new File(['old'], 'existing.txt', { type: 'text/plain' })
    setFiles(document.getElementById('form-input') as HTMLInputElement, [existing])
    const prompt = document.getElementById('prompt') as HTMLElement
    const ok = await uploadAsTextFile('new body', prompt, () => {})
    expect(ok).toBe(true)
    const formInput = document.getElementById('form-input') as HTMLInputElement
    const lensInput = document.getElementById('lens-input') as HTMLInputElement
    const names = Array.from(formInput.files ?? []).map((f) => f.name)
    expect(names).toContain('existing.txt')
    expect(names.length).toBe(2)
    expect(names.find((n) => n !== 'existing.txt')).toMatch(/^paste-[0-9a-f]{8}\.txt$/)
    expect(lensInput.files?.length ?? 0).toBe(0)
  })

  it('disabled composer input → verified synthetic drop still attaches', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" disabled /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLElement
    prompt.addEventListener('drop', (e) => e.preventDefault())
    const ok = await uploadAsTextFile('body', prompt, () => {})
    expect(ok).toBe(true)
  })

  it('nothing accepts → chunked insert restores the text at the composer (warning notify)', async () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    const toasts: Array<{ kind?: string; title: string }> = []
    const result = await interceptLargePaste(prompt, 'pasted body', (input) => {
      toasts.push({ kind: input.kind, title: input.title })
    })
    expect(result).toBe('restored')
    expect(prompt.value).toBe('pasted body')
    expect(toasts.some((t) => t.kind === 'warning')).toBe(true)
  })

  it('drop accepted without chip evidence inside the window → insert restores the text', async () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    prompt.addEventListener('drop', (e) => e.preventDefault())
    const ports: PastePipelinePorts = { verifyWindowMs: 30 }
    const result = await interceptLargePaste(prompt, 'the pasted text', () => {}, ports)
    expect(result).toBe('restored')
    expect(prompt.value).toBe('the pasted text')
  })

  it('a chip appearing within the window verifies the drop → no restore', async () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    prompt.addEventListener('drop', (e) => e.preventDefault())
    window.setTimeout(() => {
      const holder = document.createElement('div')
      holder.setAttribute('data-sn-container', '')
      const chip = document.createElement('div')
      chip.setAttribute('role', 'listitem')
      chip.textContent = 'pasted.txt'
      holder.append(chip)
      document.body.append(holder)
    }, 5)
    const ports: PastePipelinePorts = { verifyWindowMs: 400 }
    const result = await interceptLargePaste(prompt, 'kept in the chip', () => {}, ports)
    expect(result).toBe('attached')
    expect(prompt.value).toBe('')
    expect(document.querySelectorAll(A.attachmentsList).length).toBe(1)
  })

  it('insert impossible → clipboard last resort carries the full text', async () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    let clip: string | null = null
    const ports: PastePipelinePorts = {
      verifyWindowMs: 10,
      insertAtCaret: () => false,
      writeClipboard: async (text) => {
        clip = text
        return true
      },
    }
    const result = await interceptLargePaste(prompt, 'clipboard body', () => {}, ports)
    expect(result).toBe('restored')
    expect(clip).toBe('clipboard body')
  })

  it('interceptLargePaste with an accepting input attaches and never inserts', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    const result = await interceptLargePaste(prompt, 'x'.repeat(9000), () => {})
    expect(result).toBe('attached')
    expect(prompt.value).toBe('')
  })
})
