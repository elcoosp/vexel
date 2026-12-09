/**
 * prompt-rewrite-panel — the M113 rewrite-assist card (DOM tests).
 *
 *   M113 (milestones/M113.md): "Rewrite suggestions with diff view and
 *   rationale." — the card renders the rationale lines, the M94 LCS diff
 *   and the Accept/Reject pair over the composer draft read through the
 *   adapter seam.
 *
 * Acceptance criteria pinned here (quoted verbatim from M113.md):
 *   - "No change applied without explicit accept." → Reject leaves the
 *     draft byte-identical AND still reports the verdict; the composer is
 *     written ONLY inside the Accept handler.
 *   - "Rewrites preserve code and attachments verbatim." → the background
 *     discards a verbatim-violating reply (unit-pinned); the card renders
 *     whatever passed the guard, and the suggestion data never carries a
 *     mutated verbatim segment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeRewritePanel,
  getOpenRewritePanel,
  openPromptRewritePanel,
  readComposerDraft,
  writeComposerDraft,
} from '../../src/features/prompt-rewrite-panel'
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

/** A minimal adapter stub whose composer is a contenteditable div. */
function adapterWithDraft(draft: string): SiteAdapter {
  const host = document.createElement('div')
  host.textContent = draft
  return {
    composer: () => ({ value: host, confidence: 'primary', via: 'test' }),
  } as unknown as SiteAdapter
}

const SUGGESTION = {
  ok: true,
  changed: true,
  findings: ['missing-constraints', 'missing-output'],
  rationale: ['missing-constraints', 'missing-output'],
  rewritten:
    'How do I write a retry loop?\n\nConstraints:\n- fill in\n\nExpected output:\n- fill in',
  diff: [
    { kind: 'same', text: 'How do I write a retry loop?' },
    { kind: 'added', text: 'Constraints:' },
    { kind: 'added', text: '- fill in' },
    { kind: 'added', text: 'Expected output:' },
    { kind: 'added', text: '- fill in' },
  ],
}

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'REWRITE_SUGGEST') cb({ ok: true, data: SUGGESTION })
    else if (type === 'REWRITE_FEEDBACK') cb({ ok: true, data: { ok: true } })
    else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeRewritePanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function cardShadow(): ShadowRoot {
  const host = document.querySelector('vexel-prompt-rewrite')
  expect(host, 'rewrite card mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

function buttonByText(shadow: ShadowRoot, label: string): HTMLButtonElement {
  const buttons = [...shadow.querySelectorAll<HTMLButtonElement>('button')]
  const found = buttons.find((b) => b.textContent === label)
  expect(found, 'button ' + label).toBeTruthy()
  return found!
}

describe('M113 — the rewrite assist card', () => {
  it('renders the rationale lines and the diff over the composer draft', async () => {
    openPromptRewritePanel({
      adapter: adapterWithDraft('How do I write a retry loop?'),
      notify: () => ({ close() {} }),
    })
    await flushRpc()
    const shadow = cardShadow()
    const text = shadow.querySelector('.card')!.textContent!
    expect(text).toContain('Rewrite assist')
    expect(text).toContain('No constraints found')
    expect(text).toContain('No expected output found')
    const diff = shadow.querySelector('.diff')!
    expect(diff.querySelectorAll('.added').length).toBe(4)
    expect(diff.querySelectorAll('.removed').length).toBe(0)
    expect(diff.textContent).toContain('Constraints:')
    // The suggest request carries the DRAFT text and nothing else.
    const suggest = sent.find((m) => m.type === 'REWRITE_SUGGEST') as Record<string, unknown>
    expect(suggest.text).toBe('How do I write a retry loop?')
  })

  it('Accept writes the suggestion back and reports the verdict (codes only)', async () => {
    const adapter = adapterWithDraft('How do I write a retry loop?')
    const notifications: Array<{ kind: string; title?: string }> = []
    openPromptRewritePanel({
      adapter,
      notify: (n) => {
        notifications.push(n as { kind: string; title?: string })
        return { close() {} }
      },
    })
    await flushRpc()
    buttonByText(cardShadow(), 'Accept').click()
    await flushRpc()
    // The composer now carries the rewritten text — the ONLY write path.
    expect(readComposerDraft(adapter)).toContain('Constraints:')
    const feedback = sent.find((m) => m.type === 'REWRITE_FEEDBACK') as Record<string, unknown>
    expect(feedback.accepted).toBe(true)
    expect(feedback.codes).toEqual(['missing-constraints', 'missing-output'])
    // The wire carries codes only — never the prompt text.
    expect(JSON.stringify(feedback)).not.toContain('retry loop')
    expect(notifications.some((n) => n.kind === 'success')).toBe(true)
    expect(getOpenRewritePanel()).toBe(null)
  })

  it('Reject leaves the draft byte-identical and still reports the verdict', async () => {
    const draft = 'How do I write a retry loop?'
    const adapter = adapterWithDraft(draft)
    openPromptRewritePanel({ adapter, notify: () => ({ close() {} }) })
    await flushRpc()
    buttonByText(cardShadow(), 'Reject').click()
    await flushRpc()
    expect(readComposerDraft(adapter)).toBe(draft)
    const feedback = sent.find((m) => m.type === 'REWRITE_FEEDBACK') as Record<string, unknown>
    expect(feedback.accepted).toBe(false)
    expect(getOpenRewritePanel()).toBe(null)
  })

  it('an empty draft renders the honest empty state (no fabricated suggestion)', async () => {
    openPromptRewritePanel({ adapter: adapterWithDraft(''), notify: () => ({ close() {} }) })
    const shadow = cardShadow()
    expect(shadow.querySelector('.empty')!.textContent).toContain('empty')
    // No suggest call was made for an empty draft.
    expect(sent.filter((m) => m.type === 'REWRITE_SUGGEST')).toHaveLength(0)
  })

  it('a suggestion with no findings renders the nothing-to-improve state', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'REWRITE_SUGGEST')
        cb({ ok: true, data: { ok: true, changed: false, findings: [], rationale: [], diff: [] } })
      else cb({ ok: false, error: { code: 'INVALID' } })
    })
    openPromptRewritePanel({
      adapter: adapterWithDraft('A perfect, complete prompt.'),
      notify: () => ({ close() {} }),
    })
    await flushRpc()
    expect(cardShadow().querySelector('.empty')!.textContent).toContain('No clarity issues')
  })

  it('writeComposerDraft dispatches the input event through the composer seam', () => {
    const adapter = adapterWithDraft('before')
    let inputEvents = 0
    const composer = adapter.composer().value!
    composer.addEventListener('input', () => {
      inputEvents += 1
    })
    writeComposerDraft(adapter, 'after')
    expect(readComposerDraft(adapter)).toBe('after')
    expect(inputEvents).toBe(1)
  })
})
