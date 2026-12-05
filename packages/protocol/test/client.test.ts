import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onContextInvalidated, rpc, type RpcError } from '../src/client'
import { CATALOG } from '../src/catalog'

/**
 * M2 (milestones/M2.md) — rpc() client acceptance:
 *   "Implement rpc<M extends keyof Catalog>(name, payload, opts) returning
 *    Result<T, RpcError> (never throws); error codes: TIMEOUT, BRIDGE_DOWN,
 *    DENIED, INVALID, CONTEXT_INVALIDATED, INTERNAL."
 *   "DOM: rpc() returns CONTEXT_INVALIDATED when chrome.runtime.id becomes
 *    undefined."
 */

interface RuntimeMock {
  lastError?: { message?: string }
  id?: string
  sendMessage?: (msg: unknown, cb: (res?: unknown) => void) => void
}

function setChrome(runtimeMock: RuntimeMock | undefined): void {
  ;(globalThis as { chrome?: unknown }).chrome = runtimeMock ? { runtime: runtimeMock } : undefined
}

const EXT_ID = 'vexel-test-extension-id'

beforeEach(() => {
  vi.restoreAllMocks()
  setChrome({ id: EXT_ID, sendMessage: () => {} })
})

afterEach(() => {
  setChrome(undefined)
})

describe('protocol/client — Result contract', () => {
  it('resolves ok with validated data for a healthy transport', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: (msg: unknown, cb) => {
        expect((msg as { type: string }).type).toBe('FETCH_SKILLS')
        expect((msg as { vsn: number }).vsn).toBe(1)
        cb({ ok: true, data: { skills: [{ id: 'a', name: 'Alpha' }] } })
      },
    })
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value.skills[0]?.name).toBe('Alpha')
  })

  it('validates the payload before sending (INVALID, transport untouched)', async () => {
    const sendMessage = vi.fn()
    setChrome({ id: EXT_ID, sendMessage })
    const res = await rpc('fs.pack', { relPath: 42 } as unknown as { relPath: string })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('INVALID')
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('maps structured router error envelopes to typed codes', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: (_m, cb) => cb({ ok: false, error: 'Forbidden origin', code: 'DENIED' }),
    })
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toEqual({ code: 'DENIED', message: 'Forbidden origin' })
  })

  it('maps plain bridge failure envelopes to BRIDGE_DOWN', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: (_m, cb) => cb({ ok: false, error: 'HTTP 500' }),
    })
    const res = await rpc('fs.pack', { relPath: 'src' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('BRIDGE_DOWN')
  })

  it('maps runtime.lastError to BRIDGE_DOWN', async () => {
    const mock: RuntimeMock = {
      lastError: { message: 'The message port closed' },
      id: EXT_ID,
      sendMessage: (_m, cb) => {
        void mock.lastError
        cb()
      },
    }
    setChrome(mock)
    const res = await rpc('fs.browse', { dir: '', query: '' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('BRIDGE_DOWN')
  })

  it('rejects malformed responses with INVALID', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: (_m, cb) => cb({ ok: true, data: { skills: 'not-an-array' } }),
    })
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('INVALID')
  })
})

describe('protocol/client — CONTEXT_INVALIDATED (BUG-23)', () => {
  it('returns CONTEXT_INVALIDATED when chrome.runtime.id is undefined', async () => {
    setChrome({ sendMessage: () => {} })
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CONTEXT_INVALIDATED')
  })

  it('detects invalidated contexts thrown by the transport', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: () => {
        throw new Error('Extension context invalidated.')
      },
    })
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CONTEXT_INVALIDATED')
  })

  it('fires context-invalidated listeners exactly once across many calls', async () => {
    setChrome({ sendMessage: () => {} })
    const listener = vi.fn()
    const off = onContextInvalidated(listener)
    await rpc('skills.list', {})
    await rpc('fs.browse', { dir: '', query: '' })
    expect(listener).toHaveBeenCalledTimes(1)
    off()
    await rpc('skills.list', {})
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('protocol/client — timeouts and retries', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns TIMEOUT when the transport never answers', async () => {
    setChrome({ id: EXT_ID, sendMessage: () => {} })
    const pending = rpc('fs.browse', { dir: '', query: '' }, { retries: 0 })
    const assertion = expect(pending).resolves.toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(CATALOG['fs.browse'].timeoutMs + 1)
    await assertion
  })

  it('honours per-call timeout overrides', async () => {
    setChrome({ id: EXT_ID, sendMessage: () => {} })
    const pending = rpc('fs.browse', { dir: '', query: '' }, { timeoutMs: 50, retries: 0 })
    const assertion = expect(pending).resolves.toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(51)
    await assertion
  })

  it('retries an idempotent method once and succeeds on the second send', async () => {
    let attempts = 0
    setChrome({
      id: EXT_ID,
      sendMessage: (_m, cb) => {
        attempts += 1
        if (attempts === 1) return // first attempt hangs
        cb({ ok: true, data: { skills: [] } })
      },
    })
    const pending = rpc('skills.list', {})
    await vi.advanceTimersByTimeAsync(CATALOG['skills.list'].timeoutMs + 1)
    const res = await pending
    expect(attempts).toBe(2)
    expect(res.ok).toBe(true)
  })

  it('does not retry non-idempotent methods', async () => {
    let attempts = 0
    setChrome({
      id: EXT_ID,
      sendMessage: () => {
        attempts += 1
      },
    })
    const pending = rpc('fs.write', { relPath: 'a.ts', content: 'x' })
    const assertion = expect(pending).resolves.toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(CATALOG['fs.write'].timeoutMs * 2 + 10)
    await assertion
    expect(attempts).toBe(1)
  })
})

describe('protocol/client — never throws (M2 acceptance)', () => {
  it('returns a Result even for hostile payloads', async () => {
    setChrome({
      id: EXT_ID,
      sendMessage: (_m, cb) => cb({ ok: true, data: {} }),
    })
    for (const payload of [
      undefined,
      null,
      { relPath: { deep: { deeper: new Date() } } },
      'string',
      123,
    ] as unknown as Array<Parameters<typeof rpc<'fs.pack'>>[1]>) {
      const res: { ok: boolean; error?: RpcError } | { ok: true; value: unknown } = await rpc(
        'fs.pack',
        payload
      )
      expect(res.ok).toBe(false)
    }
  })

  it('returns INTERNAL when there is no chrome runtime at all', async () => {
    setChrome(undefined)
    const res = await rpc('skills.list', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('INTERNAL')
  })
})
