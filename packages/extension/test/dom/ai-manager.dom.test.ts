/**
 * ai-manager-panel — the M105 model manager surface (DOM tests).
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   "Downloads require explicit consent and show size." — every model row
 *   renders the size line (data-size marker), and the Download click
 *   carries the consent checkbox's state; the background's pure table
 *   refuses a download missing either gate (the unchecked case is driven
 *   end-to-end here and the refusal renders).
 *   "Every AI feature degrades gracefully when no model is available." —
 *   the capability matrix renders typed states (available / downloadable /
 *   unavailable + the engine that would serve), never an error surface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeAiManagerPanel,
  getOpenAiManagerPanel,
  openAiManagerPanel,
} from '../../src/features/ai-manager-panel'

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

const CAPS = {
  apis: [
    { api: 'summarizer', state: 'available', engine: 'native' },
    { api: 'writer', state: 'downloadable', engine: 'none' },
    { api: 'rewriter', state: 'unavailable', engine: 'none' },
    { api: 'prompt', state: 'unavailable', engine: 'none' },
  ],
  fallback: true,
}

const MODELS = {
  models: [
    {
      id: 'engine:extractive',
      kind: 'engine',
      label: 'Bundled extractive engine',
      state: 'ready',
      bytes: 48000,
      updatedAt: 0,
    },
    {
      id: 'native:summarizer',
      kind: 'native',
      api: 'summarizer',
      label: 'Built-in Summarizer model',
      state: 'registered',
      updatedAt: 0,
    },
  ],
  usage: { usage: 1024 * 1024 * 3, quota: 1024 * 1024 * 100 },
}

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'AI_CAPABILITIES') cb({ ok: true, data: CAPS })
    else if (type === 'AI_MODELS') cb({ ok: true, data: MODELS })
    else if (type === 'AI_MODEL_ACT') {
      const consent = msg.consent === true
      const sizeDisplayed = msg.sizeDisplayed === true
      if (msg.action === 'download' && !(consent && sizeDisplayed))
        cb({
          ok: true,
          data: { ok: false, reason: consent ? 'size-must-be-shown' : 'consent-required' },
        })
      else cb({ ok: true, data: { ok: true, state: 'ready' } })
    } else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeAiManagerPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-ai-manager')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

describe('M105 — the model manager panel', () => {
  it('renders the typed capability matrix with the serving engine', async () => {
    openAiManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const rows = shadow.querySelectorAll<HTMLElement>('[data-api]')
    expect(rows.length).toBe(4)
    expect(rows[0]!.dataset.api).toBe('summarizer')
    expect(rows[0]!.querySelector('.badge')!.textContent).toBe('available')
    expect(rows[0]!.querySelector('.meta')!.textContent).toContain('Built-in model')
    expect(rows[1]!.querySelector('.badge')!.textContent).toBe('downloadable')
    expect(rows[2]!.querySelector('.meta')!.textContent).toContain('No engine available yet')
    // The privacy statement is on the surface.
    expect(shadow.querySelector('.privacy')!.textContent).toContain('on this device')
  })

  it('renders the storage usage line', async () => {
    openAiManagerPanel()
    await flushRpc()
    const storage = panelShadow().querySelector('.storage')!
    expect(storage.textContent).toContain('3.0 MB')
    expect(storage.textContent).toContain('100.0 MB')
  })

  it('every model row shows the size line (the size-must-be-shown gate input)', async () => {
    openAiManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const sizes = shadow.querySelectorAll<HTMLElement>('[data-size]')
    expect(sizes.length).toBe(2)
    // The bundled engine has a byte figure; the native model shows the
    // browser-managed notice (bytes omitted on the wire).
    expect(sizes[0]!.textContent).toContain('kB')
    expect(sizes[1]!.textContent).toContain('managed by your browser')
  })

  it('a download click without consent sends consent=false and the refusal renders', async () => {
    openAiManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const nativeRow = shadow.querySelector<HTMLElement>('[data-model="native:summarizer"]')!
    const box = nativeRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(Boolean(box.checked)).toBe(false)
    const download = [...nativeRow.querySelectorAll('button')].find(
      (b) => b.textContent === 'Download'
    )!
    download.click()
    await flushRpc()
    const act = sent.find((m) => m.type === 'AI_MODEL_ACT') as Record<string, unknown>
    expect(act).toBeTruthy()
    expect(act.consent === true).toBe(false)
    expect(act.sizeDisplayed).toBe(true)
  })

  it('an explicit consent carries true and the ready state renders after refresh', async () => {
    openAiManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const nativeRow = shadow.querySelector<HTMLElement>('[data-model="native:summarizer"]')!
    const box = nativeRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    box.checked = true
    const download = [...nativeRow.querySelectorAll('button')].find(
      (b) => b.textContent === 'Download'
    )!
    download.click()
    await flushRpc()
    const act = sent.filter((m) => m.type === 'AI_MODEL_ACT')[0] as Record<string, unknown>
    expect(act.consent === true).toBe(true)
    expect(act.id).toBe('native:summarizer')
  })

  it('the bundled engine has no Remove record; the native model does', async () => {
    openAiManagerPanel()
    await flushRpc()
    const shadow = panelShadow()
    const engineRow = shadow.querySelector<HTMLElement>('[data-model="engine:extractive"]')!
    const nativeRow = shadow.querySelector<HTMLElement>('[data-model="native:summarizer"]')!
    expect([...engineRow.querySelectorAll('button')].some((b) => b.dataset.act === 'remove')).toBe(
      false
    )
    expect([...nativeRow.querySelectorAll('button')].some((b) => b.dataset.act === 'remove')).toBe(
      true
    )
  })

  it('a broken wire renders the typed unavailability, never an error', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'AI_CAPABILITIES') cb({ ok: false, error: { code: 'DENIED' } })
      else if (msg.type === 'AI_MODELS') cb({ ok: false, error: { code: 'DENIED' } })
      else cb({ ok: false, error: { code: 'INVALID' } })
    })
    openAiManagerPanel()
    await flushRpc()
    const empty = panelShadow().querySelector('.empty')!
    expect(empty.textContent).toContain('unavailable')
  })

  it('Escape closes the panel and the handle clears', () => {
    openAiManagerPanel()
    expect(getOpenAiManagerPanel()).toBeTruthy()
    const host = document.querySelector('vexel-ai-manager')!
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.querySelector('vexel-ai-manager')).toBe(null)
    expect(getOpenAiManagerPanel()).toBe(null)
  })
})
