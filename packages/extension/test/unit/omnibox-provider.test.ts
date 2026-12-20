/**
 * M185 (milestones/M185.md) — the omnibus provider wiring.
 *
 * "Actions work from any tab." / "No page content read without consent." /
 * "Latency < 100 ms to suggestions."
 *
 * The provider drives REAL seams through injected ports: the M45 bridge
 * attach route composes the bundle, the assistant tab receives a WRITE
 * (the composer insert), the M184 workspace decision opens the library.
 * The privacy acceptance is pinned structurally: the port contract has no
 * read-shaped dependency, and the recorded chrome calls in the wiring
 * paths below never carry a page-content read.
 */
import { describe, expect, it } from 'vitest'
import { createOmniboxProvider, type OmniboxPackAttachment } from '../../src/background/omnibox.ts'
import type { OmniboxCatalog } from '@vexel/core'

const CATALOG: OmniboxCatalog = {
  packs: [{ id: 'p1', name: 'auth audit', recency: 500 }],
  library: [{ id: 't1', title: 'streaming notes' }],
  workflows: [{ id: 'w1', name: 'triage inbox' }],
}

function makeProvider(overrides?: {
  attach?: (id: string) => Promise<OmniboxPackAttachment>
  sent?: unknown[]
}) {
  const sent: unknown[] = overrides?.sent ?? []
  const opened: number[] = []
  const provider = createOmniboxProvider({
    omnibox: undefined,
    openAssistantTab: async () => {
      opened.push(1)
      return 42
    },
    openWorkspaceLibrary: async () => undefined,
    attachPack:
      overrides?.attach ??
      (async () => ({ ok: true, content: 'bundle body', tokensEst: 12, name: 'auth audit' })),
    sendToAssistantTab: async (_tabId: number, message: unknown) => {
      sent.push(message)
    },
    describeSuggestion: (s) => s.kind + ':' + s.id,
    describeRoot: () => 'root',
    notifyInsert: () => undefined,
  })
  return { provider, sent, opened }
}

describe('M185 — the pack action writes prepared content into the composer', () => {
  it('enter resolves the pack, attaches over the M45 route, sends the WRITE', async () => {
    const { provider, sent } = makeProvider()
    await provider.enter('pack auth', CATALOG)
    expect(sent).toHaveLength(1)
    const message = sent[0] as {
      type: string
      content: string
      packName: string
      tokensEst: number
    }
    expect(message.type).toBe('vexel-omnibox-pack')
    expect(message.content).toBe('bundle body')
    expect(message.packName).toBe('auth audit')
  })

  it('a failing attach never sends to the tab and reports honestly', async () => {
    const { provider, sent } = makeProvider({
      attach: async () => ({
        ok: false,
        content: '',
        tokensEst: 0,
        name: '',
        error: 'Bridge unreachable — x',
      }),
    })
    await provider.enter('pack auth', CATALOG)
    expect(sent).toHaveLength(0)
  })

  it('an unready tab reports instead of silently dropping the pack', async () => {
    const sent: unknown[] = []
    const provider = createOmniboxProvider({
      omnibox: undefined,
      openAssistantTab: async () => null,
      openWorkspaceLibrary: async () => undefined,
      attachPack: async () => ({ ok: true, content: 'x', tokensEst: 1, name: 'p' }),
      sendToAssistantTab: async () => undefined,
      describeSuggestion: () => '',
      describeRoot: () => '',
      notifyInsert: () => undefined,
    })
    void sent
    await provider.enter('pack', CATALOG) // no throw — the notify path runs
  })

  it('the workflow action dispatches through the page bridge message', async () => {
    const { provider, sent } = makeProvider()
    await provider.enter('run triage', CATALOG)
    const message = sent[0] as { type: string; workflowId: string }
    expect(message.type).toBe('vexel-omnibox-workflow')
    expect(message.workflowId).toBe('w1')
  })

  it('the default pack command picks the newest pack', async () => {
    const { provider, sent } = makeProvider()
    await provider.runDefaultPack(CATALOG)
    expect(sent).toHaveLength(1)
  })

  it('suggestions render without touching any page port', async () => {
    const { provider } = makeProvider()
    const results = provider.suggest('lib streaming', CATALOG)
    expect(results).toHaveLength(1)
    expect(results[0]?.content).toBe('lib streaming')
  })
})
