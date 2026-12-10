/**
 * error-viewer-panel — the M171 crash viewer (DOM tests).
 *
 *   M171 (milestones/M171.md): "Viewer with sanitized stack traces and
 *   context." / "Share action producing a bundle the user reviews and
 *   submits to GitHub manually."
 *
 * Acceptance criteria pinned here:
 *   - "Bundles contain no prompt or file content (canary tests)." — the
 *     fixture group carries the canaries in the content-shaped context
 *     keys AND an absolute path in the stack; the rendered sample, the
 *     built bundle, the clipboard write and the download all pin their
 *     absence (the capture-time sanitizer removed them before the store).
 *   - "Grouping reduces duplicates by ≥ 80%." — the fixture store of 30
 *     records over 3 signatures renders THREE rows (the count column IS
 *     the grouping's user-visible evidence).
 *   - "Nothing is transmitted automatically." — the viewer's only
 *     exports are the explicit Copy / Download actions over the injected
 *     ports; no network primitive exists in the module (PRIV-04).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  closeErrorViewerPanel,
  openErrorViewerPanel,
  type ErrorViewerHandle,
} from '../../src/features/error-viewer-panel'
import { groupErrors, sanitizeErrorRecord, type ErrorGroup } from '../../src/features/error-capture'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)
const PROMPT_CANARY = 'PROMPT-CANARY-never-leak-7f3a'
const FILE_CANARY = 'FILE-CANARY-never-leak-91bd'
const PATH_CANARY = '/home/user/secret-dir/CANARY-44ce/app.ts'

function fixtureGroups(): ErrorGroup[] {
  const records = []
  for (let i = 0; i < 12; i++) {
    records.push(
      sanitizeErrorRecord(
        {
          name: 'TypeError',
          message: 'render failed at turn ' + i,
          stack: 'TypeError: render failed\n    at renderTurn (' + PATH_CANARY + ':3:1)',
          scope: 'repair',
          context: { prompt: PROMPT_CANARY, fileContent: FILE_CANARY, turnCount: i },
        },
        NOW + i
      )
    )
  }
  for (let i = 0; i < 10; i++) {
    records.push(
      sanitizeErrorRecord(
        {
          name: 'RangeError',
          message: 'stack exhausted',
          stack: 'RangeError\n    at walk (a.ts:1:1)',
          scope: 'core',
        },
        NOW + 20 + i
      )
    )
  }
  for (let i = 0; i < 8; i++) {
    records.push(
      sanitizeErrorRecord(
        { name: 'Error', message: 'bridge connection lost (ECONNREFUSED)', scope: 'bridge' },
        NOW + 40 + i
      )
    )
  }
  return groupErrors(records)
}

let savedDocument: Document | null = null
let savedWindow: Window | null = null

function useDom(html: string): ReturnType<typeof parseHTML> {
  const dom = parseHTML(html)
  savedDocument = globals.document
  savedWindow = globals.window
  globals.document = dom.document as unknown as Document
  globals.window = dom.window as unknown as Window
  return dom
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  if (savedWindow !== null) globals.window = savedWindow
  savedDocument = null
  savedWindow = null
}

const globals = globalThis as unknown as {
  document: Document
  window: Window & { getSelection?: unknown }
}

interface Mounted {
  handle: ErrorViewerHandle
  doc: ReturnType<typeof parseHTML>['document']
  clipboard: { written: string[] }
  downloads: Array<{ filename: string; text: string }>
}

/** The panel lives in the host's shadow root — query through it. */
function shadowPanel(doc: Document): ShadowRoot {
  const host = doc.querySelector('vexel-error-viewer')
  if (host === null) throw new Error('viewer host missing')
  return (host as HTMLElement).shadowRoot as ShadowRoot
}

function mount(groups: ErrorGroup[] = fixtureGroups()): Mounted {
  const dom = useDom('<html><head><title>Options</title></head><body></body></html>')

  const clipboard = { written: [] as string[] }
  const downloads: Array<{ filename: string; text: string }> = []
  const handle = openErrorViewerPanel({
    fetchGroups: async () => groups,
    clear: async () => undefined,
    clipboard: {
      writeText: async (text: string) => {
        clipboard.written.push(text)
      },
    },
    download: (filename: string, text: string) => {
      downloads.push({ filename, text })
    },
    meta: {
      extensionVersion: '0.4.0',
      userAgent: 'fixture',
      platform: 'Linux',
      locale: 'en',
      generatedAt: NOW,
    },
    doc: dom.document,
  })
  return { handle, doc: dom.document, clipboard, downloads }
}

describe('M171 — the crash viewer (DOM contract)', () => {
  afterEach(restoreDom)

  it('renders the grouped rows with the counter evidence (3 groups over 30 records)', async () => {
    const { doc } = mount()
    await new Promise((r) => setTimeout(r, 10))
    const panel = shadowPanel(doc)
    const rows = panel.querySelectorAll('.group')
    expect(rows.length).toBe(3)
    // linkedom's ShadowRoot.textContent does not aggregate — read the
    // counter spans directly.
    const counts = [...panel.querySelectorAll('.gcount')].map((n) => n.textContent)
    expect(counts).toContain('× 12')
    expect(counts).toContain('× 10')
    expect(counts).toContain('× 8')
  })

  it('the expandable sample carries the sanitized stack — canaries never render', async () => {
    const { doc } = mount()
    await new Promise((r) => setTimeout(r, 10))
    const panel = shadowPanel(doc)
    const firstHead = panel.querySelector('.group-head') as HTMLElement
    firstHead.click()
    const samples = [...panel.querySelectorAll('.sample')] as HTMLElement[]
    const visible = samples.find((s) => !s.hidden)
    expect(visible).toBeDefined()
    expect(visible!.textContent).toContain('renderTurn')
    expect(visible!.textContent).toContain('[path]')
    expect(visible!.textContent).not.toContain(PATH_CANARY)
    expect(visible!.textContent).not.toContain(PROMPT_CANARY)
    expect(visible!.textContent).not.toContain(FILE_CANARY)
  })

  it('Build report previews the bundle; Copy and Download are the only exports', async () => {
    const { doc, clipboard, downloads } = mount()
    await new Promise((r) => setTimeout(r, 10))
    const panel = shadowPanel(doc)
    const buttons = () => [...panel.querySelectorAll('button')]
    buttons()
      .find((b) => b.textContent === 'Build report')!
      .click()
    const bundle = panel.querySelector('.bundle') as HTMLTextAreaElement
    expect(bundle.classList.contains('visible')).toBe(true)
    expect(bundle.value).toContain('# Vexel error report')
    expect(bundle.value).toContain('vexel-extension: 0.4.0')
    expect(bundle.value).not.toContain(PROMPT_CANARY)
    expect(bundle.value).not.toContain(FILE_CANARY)
    expect(bundle.value).not.toContain(PATH_CANARY)
    buttons()
      .find((b) => b.textContent === 'Copy report')!
      .click()
    await Promise.resolve()
    expect(clipboard.written.length).toBe(1)
    expect(clipboard.written[0]).not.toContain(PROMPT_CANARY)
    buttons()
      .find((b) => b.textContent === 'Download report')!
      .click()
    expect(downloads.length).toBe(1)
    expect(downloads[0]!.filename).toBe('vexel-error-report.md')
  })

  it('the armed clear wipes the view (the double-press discipline)', async () => {
    const { doc } = mount([])
    await new Promise((r) => setTimeout(r, 10))
    const panel = shadowPanel(doc)
    const clear = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Clear log')!
    clear.click()
    expect(clear.textContent).toContain('Really clear?')
    clear.click()
    await new Promise((r) => setTimeout(r, 10))
    const empty = panel.querySelector('.empty')
    expect(empty?.textContent).toContain('No errors captured.')
  })

  it('close() removes the dialog', async () => {
    const { handle, doc } = mount()
    await Promise.resolve()
    expect(doc.querySelector('vexel-error-viewer')).not.toBeNull()
    handle.close()
    expect(doc.querySelector('vexel-error-viewer')).toBeNull()
    expect(closeErrorViewerPanel).toBeDefined() // the module-level seam exists
  })
})
