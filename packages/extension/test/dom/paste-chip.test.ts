/**
 * M40 (milestones/M40.md) — the smart-paste preview chip and the undo flow.
 *
 * M40.md scope lines pinned here (quoted verbatim):
 *   "Preview chip with first lines, size, tokens, rename and remove."
 *   "Run secret scan and show findings before commit when mode requires."
 *   "Large-binary and image paste routed to M48."
 *
 * M40.md acceptance criteria pinned here (quoted verbatim):
 *   - "Undo restores exact original text."  ← the first test; THE M40
 *     acceptance gate on the executor (the corpus accuracy gate lives in
 *     test/unit/paste-detect.test.ts).
 *   - "Secret findings shown before attach." ← the warn-mode chip test.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { FeatureContext } from '../../src/features/host'
import { initPasteInterception, interceptLargePaste } from '../../src/features/file-upload'

/** The last mounted paste chip (host element carries data-vexel-ui). */
function findChip(): HTMLElement | null {
  return document.querySelector('vexel-paste-chip')
}

function chipButton(shadow: ShadowRoot, action: string): HTMLButtonElement {
  const btn = shadow.querySelector<HTMLButtonElement>(`button[data-act="${action}"]`)
  if (!btn) throw new Error(`chip is missing the ${action} action`)
  return btn
}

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

beforeEach(() => {
  document.body.innerHTML = ''
  ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  ;(globalThis as Record<string, unknown>).DragEvent = class MockDE extends Event {
    dataTransfer: unknown
    constructor(t: string, i?: { dataTransfer?: unknown }) {
      super(t, i)
      this.dataTransfer = i?.dataTransfer
    }
  }
})

describe('M40 — "Undo restores exact original text"', () => {
  it('undo removes the attached file and inserts the paste back byte-for-byte', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    const original = 'def walk(root):\n    for name in os.listdir(root):\n        yield name\n'
    const verdict = await interceptLargePaste(prompt, original, () => {})
    expect(verdict).toBe('attached')
    const input = document.getElementById('form-input') as HTMLInputElement
    expect(input.files?.length).toBe(1)

    const host = findChip()
    expect(host, 'the preview chip mounts on attach').not.toBeNull()
    const shadow = (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
    chipButton(shadow, 'undo').click()

    // THE acceptance criterion — exact original text, byte for byte.
    expect(prompt.value).toBe(original)
    expect(input.files?.length ?? 0).toBe(0)
    expect(findChip()).toBeNull()
  })

  it('undo works on the drop route too (text restored even when removal is host-side)', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" disabled /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    prompt.addEventListener('drop', (e) => e.preventDefault())
    window.setTimeout(() => {
      const holder = document.createElement('div')
      holder.setAttribute('data-sn-container', '')
      const chip = document.createElement('div')
      chip.setAttribute('role', 'listitem')
      chip.textContent = 'dropped.txt'
      holder.append(chip)
      document.body.append(holder)
    }, 5)
    const original = 'drop-route body that must survive undo'
    const verdict = await interceptLargePaste(prompt, original, () => {}, { verifyWindowMs: 400 })
    expect(verdict).toBe('attached')
    const shadow = (findChip() as unknown as { shadowRoot: ShadowRoot }).shadowRoot
    chipButton(shadow, 'undo').click()
    expect(prompt.value).toBe(original)
  })
})

describe('M40 — "Preview chip with first lines, size, tokens, rename and remove"', () => {
  it('renders the kind badge, name, first-line preview and meta', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    await interceptLargePaste(prompt, '```python\nprint(1)\n```', () => {})
    const shadow = (findChip() as unknown as { shadowRoot: ShadowRoot }).shadowRoot
    const name = shadow.querySelector('.name')
    expect(name?.textContent).toMatch(/^paste-code-python-[0-9a-f]{8}\.py$/)
    const badge = shadow.querySelector('.badge')?.textContent ?? ''
    expect(badge).toContain('code')
    const preview = shadow.querySelector('.preview')?.textContent ?? ''
    expect(preview).toContain('print(1)')
    const meta = shadow.querySelector('.meta')?.textContent ?? ''
    expect(meta).toContain('tokens')
  })

  it('rename renames the attached file in place (same content)', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    await interceptLargePaste(prompt, 'rename me body', () => {})
    const input = document.getElementById('form-input') as HTMLInputElement
    const shadow = (findChip() as unknown as { shadowRoot: ShadowRoot }).shadowRoot
    chipButton(shadow, 'rename').click()
    const field = shadow.querySelector<HTMLInputElement>('input.name-input')
    expect(field, 'rename swaps the label for an inline input').not.toBeNull()
    field!.value = 'walk.py'
    field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    const file = input.files?.[0]
    expect(file?.name).toBe('walk.py')
    expect(await file?.text()).toBe('rename me body')
    const name = shadow.querySelector('.name')
    expect(name?.textContent).toBe('walk.py')
  })

  it('remove detaches the file without touching the composer', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    await interceptLargePaste(prompt, 'removable body', () => {})
    const input = document.getElementById('form-input') as HTMLInputElement
    const shadow = (findChip() as unknown as { shadowRoot: ShadowRoot }).shadowRoot
    chipButton(shadow, 'remove').click()
    expect(input.files?.length ?? 0).toBe(0)
    expect(prompt.value).toBe('')
    expect(findChip()).toBeNull()
  })
})

describe('M40 — "Secret findings shown before attach"', () => {
  it('the chip surfaces the scan findings in warn mode', async () => {
    document.body.innerHTML = `
      <form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>
    `
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    const secretBody =
      'connect with aws_access_key_id = AKIAIOSFODNN7EXAMPLE and the rest of the config block'
    const verdict = await interceptLargePaste(prompt, secretBody, () => {})
    expect(verdict).toBe('attached')
    const shadow = (findChip() as unknown as { shadowRoot: ShadowRoot }).shadowRoot
    const findings = shadow.querySelector('.findings')
    expect(findings, 'warn-mode findings render on the chip').not.toBeNull()
    expect((findings?.textContent ?? '').length).toBeGreaterThan(0)
  })
})

describe('M40 — "Large-binary and image paste routed to M48"', () => {
  it('a paste carrying files is not intercepted — the host handles it (M48 seam)', () => {
    document.body.innerHTML = `<textarea id="prompt"></textarea>`
    const prompt = document.getElementById('prompt') as HTMLTextAreaElement
    const toasts: string[] = []
    const ctx = {
      ui: { notify: (input: { title: string }) => toasts.push(input.title) },
      adapter: undefined,
    } as unknown as FeatureContext
    const dispose = initPasteInterception(ctx)

    const big = 'x'.repeat(9000)
    const files = [new File(['img'], 'shot.png', { type: 'image/png' })]
    const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent & {
      clipboardData?: { getData: (t: string) => string; files: File[] }
    }
    Object.defineProperty(ev, 'clipboardData', {
      value: { getData: () => big, files },
    })
    prompt.dispatchEvent(ev)
    dispose()

    expect(prompt.value).toBe('')
    expect(ev.defaultPrevented).toBe(false)
    expect(toasts.length).toBe(0)
  })
})
