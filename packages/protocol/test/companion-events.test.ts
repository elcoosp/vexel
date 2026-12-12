/**
 * M70 (milestones/M70.md) — the `event` envelope and the `workspace`
 * capability (protocol half of "Event stream to extension").
 *
 * The M65 grammar gains one host→client envelope, `event {name, payload}`,
 * carrying `workspace.changed` batches. It is a minor-version addition
 * (COMPANION_PROTO 1.0 → 1.1): a v1.0 session never receives one (the host
 * gates emission on the negotiated minor + the negotiated `workspace`
 * capability), so an old client sees exactly what it saw before.
 */
import { describe, expect, it } from 'vitest'
import {
  COMPANION_CAPABILITIES,
  COMPANION_PROTO,
  createCompanionSession,
  encodeFrame,
  FrameDecoder,
  validateEnvelope,
  type CompanionTransport,
} from '../src/companion.ts'

function memoryPair(): [CompanionTransport, CompanionTransport] {
  const aListeners = new Set<(bytes: Uint8Array) => void>()
  const bListeners = new Set<(bytes: Uint8Array) => void>()
  const make = (
    own: Set<(bytes: Uint8Array) => void>,
    peer: Set<(bytes: Uint8Array) => void>
  ): CompanionTransport => ({
    send(bytes) {
      const copy = new Uint8Array(bytes)
      queueMicrotask(() => {
        for (const fn of Array.from(peer)) fn(copy)
      })
    },
    onData(cb) {
      own.add(cb)
      return () => own.delete(cb)
    },
    close() {},
  })
  return [make(aListeners, bListeners), make(bListeners, aListeners)]
}

describe('M70 event envelope — grammar and capability vocabulary', () => {
  it('validates an event envelope with name and payload', () => {
    const res = validateEnvelope({ type: 'event', name: 'workspace.changed', payload: { n: 1 } })
    expect(res.ok).toBe(true)
  })

  it('rejects an event without a name', () => {
    const res = validateEnvelope({ type: 'event', payload: {} })
    expect(res.ok).toBe(false)
  })

  it('the workspace capability joins the negotiated vocabulary', () => {
    expect((COMPANION_CAPABILITIES as readonly string[]).includes('workspace')).toBe(true)
  })

  it('M86 — the secrets capability joins the negotiated vocabulary', () => {
    expect((COMPANION_CAPABILITIES as readonly string[]).includes('secrets')).toBe(true)
  })

  it('the protocol minor moves to 1 (backward-compatible addition)', () => {
    expect(COMPANION_PROTO).toEqual({ major: 1, minor: 1 })
  })
})

describe('M70 client session — onEvent receives host events after the handshake', () => {
  it('delivers workspace.changed payloads to the onEvent callback', async () => {
    const [clientBytes, hostBytes] = memoryPair()
    const events: Array<{ name: string; payload: unknown }> = []
    const { session } = createCompanionSession(clientBytes, {
      caps: ['workspace'],
      onEvent(name, payload) {
        events.push({ name, payload })
      },
    })
    // A minimal host: answer hello with ready, then emit one event frame.
    const decoder = new FrameDecoder()
    const encoder = new TextEncoder()
    hostBytes.onData((bytes) => {
      for (const payload of decoder.push(bytes)) {
        const env = JSON.parse(new TextDecoder().decode(payload)) as {
          type?: string
          proto?: { major: number; minor: number }
        }
        if (env.type === 'hello' && env.proto) {
          hostBytes.send(
            encodeFrame(
              encoder.encode(
                JSON.stringify({
                  type: 'ready',
                  proto: { major: env.proto.major, minor: Math.min(env.proto.minor, 1) },
                  caps: ['workspace'],
                })
              )
            )
          )
          hostBytes.send(
            encodeFrame(
              encoder.encode(
                JSON.stringify({
                  type: 'event',
                  name: 'workspace.changed',
                  payload: { wsId: 'w-demo', paths: ['src/a.ts'], overflow: false },
                })
              )
            )
          )
        }
      }
    })
    const ready = await session.ready
    expect(ready.ok).toBe(true)

    await new Promise((r) => setTimeout(r, 10))
    expect(events).toEqual([
      {
        name: 'workspace.changed',
        payload: { wsId: 'w-demo', paths: ['src/a.ts'], overflow: false },
      },
    ])
    session.close()
  })
})
