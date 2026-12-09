/**
 * compare-panel — the M122 compare-answers panel (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Pick two turns/threads" — the two <select> side pickers list the
 *   prebuilt turn candidates and, after switching to the Library source,
 *   the `library.query` summaries; picking a thread fetches its body
 *   through `library.thread` (once — cached).
 *   "Highlight unique points per side." + "Accessible layout." — the
 *   rendered rows carry kind badges and aria-labels; the summary line
 *   names the unique counts; the dialog is labelled and stamped
 *   data-vexel-ui.
 *   "Keyboard navigation." — ArrowDown/ArrowUp move the roving
 *   aria-current row through the pure decision table; Escape closes.
 *   "Export comparison." — the Copy button writes the pure Markdown
 *   export to the clipboard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeComparePanel,
  getOpenComparePanel,
  openComparePanel,
} from '../../src/features/compare-panel'
import type { ThreadTurnSource } from '../../src/features/thread-model'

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

function turnSource(ordinal: number, prompt: string, paragraphs: string[]): ThreadTurnSource {
  return {
    ordinal,
    detached: false,
    prompt,
    blocks: paragraphs.map((text) => ({ kind: 'text' as const, text })),
  }
}

const TURNS: readonly ThreadTurnSource[] = [
  turnSource(0, 'How do I debounce?', [
    'Shared intro paragraph.',
    'Answer one recommends a trailing-edge timer.',
    'Answer one adds a cancel note.',
  ]),
  turnSource(1, 'How do I debounce? (again)', [
    'Shared intro paragraph.',
    'Answer two recommends a leading-edge timer.',
    'Answer two adds a retry note.',
  ]),
]

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'LIBRARY_QUERY')
      cb({
        ok: true,
        data: {
          threads: [
            {
              id: 'lib-1',
              title: 'Stored thread one',
              capturedAt: 1_700_000_000_000,
              updatedAt: 1_700_000_000_000,
              sourceUrl: null,
              modelLabel: null,
              tags: [],
              collection: null,
              pinned: false,
              archived: false,
              turnCount: 2,
              sizeBytes: 10_000,
            },
            {
              id: 'lib-2',
              title: 'Stored thread two',
              capturedAt: 1_700_000_100_000,
              updatedAt: 1_700_000_100_000,
              sourceUrl: null,
              modelLabel: null,
              tags: [],
              collection: null,
              pinned: false,
              archived: false,
              turnCount: 3,
              sizeBytes: 12_000,
            },
          ],
        },
      })
    else if (type === 'LIBRARY_THREAD') {
      const id = (msg as { id?: string }).id
      cb({
        ok: true,
        data: {
          thread: {
            id,
            title: id === 'lib-1' ? 'Stored thread one' : 'Stored thread two',
            capturedAt: 1_700_000_000_000,
            turns: [
              {
                id: 't0',
                prompt: 'Shared question.',
                blocks: [{ kind: 'text', text: 'The stored answer body differs for ' + id + '.' }],
                attachments: [],
              },
            ],
          },
        },
      })
    } else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeComparePanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-compare')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

/** Pick a side through the option's `selected` flag (linkedom-safe), then fire change. */
function pickOption(select: HTMLSelectElement, id: string): void {
  const option = [...select.options].find((o) => o.getAttribute('value') === id)
  expect(option, 'option ' + id).toBeTruthy()
  ;(option as unknown as { selected: boolean }).selected = true
  select.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event('change'))
}

function selectByLabel(shadow: ShadowRoot, label: string): HTMLSelectElement {
  const found = shadow.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')
  expect(found, 'select ' + label).toBeTruthy()
  return found!
}

function rows(shadow: ShadowRoot): HTMLElement[] {
  return [...shadow.querySelectorAll<HTMLElement>('.rows .row[data-row]')]
}

describe('M122 — the compare-answers panel', () => {
  it('opens as a labelled dialog and renders the aligned rows for the picked turns', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: TURNS })
    await flushRpc()
    const shadow = panelShadow()
    const dialog = shadow.querySelector('[role="dialog"]')
    expect(dialog, 'dialog role').toBeTruthy()
    expect(dialog!.getAttribute('aria-label')).toBeTruthy()

    const rendered = rows(shadow)
    expect(rendered.length).toBeGreaterThanOrEqual(3)
    const kinds = rendered.map((row) => row.dataset.kind)
    expect(kinds[0]).toBe('same')
    expect(kinds).toContain('changed')
    // The changed row's cells carry the two wording variants.
    const changed = rendered.find((row) => row.dataset.kind === 'changed')!
    expect(changed.textContent).toContain('trailing-edge')
    expect(changed.textContent).toContain('leading-edge')
    // Every row is a listitem with an aria-label (the accessible layout).
    for (const row of rendered) {
      expect(row.getAttribute('role')).toBe('listitem')
      expect(row.getAttribute('aria-label')).toBeTruthy()
    }
  })

  it('re-renders when the side pickers change', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: TURNS })
    await flushRpc()
    const shadow = panelShadow()
    const selectA = selectByLabel(shadow, 'Side A answer')
    const selectB = selectByLabel(shadow, 'Side B answer')
    expect(selectA.options.length).toBe(2)
    expect(rows(shadow)).toHaveLength(3)
    pickOption(selectB, 'turn-1')
    await flushRpc()
    expect(rows(shadow)).toHaveLength(3)
    const changed = rows(shadow).find((row) => row.dataset.kind === 'changed')!
    expect(changed.textContent).toContain('leading-edge')
  })

  it('switches to the library source and compares two stored threads', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: TURNS })
    await flushRpc()
    const shadow = panelShadow()
    const libraryBtn = [...shadow.querySelectorAll<HTMLButtonElement>('.src button')].find(
      (b) => b.textContent === 'Library'
    )!
    expect(libraryBtn).toBeTruthy()
    libraryBtn.click()
    await flushRpc()
    expect(sent.some((msg) => msg.type === 'LIBRARY_QUERY')).toBe(true)
    const selectA = selectByLabel(shadow, 'Side A answer')
    const selectB = selectByLabel(shadow, 'Side B answer')
    expect(selectA.options.length).toBe(2)
    pickOption(selectA, 'lib-1')
    await flushRpc()
    pickOption(selectB, 'lib-2')
    await flushRpc()
    expect(sent.filter((msg) => msg.type === 'LIBRARY_THREAD')).toHaveLength(2)
    const rendered = rows(shadow)
    expect(rendered).toHaveLength(2)
    expect(rendered[0]!.dataset.kind).toBe('same')
    expect(rendered[1]!.dataset.kind).toBe('changed')
    expect(shadow.querySelector('.rows')!.textContent).toContain(
      'The stored answer body differs for lib-1'
    )
    expect(shadow.querySelector('.rows')!.textContent).toContain(
      'The stored answer body differs for lib-2'
    )
  })

  it('copies the Markdown export through the clipboard', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const notifications: Array<{ kind: string; title: string }> = []
    openComparePanel({
      notify: (input) => {
        notifications.push({ kind: input.kind, title: input.title })
        return { close() {} }
      },
      turns: TURNS,
    })
    await flushRpc()
    const shadow = panelShadow()
    const copyBtn = [...shadow.querySelectorAll<HTMLButtonElement>('.btns button')].find(
      (b) => b.textContent === 'Copy comparison as Markdown'
    )!
    copyBtn.click()
    await new Promise((r) => setTimeout(r, 20))
    expect(writeText).toHaveBeenCalledTimes(1)
    const payload = writeText.mock.calls[0]![0] as string
    expect(payload).toMatch(/^## Comparison: /)
    expect(payload).toContain('### Paragraphs')
    expect(notifications.some((n) => n.kind === 'success')).toBe(true)
  })

  it('moves the roving highlight with the arrow keys (aria-current)', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: TURNS })
    await flushRpc()
    const shadow = panelShadow()
    const rendered = rows(shadow)
    expect(rendered.every((row) => row.getAttribute('data-active') !== 'true')).toBe(true)
    const host = document.querySelector('vexel-compare')!
    const fire = (key: string): void => {
      host.dispatchEvent(
        new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
          'keydown',
          { key, bubbles: true }
        )
      )
    }
    fire('ArrowDown')
    expect(rendered[0]!.getAttribute('data-active')).toBe('true')
    expect(rendered[0]!.getAttribute('aria-current')).toBe('true')
    fire('ArrowDown')
    expect(rendered[0]!.getAttribute('data-active')).toBe('false')
    expect(rendered[1]!.getAttribute('data-active')).toBe('true')
    fire('ArrowUp')
    expect(rendered[0]!.getAttribute('data-active')).toBe('true')
    // The changed-row jump: n lands on the first changed row, then the next.
    fire('n')
    const changedIndexes = rendered
      .map((row, index) => (row.dataset.kind === 'changed' ? index : -1))
      .filter((index) => index >= 0)
    expect(changedIndexes.length).toBeGreaterThan(1)
    expect(rendered[changedIndexes[0]!]!.getAttribute('data-active')).toBe('true')
    fire('n')
    expect(rendered[changedIndexes[1]!]!.getAttribute('data-active')).toBe('true')
  })

  it('closes on Escape and disposes cleanly', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: TURNS })
    await flushRpc()
    const host = document.querySelector('vexel-compare')!
    expect(getOpenComparePanel()).not.toBeNull()
    host.dispatchEvent(
      new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
        'keydown',
        { key: 'Escape', bubbles: true }
      )
    )
    expect(document.querySelector('vexel-compare')).toBeNull()
    expect(getOpenComparePanel()).toBeNull()
  })

  it('shows the honest empty state when no candidates exist', async () => {
    openComparePanel({ notify: () => ({ close() {} }), turns: [] })
    await flushRpc()
    const shadow = panelShadow()
    expect(shadow.querySelector('.rows')!.textContent).toContain('Nothing to compare')
  })
})
