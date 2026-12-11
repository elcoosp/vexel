/**
 * M66 host-side session over the M65 envelope grammar
 * (docs/companion-protocol.md §Handshake, §Request/Response, §Streaming,
 * §Cancellation, §Failure semantics).
 *
 * The client session ships in @vexel/protocol (M65); this suite pins the
 * half M66 owns: hello → ready/reject with the min-minor downgrade rule,
 * the per-request capability gate, BridgeError → typed res.err mapping,
 * byte streaming in CHUNK_SIZE frames, and cancel-driven request abortion
 * — fail-closed on malformed envelopes.
 */
import { describe, expect, it } from 'vitest'
import { createCompanionSession, type CompanionCapability } from '@vexel/protocol'
import { serveCompanionSession, StreamedBytes } from '../src/host-session.ts'
import { wiredPair } from './helpers.ts'

const ALL_CAPS: CompanionCapability[] = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'mcp']

interface Harness {
  client: ReturnType<typeof createClient>
  hostDone: Promise<void>
}
type ClientHandle = ReturnType<typeof createCompanionSession>['session']

function createClient(transport: ReturnType<typeof wiredPair>[0]): ClientHandle {
  return createCompanionSession(transport, { caps: [...ALL_CAPS] }).session
}

function harness(
  services: Parameters<typeof serveCompanionSession>[1]['services'],
  hostOpts = {}
): Harness {
  const [clientSide, hostSide] = wiredPair()
  const hostDone = serveCompanionSession(hostSide, {
    caps: [...ALL_CAPS],
    capabilityFor: () => null,
    services,
    ...hostOpts,
  })
  return { client: createClient(clientSide), hostDone }
}

describe('M66 host handshake', () => {
  it('answers ready with the min(client, host) minor and the capability intersection', async () => {
    const { client } = harness({ 'health.ping': { call: async () => ({ ok: true }) } })
    const ready = await client.ready
    expect(ready.ok).toBe(true)
    if (!ready.ok) return
    // M70: the protocol minor is 1 (the event envelope addition); a default
    // client and host negotiate min(1, 1).
    expect(ready.value.proto).toEqual({ major: 1, minor: 1 })
    expect([...ready.value.caps]).toEqual([...ALL_CAPS])
    client.close()
  })

  it('rejects a major mismatch with reject{version} and closes the session', async () => {
    const [clientSide, hostSide] = wiredPair()
    const done = serveCompanionSession(hostSide, {
      caps: [...ALL_CAPS],
      capabilityFor: () => null,
      services: {},
    })
    const client = createCompanionSession(clientSide, {
      caps: [...ALL_CAPS],
      proto: { major: 2, minor: 0 },
    }).session
    const ready = await client.ready
    expect(ready.ok).toBe(false)
    if (ready.ok) return
    expect(ready.error.code).toBe('VERSION')
    await done
  })

  it('rejects a client below the host supported minor floor', async () => {
    const [clientSide, hostSide] = wiredPair()
    const done = serveCompanionSession(hostSide, {
      caps: [...ALL_CAPS],
      minSupportedMinor: 1,
      capabilityFor: () => null,
      services: {},
    })
    // A v1.0 client (below the M70 event floor) is refused.
    const client = createCompanionSession(clientSide, {
      caps: [...ALL_CAPS],
      proto: { major: 1, minor: 0 },
    }).session
    const ready = await client.ready
    expect(ready.ok).toBe(false)
    if (ready.ok) return
    expect(ready.error.code).toBe('VERSION')
    await done
  })

  it('downgrades to the client minor when the host speaks newer', async () => {
    const [clientSide, hostSide] = wiredPair()
    const done = serveCompanionSession(hostSide, {
      proto: { major: 1, minor: 3 },
      caps: [...ALL_CAPS],
      capabilityFor: () => null,
      services: {},
    })
    const client = createCompanionSession(clientSide, { caps: [...ALL_CAPS] }).session
    const ready = await client.ready
    expect(ready.ok).toBe(true)
    if (!ready.ok) return
    expect(ready.value.proto).toEqual({ major: 1, minor: 1 })
    client.close()
    await done
  })
})

describe('M66 request dispatch', () => {
  it('answers req with res.ok carrying the service value', async () => {
    const { client } = harness({
      'health.ping': { call: async () => ({ ok: true, version: 'test' }) },
    })
    await client.ready
    const res = await client.request('health.ping')
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value).toEqual({ ok: true, version: 'test' })
    client.close()
  })

  it('gates a method whose capability was not negotiated with CAPABILITY', async () => {
    const [clientSide, hostSide] = wiredPair()
    const done = serveCompanionSession(hostSide, {
      caps: ['fs.read'],
      capabilityFor: (method) => (method === 'fs.write' ? 'fs.write' : null),
      services: {},
    })
    const client = createCompanionSession(clientSide, { caps: ['fs.read'] }).session
    await client.ready
    const res = await client.request('fs.write')
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.message).toContain('CAPABILITY')
    client.close()
    await done
  })

  it('maps an unknown method to res.err with the stable E_INVALID code', async () => {
    const { hostDone, client } = harness({})
    await client.ready
    const res = await client.request('no.such.method')
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.message).toContain('E_INVALID')
    expect(res.error.message).toContain('unknown method')
    client.close()
    await hostDone
  })

  it('reports a throwing service as E_INTERNAL and keeps serving', async () => {
    const { client } = harness({
      'fault.bomb': {
        call: async () => {
          throw new Error('boom — service crashed')
        },
      },
      'health.ping': { call: async () => ({ ok: true }) },
    })
    await client.ready
    const failed = await client.request('fault.bomb')
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error.message).toContain('E_INTERNAL')
    const after = await client.request('health.ping')
    expect(after.ok).toBe(true)
    client.close()
  })
})

describe('M66 cancellation + streaming', () => {
  it('aborts the service call on cancel and emits no res for the id', async () => {
    let aborted: AbortSignal | undefined
    const { client } = harness({
      'slow.block': {
        call: (req) =>
          new Promise((_resolve, reject) => {
            aborted = req.signal
            req.signal.addEventListener('abort', () =>
              reject(new Error('aborted — caller went away'))
            )
          }),
      },
    })
    await client.ready
    const pending = client.request('slow.block', {}, { timeoutMs: 5_000 })
    // Give the request a moment to reach the service, then cancel it.
    await new Promise((r) => setTimeout(r, 50))
    const ids = [...client.pendingIds()]
    expect(ids.length).toBe(1)
    client.cancel(ids[0]!, 'test-cancel')
    const res = await pending
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CANCELLED')
    expect(aborted?.aborted).toBe(true)
    client.close()
  })

  it('streams a byte answer in CHUNK_SIZE frames and assembles byte-exact', async () => {
    const payload = new Uint8Array(700 * 1024)
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251
    const { client } = harness({
      'bytes.dump': { call: async () => new StreamedBytes(payload) },
    })
    await client.ready
    const res = await client.requestBytes('bytes.dump')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value.byteLength).toBe(payload.byteLength)
    expect(Buffer.from(res.value).equals(Buffer.from(payload))).toBe(true)
    client.close()
  })
})
