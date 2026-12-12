import { describe, expect, it } from 'vitest'

import {
  CHUNK_SIZE,
  COMPANION_CAPABILITIES,
  COMPANION_PROTO,
  CompanionProtocolError,
  FrameDecoder,
  MAX_FRAME_BYTES,
  createCompanionSession,
  encodeFrame,
  validateEnvelope,
  type CompanionCapability,
  type CompanionTransport,
} from '../src/companion'

/**
 * M65 (milestones/M65.md) — companion transport prototype acceptance:
 *   "Prototype passes echo, 5 MB chunked transfer and cancellation."
 * The same contract is pinned against a real stdio process in
 * `packages/protocol/test/companion-stub-host.test.ts`; this suite pins the
 * framing, negotiation and versioning rules of `docs/companion-protocol.md`
 * over the in-memory transport.
 */

interface Wired {
  a: CompanionTransport
  b: CompanionTransport
}

/** Two transports wired peer-to-peer over an in-memory channel. */
function wiredPair(): Wired {
  const aListeners = new Set<(bytes: Uint8Array) => void>()
  const bListeners = new Set<(bytes: Uint8Array) => void>()
  const closeCbs = new Set<() => void>()
  let channelClosed = false

  const notifyClose = (): void => {
    if (channelClosed) return
    channelClosed = true
    queueMicrotask(() => {
      for (const fn of Array.from(closeCbs)) fn()
    })
  }

  const makeTransport = (
    ownListeners: Set<(bytes: Uint8Array) => void>,
    peerListeners: Set<(bytes: Uint8Array) => void>
  ): CompanionTransport => ({
    send(bytes) {
      if (channelClosed) throw new CompanionProtocolError('CLOSED', 'transport closed')
      const copy = new Uint8Array(bytes)
      queueMicrotask(() => {
        if (channelClosed) return
        for (const fn of Array.from(peerListeners)) fn(copy)
      })
    },
    onData(cb) {
      ownListeners.add(cb)
      return () => ownListeners.delete(cb)
    },
    onClose(cb) {
      closeCbs.add(cb)
      return () => closeCbs.delete(cb)
    },
    close: notifyClose,
  })

  const a = makeTransport(aListeners, bListeners)
  const b = makeTransport(bListeners, aListeners)
  return { a, b }
}

/** A minimal in-memory companion peer that answers according to the spec. */
function stubPeer(transport: CompanionTransport, opts: { caps?: CompanionCapability[] } = {}) {
  const decoder = new FrameDecoder()
  const provided = opts.caps ?? [...COMPANION_CAPABILITIES]
  const cancellations: string[] = []
  const unsub = transport.onData((bytes) => {
    for (const payload of decoder.push(bytes)) {
      const env = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>
      if (env.type === 'hello') {
        transport.send(
          encodeFrame(
            new TextEncoder().encode(
              JSON.stringify({ type: 'ready', proto: COMPANION_PROTO, caps: provided })
            )
          )
        )
      } else if (env.type === 'req') {
        transport.send(
          encodeFrame(
            new TextEncoder().encode(
              JSON.stringify({ type: 'res', id: env.id, ok: true, value: env.params })
            )
          )
        )
      } else if (env.type === 'cancel') {
        cancellations.push(String(env.id))
      }
    }
  })
  return { cancellations, unsubscribe: unsub }
}

describe('companion framing (docs/companion-protocol.md §Framing)', () => {
  it('round-trips payloads through byte-split transport chunks', () => {
    const payload = new TextEncoder().encode('{"type":"req","id":"1","method":"echo"}')
    const framed = encodeFrame(payload)
    const decoder = new FrameDecoder()
    const out: Uint8Array[] = []
    for (const byte of framed) out.push(...decoder.push(new Uint8Array([byte])))
    expect(out).toHaveLength(1)
    expect(new TextDecoder().decode(out[0]!)).toBe(new TextDecoder().decode(payload))
  })

  it('coalesces two frames delivered in one transport chunk', () => {
    const decoder = new FrameDecoder()
    const f1 = encodeFrame(new TextEncoder().encode('a'))
    const f2 = encodeFrame(new TextEncoder().encode('b'))
    const merged = new Uint8Array(f1.length + f2.length)
    merged.set(f1, 0)
    merged.set(f2, f1.length)
    expect(decoder.push(merged)).toHaveLength(2)
  })

  it('rejects frames declaring more than the 1 MiB native-messaging cap', () => {
    const decoder = new FrameDecoder()
    const header = new Uint8Array(4)
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES + 1, true)
    expect(() => decoder.push(header)).toThrow(CompanionProtocolError)
    // The decoder is poisoned after the hostile header: every later push throws.
    expect(() => decoder.push(new Uint8Array(8))).toThrow(CompanionProtocolError)
  })
})

describe('companion negotiation (docs/companion-protocol.md §Versioning, §Capabilities)', () => {
  it('negotiates the lower minor within one major and intersects capabilities', async () => {
    const { a, b } = wiredPair()
    stubPeer(b, { caps: ['fs.read', 'fs.write'] })
    const { session } = createCompanionSession(a, { caps: ['fs.read', 'fs.write', 'exec'] })
    const ready = await session.ready
    expect(ready.ok).toBe(true)
    if (ready.ok) {
      expect(ready.value.proto).toEqual(COMPANION_PROTO)
      expect([...ready.value.caps].sort()).toEqual(['fs.read', 'fs.write'])
    }
    session.close()
  })

  // M69 (milestones/M69.md): "Handshake returns {protocol, capabilities,
  // minExtension}; extension shows actionable messages." The ready frame
  // MAY advertise the minimum supported client minor; a session surfaces
  // it on the Negotiation so the extension can render the specific fix.
  it('surfaces an advertised minExtension on the negotiation', async () => {
    const { a, b } = wiredPair()
    b.onData(() => {
      b.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({
              type: 'ready',
              proto: { major: 1, minor: 1 },
              caps: ['fs.read'],
              minExtension: 1,
            })
          )
        )
      )
    })
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const ready = await session.ready
    expect(ready.ok).toBe(true)
    if (ready.ok) expect(ready.value.minExtension).toBe(1)
    session.close()
  })

  it('keeps negotiating with a legacy ready frame without minExtension', async () => {
    const { a, b } = wiredPair()
    b.onData(() => {
      b.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({ type: 'ready', proto: { major: 1, minor: 1 }, caps: ['fs.read'] })
          )
        )
      )
    })
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const ready = await session.ready
    expect(ready.ok).toBe(true)
    if (ready.ok) expect(ready.value.minExtension).toBeUndefined()
    session.close()
  })

  it('refuses a ready frame whose minExtension is not a number', () => {
    const bad = JSON.parse(
      JSON.stringify({ type: 'ready', proto: { major: 1, minor: 1 }, caps: [] })
    ) as Record<string, unknown>
    bad['minExtension'] = '1'
    const result = validateEnvelope(bad)
    expect(result.ok).toBe(false)
  })

  it('refuses a major-version mismatch with a typed VERSION error', async () => {
    const { a, b } = wiredPair()
    b.onData(() => {
      b.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({ type: 'ready', proto: { major: 99, minor: 0 }, caps: [] })
          )
        )
      )
    })
    const { session } = createCompanionSession(a, { caps: [] })
    const ready = await session.ready
    expect(ready.ok).toBe(false)
    if (!ready.ok) expect(ready.error.code).toBe('VERSION')
    session.close()
  })

  it('refuses a downgrade below the client minimum minor', async () => {
    const { a, b } = wiredPair()
    b.onData(() => {
      b.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({ type: 'ready', proto: { major: 1, minor: 0 }, caps: ['fs.read'] })
          )
        )
      )
    })
    const { session } = createCompanionSession(a, { caps: ['fs.read'], minMinor: 2 })
    const ready = await session.ready
    expect(ready.ok).toBe(false)
    if (!ready.ok) expect(ready.error.code).toBe('VERSION')
    session.close()
  })

  it('refuses a peer reject frame with the peer-provided reason', async () => {
    const { a, b } = wiredPair()
    b.onData(() => {
      b.send(
        encodeFrame(
          new TextEncoder().encode(JSON.stringify({ type: 'reject', reason: 'capability' }))
        )
      )
    })
    const { session } = createCompanionSession(a, { caps: ['mcp'] })
    const ready = await session.ready
    expect(ready.ok).toBe(false)
    if (!ready.ok) expect(ready.error.code).toBe('CAPABILITY')
    session.close()
  })
})

describe('companion session (docs/companion-protocol.md §Request/Response, §Streaming, §Cancellation)', () => {
  it('passes echo over the in-memory transport', async () => {
    const { a, b } = wiredPair()
    stubPeer(b)
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const res = await session.request('echo', { hello: 'world' })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value).toEqual({ hello: 'world' })
    session.close()
  })

  it('times out the handshake with the typed TIMEOUT error when no peer answers', async () => {
    const { a } = wiredPair()
    const { session } = createCompanionSession(a, { caps: [], handshakeTimeoutMs: 10 })
    const ready = await session.ready
    expect(ready.ok).toBe(false)
    if (!ready.ok) expect(ready.error.code).toBe('TIMEOUT')
    session.close()
  })

  it('queues requests issued before the handshake completes', async () => {
    const { a, b } = wiredPair()
    stubPeer(b)
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const res = await session.request('echo', 41)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value).toBe(41)
    session.close()
  })

  it('reassembles a 5 MB chunked transfer byte-exactly (M65 acceptance)', async () => {
    const { a, b } = wiredPair()
    const total = 5 * 1024 * 1024
    b.onData((bytes) => {
      for (const payload of new FrameDecoder().push(bytes)) {
        const env = JSON.parse(new TextDecoder().decode(payload)) as { type: string; id?: string }
        if (env.type === 'hello') {
          b.send(
            encodeFrame(
              new TextEncoder().encode(
                JSON.stringify({ type: 'ready', proto: COMPANION_PROTO, caps: ['fs.read'] })
              )
            )
          )
        } else if (env.type === 'req' && env.id) {
          const id = env.id
          const chunks = Math.ceil(total / CHUNK_SIZE)
          let seq = 0
          const sendNext = (): void => {
            if (seq >= chunks) {
              b.send(
                encodeFrame(
                  new TextEncoder().encode(
                    JSON.stringify({ type: 'stream-end', id, totalBytes: total })
                  )
                )
              )
              return
            }
            const size = Math.min(CHUNK_SIZE, total - seq * CHUNK_SIZE)
            const data = new Uint8Array(size).fill(seq % 251)
            b.send(
              encodeFrame(
                new TextEncoder().encode(
                  JSON.stringify({ type: 'stream', id, seq, data: uint8ToBase64(data) })
                )
              )
            )
            seq++
            queueMicrotask(sendNext)
          }
          sendNext()
        }
      }
    })
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const res = await session.requestBytes('fs.read', { path: 'big.bin' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.byteLength).toBe(total)
      let mismatch = -1
      for (let seq = 0; seq * CHUNK_SIZE < total && mismatch === -1; seq++) {
        const start = seq * CHUNK_SIZE
        const size = Math.min(CHUNK_SIZE, total - start)
        for (let i = 0; i < size; i++) {
          if (res.value[start + i] !== seq % 251) {
            mismatch = start + i
            break
          }
        }
      }
      expect(mismatch).toBe(-1)
    }
    session.close()
  })

  it('fails a chunked transfer with a gap in the sequence numbers', async () => {
    const { a, b } = wiredPair()
    b.onData((bytes) => {
      for (const payload of new FrameDecoder().push(bytes)) {
        const env = JSON.parse(new TextDecoder().decode(payload)) as { type: string; id?: string }
        if (env.type === 'hello') {
          b.send(
            encodeFrame(
              new TextEncoder().encode(
                JSON.stringify({ type: 'ready', proto: COMPANION_PROTO, caps: ['fs.read'] })
              )
            )
          )
        } else if (env.type === 'req' && env.id) {
          const id = env.id
          // seq 0 then seq 2 — the gap must fail the transfer, not hang it.
          for (const seq of [0, 2]) {
            b.send(
              encodeFrame(
                new TextEncoder().encode(
                  JSON.stringify({
                    type: 'stream',
                    id,
                    seq,
                    data: uint8ToBase64(new Uint8Array(4)),
                  })
                )
              )
            )
          }
          b.send(
            encodeFrame(
              new TextEncoder().encode(JSON.stringify({ type: 'stream-end', id, totalBytes: 8 }))
            )
          )
        }
      }
    })
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    const res = await session.requestBytes('fs.read', {})
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CHUNKS')
    session.close()
  })

  it('rejects a cancelled request locally, notifies the peer and ignores late frames', async () => {
    const { a, b } = wiredPair()
    const peer = stubPeer(b)
    // Slow peer: delay every response past the cancel window.
    const originalSend = b.send.bind(b)
    b.send = (bytes) => {
      setTimeout(() => originalSend(bytes), 30)
    }
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    await session.ready
    const pending = session.request('echo', 'slow')
    const id = [...session.pendingIds()][0]!
    session.cancel(id, 'user')
    const res = await pending
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CANCELLED')
    // The cancel frame reached the peer (flushed after the async queue).
    await new Promise((r) => setTimeout(r, 10))
    expect(peer.cancellations).toContain(id)
    // The late response must not resolve anything nor throw.
    await new Promise((r) => setTimeout(r, 60))
    session.close()
  })

  it('fails all pending requests with CLOSED when the transport closes', async () => {
    const { a, b } = wiredPair()
    stubPeer(b)
    const { session } = createCompanionSession(a, { caps: ['fs.read'] })
    await session.ready
    const pending = session.request('echo', 1)
    b.close()
    const res = await pending
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CLOSED')
  })
})

describe('companion envelope validation (docs/companion-protocol.md §Envelope)', () => {
  it('accepts every documented envelope shape and rejects foreign types', () => {
    expect(
      validateEnvelope({ type: 'hello', proto: { major: 1, minor: 0 }, caps: ['fs.read'] }).ok
    ).toBe(true)
    expect(validateEnvelope({ type: 'req', id: 'a', method: 'echo', params: {} }).ok).toBe(true)
    expect(validateEnvelope({ type: 'res', id: 'a', ok: true, value: null }).ok).toBe(true)
    expect(
      validateEnvelope({
        type: 'res',
        id: 'a',
        ok: false,
        error: { code: 'INTERNAL', message: 'x' },
      }).ok
    ).toBe(true)
    expect(validateEnvelope({ type: 'stream', id: 'a', seq: 0, data: 'AAAA' }).ok).toBe(true)
    expect(validateEnvelope({ type: 'stream-end', id: 'a', totalBytes: 4 }).ok).toBe(true)
    expect(validateEnvelope({ type: 'cancel', id: 'a' }).ok).toBe(true)
    expect(validateEnvelope({ type: 'totally-new' }).ok).toBe(false)
    expect(validateEnvelope({ type: 'req', id: 'a' }).ok).toBe(false)
  })
})

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}
