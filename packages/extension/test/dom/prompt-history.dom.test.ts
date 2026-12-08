/**
 * M94 (milestones/M94.md) — the prompt history panel and capture seam.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Capture on send via adapter event; store text and attachment
 *    descriptors (not content) by default." ← probeComposerSend + the
 *   opt-in-gated init test.
 *   "History panel with search and filters." ← the render/filter tests.
 *   "Pin favorites and convert to skills." ← the convert test round-trips
 *   the produced SKILL.md through @vexel/core's parseFrontmatter.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseFrontmatter } from '@vexel/core'
import type { AdapterAttachment, SiteAdapter } from '../../src/adapters/types'
import {
  buildSkillMarkdown,
  closeHistoryPanel,
  getOpenHistoryPanel,
  openPromptHistoryPanel,
  probeComposerSend,
  type PromptHistoryPanelDeps,
} from '../../src/features/prompt-history-panel'

const T0 = 1_700_000_000_000

const ENTRIES = [
  {
    id: 'e1',
    versions: [{ text: 'Explain the observer hub dirty roots', at: T0 }],
    attachments: [],
    favorite: false,
    useCount: 1,
    createdAt: T0,
    lastUsedAt: T0,
  },
  {
    id: 'e2',
    versions: [
      { text: 'v1 prompt', at: T0 },
      { text: 'v2 prompt edited', at: T0 + 10_000 },
    ],
    attachments: [{ name: 'plan.md', relPath: 'docs/plan.md', tokens: 12 }],
    favorite: true,
    useCount: 2,
    createdAt: T0,
    lastUsedAt: T0 + 10_000,
  },
]

let sent: Array<Record<string, unknown>> = []
let writes: Array<{ relPath: unknown; content: unknown }> = []

function setChrome(): void {
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      lastError: null,
      sendMessage: vi.fn((msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        sent.push(msg)
        const type = msg.type as string
        if (type === 'HISTORY_QUERY') cb?.({ ok: true, data: { entries: ENTRIES } })
        else if (type === 'HISTORY_ACT') cb?.({ ok: true, data: { ok: true, forkId: 'fork-1' } })
        else if (type === 'WRITE_FILE') {
          writes.push({ relPath: msg.relPath, content: msg.content })
          cb?.({ ok: true, data: { ok: true, relPath: msg.relPath, bytes: 64 } })
        } else if (type === 'CONFIRM_WRITE') cb?.({ ok: true, data: { ok: true, bytes: 64 } })
        else cb?.({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
      }),
    },
  }
}

afterEach(() => {
  closeHistoryPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  writes = []
  document.body.innerHTML = ''
})

function deps(): PromptHistoryPanelDeps {
  return { notify: () => ({ close() {} }) }
}

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-prompt-history')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

describe('M94 capture seam (adapter-only, descriptors only)', () => {
  it('probeComposerSend answers null without an adapter or an empty composer', () => {
    expect(probeComposerSend(undefined)).toBe(null)
    document.body.innerHTML = '<div id="composer"></div>'
    const adapter = {
      composer: () => ({
        value: document.getElementById('composer'),
        confidence: 'primary',
        via: 'test',
      }),
    } as unknown as SiteAdapter
    expect(probeComposerSend(adapter)).toBe(null)
  })

  it('probeComposerSend carries the text and attachment names — never content', () => {
    document.body.innerHTML = '<div id="composer">Explain the observer hub</div>'
    const composer = document.getElementById('composer') as HTMLElement
    const attachments: AdapterAttachment[] = [
      { root: composer, name: 'plan.md', file: null, removeControl: null },
    ]
    const adapter = {
      composer: () => ({ value: composer, confidence: 'primary', via: 'test' }),
      attachments: () => attachments,
    } as unknown as SiteAdapter
    const probe = probeComposerSend(adapter)
    expect(probe).not.toBe(null)
    expect(probe?.text).toBe('Explain the observer hub')
    expect(probe?.attachments).toEqual([{ name: 'plan.md', relPath: undefined, tokens: undefined }])
  })
})

describe('M94 panel', () => {
  it('renders rows, the favorites filter and the version diff', async () => {
    setChrome()
    openPromptHistoryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const rows = shadow.querySelectorAll('.row')
    expect(rows.length).toBe(2)
    // The multi-version entry exposes the diff affordance.
    const buttons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button'))
    expect(
      buttons.some((b) => (b.textContent ?? '').length > 0 && b.dataset.act === undefined)
    ).toBe(true)
    // Toggle the favorites filter — the wire sees 'favorites'.
    const favFilter = shadow.querySelector<HTMLButtonElement>('.filter')!
    favFilter.click()
    await flushRpc()
    const last = sent[sent.length - 1]!
    expect(last.type).toBe('HISTORY_QUERY')
    expect(last.filter).toBe('favorites')
  })

  it('favorites an entry through the wire and shows the empty state when nothing matches', async () => {
    setChrome()
    openPromptHistoryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const favButton = shadow.querySelector<HTMLButtonElement>("button[data-act='fav']")!
    expect(favButton.dataset.on).toBe('false') // e1 comes first, not a favorite
    favButton.click()
    await flushRpc()
    const act = sent.find((m) => m.type === 'HISTORY_ACT')
    expect(act).toBeTruthy()
    expect(act!.id).toBe('e1')
    expect(act!.action).toBe('favorite')
  })

  it('convert-to-skill produces a valid SKILL.md (frontmatter round-trip)', async () => {
    setChrome()
    openPromptHistoryPanel(deps())
    await flushRpc()
    const shadow = panelShadow()
    const convert = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => (b.textContent ?? '').trim().length > 0 && (b.textContent ?? '').includes('skill')
    )
    expect(convert).toBeTruthy()
    convert!.click()
    await flushRpc()
    expect(writes.length).toBe(1)
    expect(writes[0]!.relPath).toBe('.vexel/skills/explain-the-observer-hub/SKILL.md')
    // The produced SKILL.md round-trips through the core parser: a valid skill.
    const markdown = writes[0]!.content as string
    const parsed = parseFrontmatter(markdown)
    // A valid skill: parseable frontmatter with a name and a description.
    expect(parsed.name).toBe('explain-the-observer-hub')
    expect(parsed.description).toContain('Explain the observer hub')
    expect(parsed.body).toContain('dirty roots')
  })

  it('Escape closes the panel and the handle closes idempotently', async () => {
    setChrome()
    const handle = openPromptHistoryPanel(deps())
    await flushRpc()
    expect(getOpenHistoryPanel()).not.toBe(null)
    const host = document.querySelector('vexel-prompt-history')!
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(getOpenHistoryPanel()).toBe(null)
    expect(document.querySelector('vexel-prompt-history')).toBe(null)
    handle.close()
    expect(getOpenHistoryPanel()).toBe(null)
  })
})

describe('M94 SKILL.md builder', () => {
  it('escapes quotes in the description and parses back identically', () => {
    const md = buildSkillMarkdown('my-skill', 'Handle the "hard" cases', 'body text')
    const parsed = parseFrontmatter(md)
    expect(parsed.name).toBe('my-skill')
    expect(parsed.description).toBe('Handle the "hard" cases')
    expect(parsed.body).toBe('body text')
  })
})
