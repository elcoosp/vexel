/**
 * snippet-panel — the M127 snippet-library panel (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Save code blocks and prompt fragments into a tagged library and
 *    insert them via `/snippet` with variables."
 *   "Save from toolbar/thread" — the panel lists this thread's code blocks
 *   (the M49 response model over the adapter) with one-click saves.
 *   "Duplicate detection." — the save flow surfaces the background's
 *   duplicate verdict (flagged, never silently added).
 *   "Variable placeholders via the template engine." — the panel renders
 *   the {{variable}} inputs and refuses a PARTIAL expansion
 *   ("Insert preserves exact content.").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeSnippetPanel,
  getOpenSnippetPanel,
  initSnippets,
  openSnippetPanel,
  SNIPPETS_OPEN_EVENT,
} from '../../src/features/snippet-panel'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import type { SiteAdapter } from '../../src/adapters/types'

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

async function settingsWithSnippets(on: boolean): Promise<void> {
  const controller = initLiveSettings({
    ports: {
      area: {
        async get() {
          return undefined
        },
        async set() {},
        async remove() {},
        onChange() {
          return () => undefined
        },
      },
    },
  })
  await controller.ready()
  await controller.applyPatch({ features: { ...getSettingsSnapshot().features, snippets: on } })
}

function adapterWithCodeBlocks(): SiteAdapter {
  return {
    detect: () => true,
    composer: () => ({ value: null }),
    turns: () => [],
    responseModel: () => ({
      turns: [
        {
          root: null,
          complete: true,
          userText: 'How do I retry?',
          blocks: [
            { kind: 'code', text: 'await fetch(url).retry(3)', language: 'ts' },
            { kind: 'text', text: 'A plain paragraph.' },
          ],
        },
      ],
    }),
  } as unknown as SiteAdapter
}

const VARIABLE_SNIPPET = {
  id: 'snip-1',
  title: 'deploy',
  content: 'Deploy {{service}} to {{env}}',
  kind: 'prompt',
  language: null,
  tags: [],
  autoTags: ['variables', 'prompt'],
  sourceUrl: null,
  createdAt: 1,
  updatedAt: 1,
  contentHash: 'abc',
  usageCount: 0,
  lastUsedAt: null,
}

beforeEach(() => {
  document.body.innerHTML = ''
  sent = []
  setChrome((_msg, cb) => cb({ ok: true, data: { snippets: [] } }))
})

afterEach(() => {
  closeSnippetPanel()
  document.body.innerHTML = ''
})

describe('M127 — the snippet library panel', () => {
  it('opens over the wire, renders the empty state and closes', async () => {
    await settingsWithSnippets(true)
    openSnippetPanel({ adapter: adapterWithCodeBlocks(), notify: vi.fn() })
    expect(getOpenSnippetPanel()).not.toBe(null)
    const shadow = document.querySelector('vexel-snippets')!.shadowRoot!
    expect(shadow.querySelector('.search')).not.toBe(null)
    expect(shadow.querySelector('.empty')!.textContent).toContain('No snippets yet')
    getOpenSnippetPanel()!.close()
    expect(getOpenSnippetPanel()).toBe(null)
  })

  it('lists this thread\u2019s code blocks as save candidates (scope: "Save from toolbar/thread")', async () => {
    await settingsWithSnippets(true)
    openSnippetPanel({ adapter: adapterWithCodeBlocks(), notify: vi.fn() })
    const shadow = document.querySelector('vexel-snippets')!.shadowRoot!
    await new Promise((r) => setTimeout(r, 0))
    const saves = [...shadow.querySelectorAll<HTMLButtonElement>("[data-act='save']")]
    expect(saves).toHaveLength(1)
    saves[0]!.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(sent.some((msg) => msg.type === 'SNIPPETS_SAVE')).toBe(true)
  })

  it('flags duplicates instead of silently adding (acceptance: "Duplicates flagged.")', async () => {
    await settingsWithSnippets(true)
    const notify = vi.fn()
    setChrome((msg, cb) => {
      if (msg.type === 'SNIPPETS_SAVE') {
        cb({ ok: true, data: { ok: true, duplicateOf: 'snip-1' } })
        return
      }
      cb({ ok: true, data: { snippets: [] } })
    })
    openSnippetPanel({ adapter: adapterWithCodeBlocks(), notify })
    const shadow = document.querySelector('vexel-snippets')!.shadowRoot!
    await new Promise((r) => setTimeout(r, 0))
    const saves = [...shadow.querySelectorAll<HTMLButtonElement>("[data-act='save']")]
    saves[0]!.click()
    await new Promise((r) => setTimeout(r, 0))
    const kinds = notify.mock.calls.map((call) => (call[0] as { kind: string }).kind)
    expect(kinds).toContain('warning')
  })

  it('refuses a partial variable expansion (acceptance: "Insert preserves exact content.")', async () => {
    await settingsWithSnippets(true)
    const notify = vi.fn()
    const insert = vi.fn(() => 'inserted' as const)
    setChrome((_msg, cb) => {
      cb({ ok: true, data: { snippets: [VARIABLE_SNIPPET] } })
    })
    openSnippetPanel({ adapter: adapterWithCodeBlocks(), notify, insert })
    const shadow = document.querySelector('vexel-snippets')!.shadowRoot!
    await new Promise((r) => setTimeout(r, 0))
    const expand = [...shadow.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Insert expanded'
    )
    expect(expand).toBeTruthy()
    expand!.click()
    await new Promise((r) => setTimeout(r, 0))
    // No values filled → the expansion refuses (all-or-nothing) and the
    // insert seam is never called with a half-payload.
    expect(insert).not.toHaveBeenCalled()
    expect(notify.mock.calls.length).toBeGreaterThan(0)
  })

  it('expands with all variables filled and inserts the substituted text', async () => {
    await settingsWithSnippets(true)
    const insert = vi.fn(() => 'inserted' as const)
    setChrome((_msg, cb) => {
      cb({ ok: true, data: { snippets: [VARIABLE_SNIPPET] } })
    })
    openSnippetPanel({ adapter: adapterWithCodeBlocks(), notify: vi.fn(), insert })
    const shadow = document.querySelector('vexel-snippets')!.shadowRoot!
    await new Promise((r) => setTimeout(r, 0))
    const inputs = [...shadow.querySelectorAll<HTMLInputElement>('.vars input')]
    expect(inputs).toHaveLength(2)
    const values = ['api', 'prod']
    for (const [index, input] of inputs.entries()) {
      input.value = values[index]!
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const expand = [...shadow.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Insert expanded'
    )!
    expand.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(insert).toHaveBeenCalledWith('Deploy api to prod')
    expect(sent.some((msg) => msg.type === 'SNIPPETS_ACT')).toBe(true)
  })
})

describe('M127 — the kill switch and the rail button', () => {
  it('a disabled feature answers the rail event with nothing', async () => {
    await settingsWithSnippets(false)
    const ctx = {
      adapter: adapterWithCodeBlocks(),
      ui: { notify: vi.fn() },
      settings: {},
    } as unknown as FeatureContext
    const dispose = initSnippets(ctx)
    document.dispatchEvent(new CustomEvent(SNIPPETS_OPEN_EVENT))
    expect(getOpenSnippetPanel()).toBe(null)
    dispose()
  })

  it('the rail\u2019s Snippets button dispatches the open event for the registered feature', async () => {
    await settingsWithSnippets(true)
    const ctx = {
      adapter: adapterWithCodeBlocks(),
      ui: { notify: vi.fn() },
      settings: {},
    } as unknown as FeatureContext
    const dispose = initSnippets(ctx)
    document.dispatchEvent(new CustomEvent(SNIPPETS_OPEN_EVENT))
    expect(getOpenSnippetPanel()).not.toBe(null)
    dispose()
    closeSnippetPanel()
  })
})
