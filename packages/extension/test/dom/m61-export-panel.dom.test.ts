/**
 * M61 (milestones/M61.md) — the export panel on the linkedom fixture.
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Export dialog with turn selection, include/exclude code,
 *     attachments, citations."
 *   - "Secret scan pass and redaction option."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Exports contain 100% of selected turns." (the panel default exports
 *     every turn; unchecking a turn drops exactly that one)
 *   - the JSON format round-trips through the versioned schema (the M108
 *     re-import seam) straight out of the dialog.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseExportJson } from '@vexel/core'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'
import { openExportPanel } from '../../src/features/export-panel'

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))

let adapter: SiteAdapter | null = null
let downloads: Array<{ name: string; content: string }> = []
let toasts: string[] = []

function fixture(): void {
  document.body.innerHTML = `
    <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
      <div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>
      <div data-sn-container="1"><div role="listitem"><span>ci-failure.log</span></div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>Run the pack command.</p>
        <div data-hveid="c1"><pre><code class="language-ts">const pack = 1</code></pre></div>
      </div>
    </div>
    <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-1">
      <div jsname="eFVkfb"><div jsname="y5v2y">Second question</div></div>
      <div data-subtree="aimc" data-container-id="main-col"><p>Second answer.</p></div>
    </div>
  `
}

function dialogOf(host: Element | null): Element | null {
  return host?.shadowRoot?.querySelector('vx-dialog') ?? null
}

beforeEach(() => {
  fixture()
  downloads = []
  toasts = []
  Element.prototype.scrollIntoView = () => {}
  adapter = createGoogleAiModeAdapter({ doc: document })
  const origCreate = document.createElement.bind(document)
  document.createElement = ((tag: string) => {
    const el = origCreate(tag)
    if (tag === 'a') {
      el.click = () => {
        downloads.push({
          name: (el as HTMLAnchorElement).download,
          // linkedom Blob text is read back through the object URL hook below.
          content: downloads.at(-1)?.content ?? '',
        })
      }
    }
    return el
  }) as typeof document.createElement
  globalThis.URL.createObjectURL = ((blob: Blob) => {
    const text = `<blob:${downloads.length}>`
    void blob.text().then((content) => {
      if (downloads.length > 0) downloads[downloads.length - 1]!.content = content
    })
    return text
  }) as typeof URL.createObjectURL
  globalThis.URL.revokeObjectURL = () => {}
})

afterEach(() => {
  adapter?.dispose()
  adapter = null
  document.getElementById('vexel-export-host')?.remove()
  document.getElementById('vexel-toc-host')?.remove()
})

describe('M61 — the export panel (dialog over the core builders)', () => {
  it('renders the dialog with format, options and a checkbox row per turn', () => {
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')
    const dialog = dialogOf(host)
    expect(dialog?.getAttribute('label')?.length ?? 0).toBeGreaterThan(0)
    expect(dialog?.getAttribute('open')).not.toBeNull()
    const boxes = Array.from(
      host?.shadowRoot?.querySelectorAll<HTMLInputElement>('.turn-row input') ?? []
    )
    expect(boxes.length).toBe(2)
    expect(boxes.every((box) => box.checked)).toBe(true)
    const formats = Array.from(host?.shadowRoot?.querySelectorAll('vx-button.format') ?? [])
    expect(formats.length).toBe(3)
    expect(formats[0]?.getAttribute('aria-pressed')).toBe('true')
    dispose()
  })

  it('exports 100% of turns to markdown by default (prompt, code, attachment)', async () => {
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')!
    const exportBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button')).find(
      (b) => b.textContent === 'Export'
    )!
    exportBtn.click()
    await settle(50)
    expect(downloads.length).toBe(1)
    expect(downloads[0].name).toBe('vexel-thread-markdown.md')
    const md = downloads[0].content
    expect(md).toContain('## Turn 1')
    expect(md).toContain('## Turn 2')
    expect(md).toContain('How do I pack a repo?')
    expect(md).toContain('Second question')
    expect(md).toContain('> Attachments: `ci-failure.log`')
    expect(md).toContain('```ts')
    expect(md.startsWith('---\n')).toBe(true)
    expect(toasts.at(-1)).toContain('Exported 2 turns')
    dispose()
  })

  it('unchecking a turn drops exactly that turn (turn selection)', async () => {
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')!
    const boxes = Array.from(host.shadowRoot!.querySelectorAll<HTMLInputElement>('.turn-row input'))
    boxes[0]!.checked = false
    const exportBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button')).find(
      (b) => b.textContent === 'Export'
    )!
    exportBtn.click()
    await settle(50)
    const md = downloads[0].content
    expect(md).not.toContain('How do I pack a repo?')
    expect(md).toContain('Second question')
    dispose()
  })

  it('exporting JSON produces a document that round-trips the versioned schema', async () => {
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')!
    const jsonBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button.format'))[2]!
    jsonBtn.click()
    const exportBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button')).find(
      (b) => b.textContent === 'Export'
    )!
    exportBtn.click()
    await settle(50)
    expect(downloads[0].name).toBe('vexel-thread-json.json')
    const parsed = parseExportJson(downloads[0].content)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.doc.turns).toHaveLength(2)
      expect(parsed.doc.turns[0].prompt).toBe('How do I pack a repo?')
      expect(parsed.doc.turns[0].attachments).toEqual(['ci-failure.log'])
    }
    dispose()
  })

  it('include-code off drops code blocks but keeps prompts', async () => {
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')!
    const codeSwitch = host.shadowRoot!.querySelector('vx-switch') as HTMLElement & {
      checked: boolean
    }
    codeSwitch.checked = false
    const exportBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button')).find(
      (b) => b.textContent === 'Export'
    )!
    exportBtn.click()
    await settle(50)
    const md = downloads[0].content
    expect(md).not.toContain('```ts')
    expect(md).not.toContain('const pack = 1')
    expect(md).toContain('Run the pack command.')
    dispose()
  })

  it('shows the M18 scan note and reports redacted findings', async () => {
    // A secret-shaped token rides the answer; scanMode warn reports it.
    const pre = document.querySelector('#turn-0 pre code')!
    pre.textContent = 'const token = "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"'
    const dispose = openExportPanel({ adapter: adapter!, notify: (m) => toasts.push(m.title) })
    const host = document.getElementById('vexel-export-host')!
    expect(host.shadowRoot!.querySelector('.scan-note')?.textContent?.length ?? 0).toBeGreaterThan(
      0
    )
    const exportBtn = Array.from(host.shadowRoot!.querySelectorAll('vx-button')).find(
      (b) => b.textContent === 'Export'
    )!
    exportBtn.click()
    await settle(50)
    expect(downloads.length).toBe(1)
    expect(toasts.at(-1)).toContain('Export redacted')
    dispose()
  })
})
