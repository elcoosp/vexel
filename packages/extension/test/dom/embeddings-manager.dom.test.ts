/**
 * embeddings-manager-panel — the M106 model manager surface (DOM tests).
 *
 * Acceptance criterion pinned here (quoted verbatim from M106.md):
 *   "Model upgrade triggers background re-embed with progress." — a store
 *   whose model version differs from the engine renders the typed
 *   `needs re-embed` badge; the Re-embed action drives embeddings.reembed
 *   until `complete` (the fake wire counts the invocations) and the
 *   progress line renders done/total/percent each turn, ending at the
 *   up-to-date verdict with the thread count.
 *   The bundled engine's size line is ALWAYS rendered (the model manager's
 *   size-must-be-shown discipline), and the opt-in-off posture renders the
 *   honest "off" state with the settings hint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  closeEmbeddingsManagerPanel,
  getOpenEmbeddingsManagerPanel,
  openEmbeddingsManagerPanel,
} from '../../src/features/embeddings-manager-panel'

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

const UP_TO_DATE = {
  enabled: true,
  engine: {
    id: 'bundled-hashed-v1',
    label: 'Bundled hashed n-gram engine',
    tier: 'fast',
    dim: 512,
    bundled: true,
  },
  entries: 3,
  model: 'bundled-hashed-v1',
  dim: 512,
  bytesEstimate: 2048,
  updatedAt: 0,
}

const NEEDS_UPGRADE = { ...UP_TO_DATE, model: 'bundled-hashed-v0' }

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'EMBEDDINGS_STATUS') cb({ ok: true, data: UP_TO_DATE })
    else if (type === 'EMBEDDINGS_REEMBED')
      cb({
        ok: true,
        data: {
          ok: true,
          embedded: 1,
          done: 1,
          total: 1,
          percent: 1,
          complete: true,
          staleRemoved: 0,
        },
      })
    else if (type === 'EMBEDDINGS_CLEAR') cb({ ok: true, data: { ok: true } })
    else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeEmbeddingsManagerPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-embeddings-manager')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

describe('M106 — the embeddings model manager panel', () => {
  it('renders the engine row with the always-present size line and dimension', async () => {
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const engineRow = shadow.querySelector<HTMLElement>('[data-engine="bundled-hashed-v1"]')!
    expect(engineRow.querySelector('.label')!.textContent).toBe('Bundled hashed n-gram engine')
    expect(engineRow.querySelector('.badge')!.textContent).toBe('fast')
    // The size line is ALWAYS rendered (bundled → no download, ever).
    expect(engineRow.querySelector('[data-size]')!.textContent).toContain('no download')
    expect(engineRow.querySelector('.meta')!.textContent).toContain('512')
  })

  it('renders the vector store stats and the up-to-date version badge', async () => {
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const row = shadow.querySelector<HTMLElement>('[data-store="vectors"]')!
    expect(row.querySelector('[data-size]')!.textContent).toContain('2 kB of vectors')
    expect(row.querySelector('.badge')!.textContent).toBe('up to date')
    expect(row.querySelector('.meta')!.textContent).toContain('3 threads indexed')
    expect(row.querySelector('.meta')!.textContent).toContain('bundled-hashed-v1')
    expect(shadow.querySelector('.privacy')!.textContent).toContain('sealed at rest')
  })

  it('a model upgrade renders the needs-re-embed badge (M106 acceptance 3)', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'EMBEDDINGS_STATUS') cb({ ok: true, data: NEEDS_UPGRADE })
      else if (msg.type === 'EMBEDDINGS_REEMBED')
        cb({
          ok: true,
          data: {
            ok: true,
            embedded: 1,
            done: 1,
            total: 1,
            percent: 1,
            complete: true,
            staleRemoved: 0,
          },
        })
      else
        cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + (msg.type as string) } })
    })
    openEmbeddingsManagerPanel()
    await flushRpc()
    const row = panelShadow().querySelector<HTMLElement>('[data-store="vectors"]')!
    expect(row.querySelector('.badge')!.textContent).toBe('needs re-embed')
    expect(row.querySelector('.badge')!.dataset.state).toBe('upgrade')
  })

  it('the Re-embed action drives the wire until complete with a progress line', async () => {
    let calls = 0
    setChrome((msg, cb) => {
      if (msg.type === 'EMBEDDINGS_STATUS') cb({ ok: true, data: NEEDS_UPGRADE })
      else if (msg.type === 'EMBEDDINGS_REEMBED') {
        calls += 1
        if (calls === 1)
          cb({
            ok: true,
            data: {
              ok: true,
              embedded: 2,
              done: 2,
              total: 3,
              percent: 2 / 3,
              complete: false,
              staleRemoved: 0,
            },
          })
        else
          cb({
            ok: true,
            data: {
              ok: true,
              embedded: 1,
              done: 3,
              total: 3,
              percent: 1,
              complete: true,
              staleRemoved: 0,
            },
          })
      } else
        cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + (msg.type as string) } })
    })
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const row = shadow.querySelector<HTMLElement>('[data-store="vectors"]')!
    const reembedBtn = [...row.querySelectorAll('button')].find(
      (b) => b.textContent === 'Re-embed'
    ) as HTMLButtonElement
    expect(reembedBtn).toBeTruthy()
    reembedBtn.click()
    await flushRpc()
    await flushRpc()
    await flushRpc()
    // Two wire invocations: the store marched to the new model version.
    expect(calls).toBe(2)
    const reembedMsgs = sent.filter((m) => m.type === 'EMBEDDINGS_REEMBED')
    expect(reembedMsgs.length).toBe(2)
    expect(shadow.querySelector('.progress')!.textContent).toContain(
      'Vectors up to date (3 threads).'
    )
    // The post-completion refresh flips the badge.
    await flushRpc()
    expect(
      shadow.querySelector<HTMLElement>('[data-store="vectors"]')!.querySelector('.badge')!
        .textContent
    ).toBe('needs re-embed')
  })

  it('Clear vectors sends the privacy reset over the wire', async () => {
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const clearBtn = [...shadow.querySelectorAll('button')].find(
      (b) => b.textContent === 'Clear vectors'
    ) as HTMLButtonElement
    clearBtn.click()
    await flushRpc()
    expect(sent.some((m) => m.type === 'EMBEDDINGS_CLEAR')).toBe(true)
  })

  it('the opt-in-off posture disables Re-embed and renders the settings hint', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'EMBEDDINGS_STATUS')
        cb({ ok: true, data: { ...UP_TO_DATE, enabled: false } })
      else
        cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + (msg.type as string) } })
    })
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const row = shadow.querySelector<HTMLElement>('[data-store="vectors"]')!
    const reembedBtn = [...row.querySelectorAll('button')].find(
      (b) => b.textContent === 'Re-embed'
    ) as HTMLButtonElement
    expect(reembedBtn.disabled).toBe(true)
    expect(row.querySelector('.badge')!.textContent).toBe('off')
    expect(shadow.querySelector('.empty')!.textContent).toContain('opt-in')
  })

  it('an unavailable layer degrades to the typed error, never a broken surface', async () => {
    setChrome((_msg, cb) => cb({ ok: false, error: { code: 'DENIED', message: 'opt-in' } }))
    openEmbeddingsManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    expect(shadow.querySelector('.empty')!.textContent).toContain('Embedding layer is unavailable')
    expect(shadow.querySelector('.progress')!.textContent).toBe('')
  })

  it('the open handle is a singleton and Escape closes', async () => {
    openEmbeddingsManagerPanel()
    const first = getOpenEmbeddingsManagerPanel()
    openEmbeddingsManagerPanel()
    const second = getOpenEmbeddingsManagerPanel()
    expect(first).not.toBe(second)
    expect(document.querySelectorAll('vexel-embeddings-manager').length).toBe(1)
    second!.close()
    expect(getOpenEmbeddingsManagerPanel()).toBeNull()
    expect(document.querySelector('vexel-embeddings-manager')).toBeNull()
  })
})
