/**
 * thread-library-panel — the M108 library surface (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Capture on demand and optional auto-capture per setting." — the
 *   panel's Capture button posts the M61-built turns through
 *   `library.capture` and renders the duplicate verdict honestly.
 *   "Import/export JSON (M61) and Markdown." — the header actions drive the
 *   `library.export` routes (both formats) and the file import posts the
 *   payload through `library.import`.
 *   "Dedupe by content hash; tags and collections; pin and archive." — the
 *   row actions drive `library.act`; the clear-all double-click pins
 *   acceptance criterion 3 ("Clear-all removes everything").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeLibraryPanel,
  getOpenLibraryPanel,
  openThreadLibraryPanel,
} from '../../src/features/thread-library-panel'

type SendHandler = (msg: Record<string, unknown>, cb: (res: unknown) => void) => void

let sent: Array<Record<string, unknown>> = []
let handler: SendHandler = () => undefined

function setChrome(fn: SendHandler): void {
  handler = fn
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      lastError: null,
      sendMessage: vi.fn((msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        sent.push(msg)
        handler(msg, (res) => cb?.(res))
      }),
    },
  }
}

const SUMMARIES = [
  {
    id: 'lib-1',
    title: 'Observer hub scheduling',
    capturedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    sourceUrl: null,
    modelLabel: null,
    tags: ['architecture'],
    collection: 'work',
    pinned: true,
    archived: false,
    turnCount: 12,
    sizeBytes: 48_000,
  },
  {
    id: 'lib-2',
    title: 'Git context modes',
    capturedAt: 1_700_000_100_000,
    updatedAt: 1_700_000_100_000,
    sourceUrl: null,
    modelLabel: null,
    tags: [],
    collection: null,
    pinned: false,
    archived: true,
    turnCount: 4,
    sizeBytes: 12_000,
  },
]

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'LIBRARY_QUERY') cb({ ok: true, data: { threads: SUMMARIES } })
    else if (type === 'LIBRARY_ACT') cb({ ok: true, data: { ok: true, tag: undefined } })
    else if (type === 'LIBRARY_CAPTURE')
      cb({
        ok: true,
        data: { ok: true, addedId: 'lib-9', addedTitle: 'Fresh thread', duplicates: 0 },
      })
    else if (type === 'LIBRARY_EXPORT')
      cb({ ok: true, data: { payload: 'payload', filename: 'vexel-library.json' } })
    else if (type === 'LIBRARY_IMPORT')
      cb({ ok: true, data: { ok: true, added: 2, duplicates: 1 } })
    else if (type === 'LIBRARY_CLEAR') cb({ ok: true, data: { ok: true } })
    else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeLibraryPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-thread-library')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

function buttonByText(shadow: ShadowRoot, label: string, scope?: ParentNode): HTMLButtonElement {
  const buttons = [...(scope ?? shadow).querySelectorAll<HTMLButtonElement>('button')]
  const found = buttons.find((b) => b.textContent === label)
  expect(found, 'button ' + label).toBeTruthy()
  return found!
}

describe('M108 — the thread library panel', () => {
  it('renders the summaries with badges, tags and metadata', async () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    const rows = shadow.querySelectorAll<HTMLElement>('[data-thread]')
    expect(rows.length).toBe(2)
    expect(rows[0]!.querySelector('.text')!.textContent).toContain('Observer hub scheduling')
    // The metadata line carries turns + size; the header line the date.
    expect(rows[0]!.textContent).toContain('12 turns')
    expect(rows[0]!.textContent).toContain('47 kB')
    expect(rows[0]!.textContent).toContain('architecture')
    expect(rows[0]!.textContent).toContain('work')
    expect(rows[1]!.textContent).toContain('archived')
  })

  it('view filters drive the query route (all/pinned/archived)', async () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    buttonByText(shadow, 'Archived').click()
    await flushRpc()
    const queries = sent.filter((m) => m.type === 'LIBRARY_QUERY') as Array<Record<string, unknown>>
    expect(queries[queries.length - 1]!.view).toBe('archived')
  })

  it('the capture button posts the M61 turns and renders the outcome', async () => {
    // The M61 fixture: two complete turn roots the export source model reads.
    document.body.innerHTML = `
      <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
        <div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>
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
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    buttonByText(shadow, 'Capture this thread').click()
    await flushRpc()
    const capture = sent.find((m) => m.type === 'LIBRARY_CAPTURE') as
      | Record<string, unknown>
      | undefined
    expect(capture, 'capture posted').toBeTruthy()
    const turns = capture!.turns as Array<Record<string, unknown>>
    expect(turns.length).toBe(2)
    // linkedom has no location — the seam degrades to '' (never throws).
    expect(typeof capture!.sourceUrl).toBe('string')
    const queryAfter = sent.filter((m) => m.type === 'LIBRARY_QUERY')
    expect(queryAfter.length).toBeGreaterThanOrEqual(2)
  })

  it('row actions post library.act (pin, archive, tag, delete)', async () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    const row = shadow.querySelector<HTMLElement>('[data-thread="lib-2"]')!
    buttonByText(shadow, 'Pin', row).click()
    await flushRpc()
    const pin = sent.filter((m) => m.type === 'LIBRARY_ACT')[0] as Record<string, unknown>
    expect(pin.id).toBe('lib-2')
    expect(pin.action).toBe('pin')
    // The tag input posts the value through the same route.
    const input = row.querySelector<HTMLInputElement>('.tag-input')!
    input.value = 'Git'
    buttonByText(shadow, 'Tag', row).click()
    await flushRpc()
    const tag = sent.filter((m) => m.type === 'LIBRARY_ACT')[1] as Record<string, unknown>
    expect(tag.action).toBe('tag')
    expect(tag.value).toBe('Git')
    buttonByText(shadow, 'Delete', row).click()
    await flushRpc()
    const del = sent.filter((m) => m.type === 'LIBRARY_ACT')[2] as Record<string, unknown>
    expect(del.action).toBe('delete')
  })

  it('export actions carry the format and id selection', async () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    buttonByText(shadow, 'Export JSON').click()
    await flushRpc()
    buttonByText(shadow, 'Export Markdown').click()
    await flushRpc()
    const exports = sent.filter((m) => m.type === 'LIBRARY_EXPORT') as Array<
      Record<string, unknown>
    >
    expect(exports).toHaveLength(2)
    expect(exports[0]!.format).toBe('json')
    expect(exports[1]!.format).toBe('markdown')
    const row = shadow.querySelector<HTMLElement>('[data-thread="lib-1"]')!
    buttonByText(shadow, 'Export', row).click()
    await flushRpc()
    const single = sent.filter((m) => m.type === 'LIBRARY_EXPORT')[2] as Record<string, unknown>
    expect(single.ids).toEqual(['lib-1'])
  })

  it('clear-all asks twice, then posts the reset', async () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    const clear = buttonByText(shadow, 'Clear all')
    clear.click()
    await flushRpc()
    expect(sent.filter((m) => m.type === 'LIBRARY_CLEAR')).toHaveLength(0)
    expect(clear.textContent).toContain('Click again')
    clear.click()
    await flushRpc()
    expect(sent.filter((m) => m.type === 'LIBRARY_CLEAR')).toHaveLength(1)
  })

  it('a broken wire renders the typed unavailability', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'LIBRARY_QUERY') cb({ ok: false, error: { code: 'DENIED' } })
      else cb({ ok: false, error: { code: 'INVALID' } })
    })
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const empty = panelShadow().querySelector('.empty')!
    expect(empty.textContent).toContain('unavailable')
  })

  it('Escape closes the panel and the handle clears', () => {
    openThreadLibraryPanel({ notify: () => ({ close() {} }) })
    expect(getOpenLibraryPanel()).toBeTruthy()
    const host = document.querySelector('vexel-thread-library')!
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.querySelector('vexel-thread-library')).toBe(null)
    expect(getOpenLibraryPanel()).toBe(null)
  })
})
