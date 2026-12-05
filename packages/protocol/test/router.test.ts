import { describe, expect, it, vi } from 'vitest'

import { CATALOG } from '../src/catalog'
import { createMessageRouter, type ProtocolSender } from '../src/router'

/**
 * M2 (milestones/M2.md) — background router acceptance:
 *   "Background router: verify sender.id === chrome.runtime.id, verify
 *    sender.tab?.url matches the supported origin list, validate payload,
 *    enforce per-method payload size caps, route to handler."
 *   "Fuzzed invalid payloads (10k random) never reach handlers and never throw."
 */

const EXT_ID = 'vexel-test-extension-id'

function makeRouter(overrides?: Partial<Record<string, (payload: unknown) => unknown>>) {
  const calls: string[] = []
  const handlers: Record<string, (payload: unknown) => unknown> = {
    'fs.pack': (payload) => {
      calls.push('fs.pack')
      return { ok: true, fileCount: 1, ...(payload as object) }
    },
    'skills.list': () => {
      calls.push('skills.list')
      return { skills: [{ id: 'a', name: 'Alpha' }] }
    },
    'bridge.health': () => ({ ok: true, version: 1, capabilities: ['fs.read'] }),
    'format.code': () => {
      calls.push('format.code')
      throw new Error('formatter exploded')
    },
    ...overrides,
  }
  return { calls, router: createMessageRouter(handlers, { extensionId: EXT_ID }) }
}

const POPUP_SENDER: ProtocolSender = { id: EXT_ID }
const TAB_SENDER: ProtocolSender = {
  id: EXT_ID,
  tab: { url: 'https://www.google.com/search?udm=50' },
}
const FOREIGN_TAB: ProtocolSender = {
  id: EXT_ID,
  tab: { url: 'https://evil.example.com/search?udm=50' },
}

function send(
  router: ReturnType<typeof createMessageRouter>,
  message: unknown,
  sender: ProtocolSender
): Promise<unknown> {
  return new Promise((resolve) => {
    const async = router(message, sender, (res) => resolve(res))
    if (!async) resolve(undefined)
  })
}

describe('protocol/router — sender verification (SEC-13)', () => {
  it('rejects foreign extension ids with DENIED', async () => {
    const { router } = makeRouter()
    const res = (await send(router, { type: 'SKILLS_LIST_V2' }, { id: 'other-extension' })) as {
      ok: boolean
      code?: string
    }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('DENIED')
  })

  it('rejects tab senders outside the supported origin list with DENIED', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { type: 'FETCH_SKILLS' }, FOREIGN_TAB)) as { ok: boolean }
    expect(res.ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('accepts tab senders on the supported origins', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { type: 'FETCH_SKILLS' }, TAB_SENDER)) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(calls).toEqual(['skills.list'])
  })

  it('accepts extension-page senders (no tab URL to check)', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { type: 'FETCH_SKILLS' }, POPUP_SENDER)) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(calls).toEqual(['skills.list'])
  })
})

describe('protocol/router — payload validation and caps (PAT-05)', () => {
  it('routes known wire types to their handler with a versioned envelope', async () => {
    const { router } = makeRouter()
    const res = (await send(
      router,
      { vsn: 1, type: 'PACK_FOLDER', relPath: 'src' },
      POPUP_SENDER
    )) as { ok: boolean; vsn: number; data: { ok: boolean; relPath?: string } }
    expect(res.ok).toBe(true)
    expect(res.vsn).toBe(1)
    expect(res.data.relPath).toBe('src')
  })

  it('rejects unknown message types with INVALID and never calls a handler', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { type: 'TOTALLY_NEW' }, POPUP_SENDER)) as { ok: boolean }
    expect(res.ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('rejects messages from a newer protocol version with INVALID', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { vsn: 99, type: 'FETCH_SKILLS' }, POPUP_SENDER)) as {
      ok: boolean
      code?: string
    }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('INVALID')
    expect(calls).toEqual([])
  })

  it('rejects payloads failing the method schema before the handler runs', async () => {
    const { calls, router } = makeRouter()
    const res = (await send(router, { type: 'PACK_FOLDER', relPath: 42 }, POPUP_SENDER)) as {
      ok: boolean
      code?: string
    }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('INVALID')
    expect(calls).toEqual([])
  })

  it('enforces per-method payload size caps', async () => {
    const { calls, router } = makeRouter()
    const big = 'x'.repeat(CATALOG['fs.pack'].maxBytes + 10)
    const res = (await send(router, { type: 'PACK_FOLDER', relPath: big }, POPUP_SENDER)) as {
      ok: boolean
      code?: string
    }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('INVALID')
    expect(calls).toEqual([])
  })

  it('answers unregistered catalogue methods with INTERNAL (handler-deferred ones)', async () => {
    const { router } = makeRouter()
    const res = (await send(router, { type: 'VEXEL_SETTINGS_GET' }, POPUP_SENDER)) as {
      ok: boolean
      code?: string
    }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('INTERNAL')
  })

  it('turns handler throws into an INTERNAL envelope instead of crashing', async () => {
    const { router } = makeRouter()
    const res = (await send(
      router,
      { type: 'FORMAT_CODE', code: 'x', lang: 'py' },
      POPUP_SENDER
    )) as { ok: boolean; error: string }
    expect(res.ok).toBe(false)
    expect(res.error).toContain('formatter exploded')
  })

  it('returns true for async handling and false for messages it does not answer', () => {
    const { router } = makeRouter()
    expect(router({ type: 'FETCH_SKILLS' }, POPUP_SENDER, () => {})).toBe(true)
    expect(router('garbage', POPUP_SENDER, () => {})).toBe(false)
    expect(router(null, POPUP_SENDER, () => {})).toBe(false)
    expect(router({ type: 'NOPE' }, POPUP_SENDER, () => {})).toBe(false)
  })

  it('never throws on hostile messages', async () => {
    const { router } = makeRouter()
    for (const msg of [
      null,
      42,
      'x',
      {},
      { type: 7 },
      { type: 'FETCH_SKILLS', skills: Symbol('x') },
      new Date(),
    ]) {
      await expect((async () => router(msg, POPUP_SENDER, () => {}))()).resolves.toBeDefined()
    }
  })
})

describe('protocol/router — fuzzed payloads never reach handlers (M2 acceptance)', () => {
  it('10k random payloads either validate or are rejected with INVALID', async () => {
    const calls: string[] = []
    const handlers: Record<string, (payload: unknown) => unknown> = {
      'fs.pack': () => {
        calls.push('fs.pack')
        return { ok: true }
      },
      'fs.browse': () => {
        calls.push('fs.browse')
        return { ok: true, entries: [] }
      },
    }
    const router = createMessageRouter(handlers, { extensionId: EXT_ID })
    let invalid = 0
    let accepted = 0
    for (let i = 0; i < 10000; i++) {
      const junk = {
        type: i % 2 === 0 ? 'PACK_FOLDER' : 'BROWSE_DIR',
        relPath: i % 3 === 0 ? i : i % 5 === 0 ? { nested: i } : 'src/file' + i,
        dir: i % 7 === 0 ? ['array'] : 'd' + i,
        query: i % 11 === 0 ? 12345 : 'q',
      }
      const res = (await send(router, junk, POPUP_SENDER)) as
        | { ok: true; data: unknown }
        | { ok: false; code?: string }
        | undefined
      if (res && res.ok) accepted += 1
      else {
        invalid += 1
        if (res) expect(res.code ?? 'UNKNOWN').toBe('INVALID')
      }
      expect(calls.length).toBe(accepted)
    }
    expect(invalid + accepted).toBe(10000)
    expect(accepted).toBeGreaterThan(0)
    expect(invalid).toBeGreaterThan(0)
  })

  it('the fuzzed-but-valid payloads produce sane handler calls', async () => {
    const handler = vi.fn(() => ({ ok: true }))
    const router = createMessageRouter({ 'fs.pack': handler }, { extensionId: EXT_ID })
    await send(router, { type: 'PACK_FOLDER', relPath: 'docs' }, POPUP_SENDER)
    expect(handler).toHaveBeenCalledWith({ relPath: 'docs' })
  })
})
