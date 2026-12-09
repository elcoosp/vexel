/**
 * citations-panel — the M121 citations and sources panel (DOM tests).
 *
 *   M121 (milestones/M121.md): "Panel with grouping, open/copy, and
 *   quality hints" / "Export as Markdown/BibTeX" / "Reader view fetch
 *   only on user click" / "Dead-link detection on demand."
 *
 * Acceptance criteria pinned here (quoted verbatim from M121.md):
 *   - "No automatic network fetching." → with a SPY net port, opening the
 *     panel over a cited thread, copying the exports and copying a link
 *     perform ZERO network calls; only the explicit Check link / Reader
 *     view clicks dispatch exactly one request each — and the registered
 *     feature with the kill switch OFF answers the rail's open event with
 *     nothing at all.
 *   - "All citations in fixtures extracted." → the panel renders one row
 *     per distinct URL in domain groups (the adapter's M49 model mapped
 *     through the M60 turn source — the same seam the M62 copy model
 *     feeds).
 *
 * The net port rides an injected spy; the settings ride the real
 * controller over an in-memory storage port (the
 * settings-virtualization.test.ts seam).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  CITATIONS_OPEN_EVENT,
  closeCitationsPanel,
  getOpenCitationsPanel,
  initCitations,
  openCitationsPanel,
  threadTurnSources,
} from '../../src/features/citations-panel'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

/** A cited thread: two MDN urls (one repeated) + one insecure blog row. */
function adapterWithCitations(): SiteAdapter {
  const root = document.createElement('div')
  document.body.append(root)
  return {
    detect: () => true,
    responseModel: () => ({
      adapter: 'google-ai-mode',
      turns: [
        {
          root,
          complete: true,
          userText: 'how do I debounce?',
          blocks: [
            { kind: 'text', provenance: 'authoritative', text: 'Debounce, then fetch.' },
            {
              kind: 'citation',
              provenance: 'reconstructed',
              text: 'MDN debounce',
              href: 'https://developer.mozilla.org/docs/debounce',
            },
            {
              kind: 'citation',
              provenance: 'reconstructed',
              text: 'MDN debounce (again)',
              href: 'https://developer.mozilla.org/docs/debounce',
            },
            {
              kind: 'citation',
              provenance: 'reconstructed',
              text: 'insecure blog',
              href: 'http://old-blog.example.net/debounce',
            },
          ],
        },
        {
          root,
          complete: true,
          userText: null,
          blocks: [
            {
              kind: 'citation',
              provenance: 'reconstructed',
              text: 'MDN fetch',
              href: 'https://developer.mozilla.org/docs/fetch',
            },
          ],
        },
      ],
      coverage: { turns: 2, withBlocks: 2, detached: 0 },
    }),
  } as unknown as SiteAdapter
}

async function settingsWith(patch: { citations?: boolean }): Promise<void> {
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
  await controller.applyPatch({
    features: { ...DEFAULT_SETTINGS.features, citations: patch.citations ?? true },
  })
}

describe('M121 — "No automatic network fetching."', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    closeCitationsPanel()
    document.body.innerHTML = ''
  })

  it('opening the panel, copying exports and links make ZERO net calls', async () => {
    await settingsWith({})
    const net = vi.fn(async () => ({ ok: true, status: 200 }))
    const adapter = adapterWithCitations()
    openCitationsPanel({ adapter, notify: vi.fn(), net })
    expect(getOpenCitationsPanel()).not.toBe(null)
    expect(net).not.toHaveBeenCalled()

    // The exports ride the pure formatters — still zero net calls.
    const shadow = document.querySelector('vexel-citations')!.shadowRoot!
    const buttons = [...shadow.querySelectorAll('button')]
    const byText = (label: string) => buttons.find((b) => b.textContent === label)!
    byText('Copy Markdown').click()
    byText('Copy BibTeX').click()
    byText('Copy link').click()
    expect(net).not.toHaveBeenCalled()
  })

  it('only the explicit Check link / Reader view clicks dispatch requests', async () => {
    await settingsWith({})
    const net = vi.fn(async (_action: string, url: string) => ({
      ok: url.includes('mozilla'),
      status: url.includes('mozilla') ? 200 : 404,
    }))
    const adapter = adapterWithCitations()
    openCitationsPanel({ adapter, notify: vi.fn(), net })
    const shadow = document.querySelector('vexel-citations')!.shadowRoot!
    const check = [...shadow.querySelectorAll('button')].find(
      (b) => b.textContent === 'Check link'
    )!
    check.click()
    expect(net).toHaveBeenCalledTimes(1)
    expect(net.mock.calls[0]).toEqual(['check', 'https://developer.mozilla.org/docs/debounce'])

    const reader = [...shadow.querySelectorAll('button')].find(
      (b) => b.textContent === 'Reader view'
    )!
    reader.click()
    expect(net).toHaveBeenCalledTimes(2)
    expect(net.mock.calls[1]).toEqual(['reader', 'https://developer.mozilla.org/docs/debounce'])
  })

  it('the kill switch OFF: the open event produces no panel', async () => {
    await settingsWith({ citations: false })
    const adapter = adapterWithCitations()
    const dispose = initCitations({
      adapter,
      log: { warn: () => undefined },
      rpc: vi.fn(),
      scheduler: (fn: () => void) => fn(),
      ui: { notify: vi.fn() },
      settings: undefined as unknown as never,
    } as unknown as Parameters<typeof initCitations>[0])
    document.dispatchEvent(new CustomEvent(CITATIONS_OPEN_EVENT))
    expect(getOpenCitationsPanel()).toBe(null)
    dispose()
  })
})

describe('M121 — "All citations in fixtures extracted." (panel surface)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    closeCitationsPanel()
    document.body.innerHTML = ''
  })

  it('the panel renders domain groups with one row per distinct URL', async () => {
    await settingsWith({})
    const adapter = adapterWithCitations()
    openCitationsPanel({ adapter, notify: vi.fn() })
    const shadow = document.querySelector('vexel-citations')!.shadowRoot!
    const groupHeads = [...shadow.querySelectorAll('.group-head')].map((el) => el.textContent)
    expect(groupHeads).toEqual(['developer.mozilla.org (2)', 'old-blog.example.net (1)'])
    const rows = shadow.querySelectorAll('.row')
    expect(rows).toHaveLength(3)
    // The quality hint carries the honest "domain age not fetched" note.
    const hints = [...shadow.querySelectorAll('.hint')].map((el) => el.textContent ?? '')
    expect(hints.every((h) => h.includes('domain age not fetched'))).toBe(true)
    expect(hints.some((h) => h.includes('insecure HTTP'))).toBe(true)
  })

  it('the turn-source mapping feeds the pure extraction (the M60 seam)', () => {
    const sources = threadTurnSources(adapterWithCitations())
    expect(sources).toHaveLength(2)
    expect(sources[0]!.blocks.filter((b) => b.kind === 'citation')).toHaveLength(3)
    expect(sources[1]!.blocks[0]!.href).toBe('https://developer.mozilla.org/docs/fetch')
  })
})
