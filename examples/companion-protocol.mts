/**
 * M65 example — the companion transport prototype end to end, without a
 * browser or a native host binary.
 *
 * Wires two in-memory transports peer to peer, runs the hello/ready
 * handshake (version + capability negotiation per docs/companion-protocol.md),
 * passes an echo request, streams a 2 MB payload through the chunking
 * protocol, and cancels a slow request — the three M65 acceptance moves at
 * example scale. The conformance suite drives the same grammar over a real
 * OS stdio process.
 *
 * Run: node examples/companion-protocol.mts
 */
import {
  CHUNK_SIZE,
  COMPANION_PROTO,
  FrameDecoder,
  createCompanionSession,
  encodeFrame,
  uint8ToBase64,
  type CompanionCapability,
  type CompanionTransport,
} from '../packages/protocol/src/companion.ts'

function wiredPair(): [CompanionTransport, CompanionTransport] {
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

/** The demo companion: ready with a capability subset, answers the demo methods. */
function demoCompanion(transport: CompanionTransport, caps: CompanionCapability[]): void {
  const decoder = new FrameDecoder()
  transport.onData((bytes) => {
    for (const payload of decoder.push(bytes)) {
      const env = JSON.parse(new TextDecoder().decode(payload)) as {
        type: string
        id?: string
        method?: string
        params?: unknown
      }
      if (env.type === 'hello') {
        transport.send(
          encodeFrame(
            new TextEncoder().encode(
              JSON.stringify({ type: 'ready', proto: COMPANION_PROTO, caps })
            )
          )
        )
      } else if (env.type === 'req' && env.id) {
        const id = env.id
        if (env.method === 'echo') {
          transport.send(
            encodeFrame(
              new TextEncoder().encode(
                JSON.stringify({ type: 'res', id, ok: true, value: env.params })
              )
            )
          )
        } else if (env.method === 'fs.read') {
          // Stream params.totalBytes in CHUNK_SIZE steps, byte i of chunk s is s % 251.
          const total = (env.params as { totalBytes?: number }).totalBytes ?? 0
          const chunks = Math.ceil(total / CHUNK_SIZE)
          let seq = 0
          const step = (): void => {
            if (seq >= chunks) {
              transport.send(
                encodeFrame(
                  new TextEncoder().encode(
                    JSON.stringify({ type: 'stream-end', id, totalBytes: total })
                  )
                )
              )
              return
            }
            const size = Math.min(CHUNK_SIZE, total - seq * CHUNK_SIZE)
            transport.send(
              encodeFrame(
                new TextEncoder().encode(
                  JSON.stringify({
                    type: 'stream',
                    id,
                    seq,
                    data: uint8ToBase64(new Uint8Array(size).fill(seq % 251)),
                  })
                )
              )
            )
            seq++
            queueMicrotask(step)
          }
          step()
        } else if (env.method === 'slow') {
          // Never answers: the client cancels it below.
        }
      } else if (env.type === 'cancel') {
        console.log('  [companion] cancel received for', env.id, '— stream stopped')
      }
    }
  })
}

const [clientTransport, companionTransport] = wiredPair()
demoCompanion(companionTransport, ['fs.read', 'fs.write', 'git'])

const { session } = createCompanionSession(clientTransport, {
  caps: ['fs.read', 'fs.write', 'exec', 'git', 'index', 'mcp'],
})

const ready = await session.ready
if (!ready.ok) throw new Error('handshake failed: ' + ready.error.message)
console.log('handshake ready: proto', ready.value.proto, '| caps', [...ready.value.caps].join(', '))

// 1. echo.
const echo = await session.request('echo', { hello: 'companion' })
console.log('echo:', echo.ok ? JSON.stringify(echo.value) : echo.error.message)

// 2. A 2 MB read through the chunking protocol.
const TOTAL = 2 * 1024 * 1024
const t0 = performance.now()
const read = await session.requestBytes('fs.read', { totalBytes: TOTAL })
const ms = (performance.now() - t0).toFixed(1)
if (read.ok) {
  let ok = true
  for (let s = 0; s * CHUNK_SIZE < TOTAL && ok; s++) {
    const start = s * CHUNK_SIZE
    for (let i = 0; i < Math.min(CHUNK_SIZE, TOTAL - start); i++) {
      if (read.value[start + i] !== s % 251) {
        ok = false
        break
      }
    }
  }
  console.log(
    'fs.read:',
    read.value.byteLength,
    'bytes,',
    ok ? 'byte-exact' : 'CORRUPT',
    'in',
    ms + 'ms'
  )
} else {
  console.log('fs.read failed:', read.error.code, read.error.message)
}

// 3. Cancel a slow request; a follow-up echo proves the session survived.
const slow = session.requestBytes('slow', {})
const id = [...session.pendingIds()][0]
if (id) session.cancel(id, 'demo')
const cancelled = await slow
console.log('slow request:', cancelled.ok ? 'unexpectedly answered' : cancelled.error.code)
const after = await session.request('echo', 'still-alive')
console.log('after cancel:', after.ok ? JSON.stringify(after.value) : after.error.message)

session.close()
console.log('session closed')
