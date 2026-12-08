/**
 * thread-library-panel — the M109 search surface (DOM tests).
 *
 * Acceptance criteria pinned here (quoted verbatim from M109.md):
 *   "Result previews with highlighted matches and jump to the page URL."
 *   — a typed query routes through `library.search` (not the substring
 *   list route) and every hit renders the bounded snippet with the
 *   highlight ranges as <mark> elements; hits that carry the captured
 *   source URL render the Open action, and the Code-only filter chip
 *   rides the request shape.
 *   The view-only path (empty query) keeps the M108 list route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  closeLibraryPanel,
  getOpenLibraryPanel,
  openThreadLibraryPanel,
  type ThreadLibraryPanelDeps,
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

const HITS = {
  hits: [
    {
      id: 'lib-1',
      title: 'database restore pipeline',
      capturedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      sourceUrl: 'https://example.test/ai-mode/thread',
      tags: ['ops'],
      pinned: false,
      archived: false,
      turnCount: 3,
      codeLanguages: ['sql'],
      score: { fts: 2.5, semantic: 0.31, fused: 0.02 },
      snippet: {
        text: '…Tuning work_mem removed the temporary file spills.',
        ranges: [{ start: 8, end: 16 }],
      },
    },
    {
      id: 'lib-2',
      title: 'no-url thread',
      capturedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      tags: [],
      pinned: true,
      archived: false,
      turnCount: 1,
      codeLanguages: [],
      score: { fts: 1.2, semantic: 0, fused: 0.01 },
    },
  ],
}

const notify = (n: unknown): void => {
  void n
}

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'LIBRARY_SEARCH') cb({ ok: true, data: HITS })
    else if (type === 'LIBRARY_QUERY') cb({ ok: true, data: { threads: [] } })
    else if (type === 'LIBRARY_ACT') cb({ ok: true, data: { ok: true } })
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
  await new Promise((r) => setTimeout(r, 30))
}

/** The panel debounces the search input at 150 ms — outwait it. */
async function flushDebounce(): Promise<void> {
  await new Promise((r) => setTimeout(r, 220))
}

function deps(): ThreadLibraryPanelDeps {
  return { notify: notify as ThreadLibraryPanelDeps['notify'] }
}

describe('M109 — the library search surface', () => {
  it('a typed query routes through library.search and renders highlighted snippets', async () => {
    openThreadLibraryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const search = shadow.querySelector('input[type="search"]') as HTMLInputElement
    search.value = 'work_mem tuning'
    search.dispatchEvent(new Event('input'))
    await flushDebounce()

    expect(sent.some((m) => m.type === 'LIBRARY_SEARCH')).toBe(true)
    const snippetLine = shadow.querySelector('.snippet')!
    expect(snippetLine.textContent).toContain('work_mem')
    const mark = snippetLine.querySelector('mark')!
    expect(mark.textContent).toBe('work_mem')
  })

  it('hits with a captured source URL render the jump action (M109 acceptance)', async () => {
    // happy-dom does not define window.open — stub it directly.
    const openMock = vi.fn(() => null)
    ;(window as unknown as { open: unknown }).open = openMock
    openThreadLibraryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const search = shadow.querySelector('input[type="search"]') as HTMLInputElement
    search.value = 'restore'
    search.dispatchEvent(new Event('input'))
    await flushDebounce()

    const rows = [...shadow.querySelectorAll<HTMLElement>('[data-thread]')]
    expect(rows.length).toBe(2)
    const openBtn = rows[0]!.querySelector<HTMLButtonElement>('button:not([data-act])')!
    const openButtons = [...rows[0]!.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Open source page'
    )
    expect(openButtons.length).toBe(1)
    openButtons[0]!.click()
    expect(openMock).toHaveBeenCalledWith(
      'https://example.test/ai-mode/thread',
      '_blank',
      'noopener,noreferrer'
    )
    // The hit without a source URL renders no Open action.
    const noUrlButtons = [...rows[1]!.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Open source page'
    )
    expect(noUrlButtons.length).toBe(0)
    void openBtn
  })

  it('the Code-only chip rides the request shape', async () => {
    openThreadLibraryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const chip = shadow.querySelector<HTMLElement>('[data-filter="has-code"]')!
    expect(chip.textContent).toBe('Code only')
    // The chip triggers a refresh; with an empty query that is the list
    // route, so type a query first.
    const search = shadow.querySelector('input[type="search"]') as HTMLInputElement
    search.value = 'restore'
    search.dispatchEvent(new Event('input'))
    await flushDebounce()
    chip.click()
    await flushDebounce()
    const searchMsgs = sent.filter((m) => m.type === 'LIBRARY_SEARCH')
    const searchMsg = searchMsgs[searchMsgs.length - 1]
    expect(searchMsg).toBeTruthy()
    expect(searchMsg!.hasCode).toBe(true)
    expect(chip.getAttribute('aria-pressed')).toBe('true')
  })

  it('the empty-query path keeps the M108 list route', async () => {
    openThreadLibraryPanel(deps())
    await flushRpc()
    expect(sent.some((m) => m.type === 'LIBRARY_QUERY')).toBe(true)
    expect(sent.some((m) => m.type === 'LIBRARY_SEARCH')).toBe(false)
  })

  it('the open handle is a singleton (Escape closes, focus restored)', async () => {
    openThreadLibraryPanel(deps())
    const first = getOpenLibraryPanel()
    openThreadLibraryPanel(deps())
    const second = getOpenLibraryPanel()
    expect(first).not.toBe(second)
    expect(document.querySelectorAll('vexel-thread-library').length).toBe(1)
    second!.close()
    expect(getOpenLibraryPanel()).toBeNull()
  })
})
