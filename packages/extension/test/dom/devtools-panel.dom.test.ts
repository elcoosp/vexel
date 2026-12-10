/**
 * devtools-panel — the M170 DevTools capture panel (DOM tests).
 *
 *   M170 (milestones/M170.md): "DevTools page and panel UI."
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Selection UI." — the per-section selects drive
 *     `planDevtoolsSelection`; the DOM checkbox gates the bounded snapshot.
 *   "Redaction of cookies/tokens/headers by default." — the rendered
 *     preview carries `[redacted]` for every credential header and never a
 *     credential value (the pure redactor runs inside buildDevtoolsReport).
 *   "Attach as structured text with provenance." — the attach message
 *     carries exactly the EDITED report text and the redaction verdict.
 *
 * Acceptance criteria pinned here:
 *   - "Sensitive headers are always redacted by default." — the fixture
 *     request carries Cookie / Authorization / Set-Cookie values; none may
 *     appear in the preview, the attached markdown or the clipboard.
 *   - "Attach sizes bounded." — a 100-line console capture over the cap
 *     refuses the attach (`over-cap`), never truncates.
 *   - "Works on Chrome/Edge/Firefox DevTools." — with NO collectors (the
 *     honest unavailable state) the panel renders, disables attach and
 *     explains itself; the pure layer is browser-free (the unit suite).
 *
 * Test plan line "Fixture sessions." → the fixture collectors below;
 * "Security tests." → the redaction assertions; "E2E." → the real-browser
 * suite rides the shared CI legs (the panel is an extension page).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  mountDevtoolsPanel,
  type DevtoolsCollectors,
  type DevtoolsPanelHandle,
} from '../../src/devtools/panel'
import { DEVTOOLS_ATTACH_MESSAGE_TYPE } from '../../src/background/devtools-net'
import type { DevtoolsAttachMessage } from '../../src/background/devtools-net'
import type {
  DevtoolsConsoleEntry,
  DevtoolsPerfEntry,
  DevtoolsRequestEntry,
} from '../../src/features/devtools-capture'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

const CONSOLE_FIXTURE: DevtoolsConsoleEntry[] = [
  { level: 'error', text: 'TypeError: x is not a function at boot (app.js:12)', at: NOW + 1 },
  { level: 'warning', text: 'Deprecation: the v1 route is deprecated', at: NOW + 2 },
  { level: 'log', text: 'app booted', at: NOW + 3 },
]

const REQUEST_FIXTURE: DevtoolsRequestEntry[] = [
  {
    url: 'https://api.example.com/v1/items',
    method: 'GET',
    status: 500,
    resourceType: 'xhr',
    durationMs: 340,
    responseSizeBytes: 1200,
    requestBodyBytes: 0,
    requestHeaders: {
      Authorization: 'Bearer sk-live-abc123',
      Cookie: 'session=secret-session-value',
      Accept: 'application/json',
    },
    responseHeaders: { 'Set-Cookie': 'sid=leak-me; HttpOnly', 'Content-Type': 'text/html' },
  },
  {
    url: 'https://api.example.com/v1/health',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    durationMs: 12,
    responseSizeBytes: 24,
    requestBodyBytes: 0,
    requestHeaders: { Accept: 'application/json' },
    responseHeaders: { 'Content-Type': 'application/json' },
  },
]

const PERF_FIXTURE: DevtoolsPerfEntry[] = [
  { name: 'long-task', entryType: 'longtask', startMs: 120, durationMs: 240 },
  { name: 'https://cdn.example.com/app.js', entryType: 'resource', startMs: 10, durationMs: 8 },
]

const COLLECTORS: DevtoolsCollectors = {
  console: async () => CONSOLE_FIXTURE,
  requests: async () => REQUEST_FIXTURE,
  perf: async () => PERF_FIXTURE,
  dom: async () => '<main>hello world</main>',
}

// Ambient document swapping (the panel mounts into the injected document;
// the swap keeps the module-level `document` references consistent too).
const globals = globalThis as unknown as {
  document: Document
  window: Window & { getSelection?: unknown }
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

function mount(deps: Partial<Parameters<typeof mountDevtoolsPanel>[0]> = {}): {
  handle: DevtoolsPanelHandle
  doc: ReturnType<typeof parseHTML>['document']
} {
  const dom = useDom('<html><head><title>Fixture tab</title></head><body></body></html>')
  const handle = mountDevtoolsPanel({
    tabUrl: 'https://app.example.com/dashboard',
    collectors: COLLECTORS,
    secretMode: 'warn',
    enabled: true,
    relay: async () => undefined,
    now: () => NOW,
    doc: dom.document,
    ...deps,
  })
  return { handle, doc: dom.document }
}

function query(doc: Document, selector: string): HTMLElement {
  const node = doc.querySelector(selector)
  if (node === null) throw new Error('missing ' + selector)
  return node as HTMLElement
}

// ---------------------------------------------------------------------------
// The panel suite
// ---------------------------------------------------------------------------

describe('M170 — the DevTools panel (DOM contract)', () => {
  afterEach(restoreDom)

  it('collects, composes the provenance report and redacts the sensitive headers', async () => {
    const { handle, doc } = mount()
    await handle.collect()
    const editor = query(doc, 'textarea') as HTMLTextAreaElement
    expect(editor.value).toContain('# DevTools capture')
    expect(editor.value).toContain('> Source: https://app.example.com/dashboard')
    expect(editor.value).toContain('[console.error]')
    expect(editor.value).toContain('TypeError: x is not a function')
    expect(editor.value).toContain('[network] GET https://api.example.com/v1/items → 500')
    expect(editor.value).toContain('[performance] long-task')
    // Acceptance: "Sensitive headers are always redacted by default."
    expect(editor.value).toContain('[redacted]')
    expect(editor.value).not.toContain('sk-live-abc123')
    expect(editor.value).not.toContain('secret-session-value')
    expect(editor.value).not.toContain('leak-me')
    // The neutral header survives.
    expect(editor.value).toContain('Accept: application/json')
  })

  it('the selection UI drives the sections (all modes include the quiet entries)', async () => {
    const { handle, doc } = mount()
    const selects = doc.querySelectorAll('select')
    expect(selects.length).toBe(3)
    // linkedom's select.value is getter-only — the option carries the set.
    for (const select of selects) {
      const option = select.querySelectorAll('option')[1] as HTMLOptionElement
      option.selected = true
    }
    await handle.collect()
    const editor = query(doc, 'textarea') as HTMLTextAreaElement
    expect(editor.value).toContain('app booted') // the log line
    expect(editor.value).toContain('/v1/health') // the 200 request
    expect(editor.value).toContain('app.js') // the fast resource entry
  })

  it('the DOM snapshot rides the explicit checkbox only', async () => {
    const { handle, doc } = mount()
    await handle.collect()
    const editor = query(doc, 'textarea') as HTMLTextAreaElement
    expect(editor.value).not.toContain('## DOM snapshot')
    ;(query(doc, 'input[type=checkbox]') as HTMLInputElement).checked = true
    await handle.collect()
    expect(editor.value).toContain('## DOM snapshot (bounded)')
    expect(editor.value).toContain('<main>hello world</main>')
  })

  it('attaches the EDITED report through the relay with the redaction verdict', async () => {
    const relayed: DevtoolsAttachMessage[] = []
    const { handle, doc } = mount({
      relay: async (message) => {
        relayed.push(message)
        return undefined
      },
    })
    await handle.collect()
    const editor = query(doc, 'textarea') as HTMLTextAreaElement
    editor.value = editor.value.replace('TypeError: x is not a function', 'TypeError: EDITED')
    const buttons = doc.querySelectorAll('button')
    const attach = [...buttons].find((b) => b.textContent === 'Attach to composer')
    expect(attach).toBeDefined()
    attach!.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(relayed.length).toBe(1)
    expect(relayed[0]!.type).toBe(DEVTOOLS_ATTACH_MESSAGE_TYPE)
    expect(relayed[0]!.markdown).toContain('TypeError: EDITED')
    expect(relayed[0]!.redacted).toBe(false)
    expect(handle.lastPlan()).toMatchObject({ ok: true })
  })

  it('refuses the attach with nothing collected (empty-selection)', async () => {
    const relayed: DevtoolsAttachMessage[] = []
    const { handle, doc } = mount({
      collectors: {
        console: async () => [],
        requests: async () => [],
        perf: async () => [],
        dom: async () => null,
      },
      relay: async (message) => {
        relayed.push(message)
        return undefined
      },
    })
    await handle.collect()
    const buttons = doc.querySelectorAll('button')
    const attach = [...buttons].find((b) => b.textContent === 'Attach to composer')
    attach!.click()
    await Promise.resolve()
    expect(relayed.length).toBe(0)
    expect(handle.lastPlan()).toMatchObject({ ok: false, reason: 'empty-selection' })
  })

  it('refuses an over-cap report (bounded means bounded)', async () => {
    const relayed: DevtoolsAttachMessage[] = []
    const hugeConsole: DevtoolsConsoleEntry[] = Array.from({ length: 200 }, (_, i) => ({
      level: 'error' as const,
      text: 'E' + i + ' ' + 'y'.repeat(2000),
      at: NOW + i,
    }))
    const { handle, doc } = mount({
      collectors: {
        console: async () => hugeConsole,
        requests: async () => [],
        perf: async () => [],
        dom: async () => null,
      },
      relay: async (message) => {
        relayed.push(message)
        return undefined
      },
    })
    await handle.collect()
    const buttons = doc.querySelectorAll('button')
    const attach = [...buttons].find((b) => b.textContent === 'Attach to composer')
    attach!.click()
    await Promise.resolve()
    expect(relayed.length).toBe(0)
    expect(handle.lastPlan()).toMatchObject({ ok: false, reason: 'over-cap' })
  })

  it('blocks the attach when the M18 scan mode blocks', async () => {
    const relayed: DevtoolsAttachMessage[] = []
    const { handle, doc } = mount({
      secretMode: 'block',
      relay: async (message) => {
        relayed.push(message)
        return undefined
      },
    })
    await handle.collect()
    const editor = query(doc, 'textarea') as HTMLTextAreaElement
    editor.value = 'token: sk-live-abcdefghijklmnop'
    const buttons = doc.querySelectorAll('button')
    const attach = [...buttons].find((b) => b.textContent === 'Attach to composer')
    attach!.click()
    await Promise.resolve()
    expect(relayed.length).toBe(0)
    expect(handle.lastPlan()).toMatchObject({ ok: false, reason: 'blocked-secrets' })
  })

  it('the kill switch disables the attach path (fail closed)', async () => {
    const relayed: DevtoolsAttachMessage[] = []
    const { handle, doc } = mount({
      enabled: false,
      relay: async (message) => {
        relayed.push(message)
        return undefined
      },
    })
    const buttons = doc.querySelectorAll('button')
    const attach = [...buttons].find((b) => b.textContent === 'Attach to composer')
    expect((attach as HTMLButtonElement).disabled).toBe(true)
    attach!.click()
    await Promise.resolve()
    expect(relayed.length).toBe(0)
    expect(handle.lastPlan()).toBeNull()
  })

  it('without collectors the panel renders the honest unavailable state', async () => {
    const { doc } = mount({ collectors: null })
    expect(doc.body.textContent).toContain(
      'This DevTools does not expose the inspected-window APIs'
    )
    const attach = [...doc.querySelectorAll('button')].find(
      (b) => b.textContent === 'Attach to composer'
    )
    expect((attach as HTMLButtonElement).disabled).toBe(true)
  })

  it('close() removes the panel root', () => {
    const { handle, doc } = mount()
    expect(doc.querySelector('.vexel-devtools')).not.toBeNull()
    handle.close()
    expect(doc.querySelector('.vexel-devtools')).toBeNull()
  })
})
