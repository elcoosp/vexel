/**
 * M65 prototype stub host (milestones/M65.md):
 *   "Prototype round trip with a stub host on three OSes; measure latency."
 *
 * A dependency-free Native-Messaging-style host: 4-byte LE length-prefixed
 * JSON envelopes on stdio, per `docs/companion-protocol.md`. It answers the
 * demo methods the conformance suite drives:
 *   - `echo`  → res(params)
 *   - `stream`→ params {bytes, chunkBytes?, delayMs?} streamed in order
 *   - `fail`  → res {ok:false, error:{code:'INTERNAL'}}
 * and stops a stream the moment a `cancel` frame for its id arrives.
 *
 * Run directly (node strips types): node packages/protocol/test/helpers/companion-stub-host.mts
 */
import {
  COMPANION_CAPABILITIES,
  COMPANION_PROTO,
  FrameDecoder,
  encodeFrame,
  uint8ToBase64,
} from '../../src/companion.ts'

const decoder = new FrameDecoder()
const encoder = new TextEncoder()
const active = new Map<string, boolean>()

function send(env: unknown): void {
  process.stdout.write(encodeFrame(encoder.encode(JSON.stringify(env))))
}

function streamBytes(id: string, bytes: number, chunkBytes: number, delayMs: number): void {
  active.set(id, true)
  const chunks = Math.max(1, Math.ceil(bytes / chunkBytes))
  let seq = 0
  const step = (): void => {
    if (!active.get(id)) return // cancelled: stop silently, per spec §Cancellation
    if (seq >= chunks) {
      active.delete(id)
      send({ type: 'stream-end', id, totalBytes: bytes })
      return
    }
    const size = Math.min(chunkBytes, bytes - seq * chunkBytes)
    const data = new Uint8Array(size).fill(seq % 251)
    send({ type: 'stream', id, seq, data: uint8ToBase64(data) })
    seq++
    if (delayMs > 0) setTimeout(step, delayMs)
    else setImmediate(step)
  }
  step()
}

process.stdin.on('data', (chunk: Buffer) => {
  let payloads: Uint8Array[]
  try {
    payloads = decoder.push(new Uint8Array(chunk))
  } catch {
    // Poisoned stream: fail-closed, exit non-zero (spec §Failure semantics).
    process.exit(2)
  }
  for (const payload of payloads) {
    let env: Record<string, unknown>
    try {
      env = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>
    } catch {
      process.exit(2)
    }
    const id = typeof env.id === 'string' ? env.id : ''
    if (env.type === 'hello') {
      send({ type: 'ready', proto: COMPANION_PROTO, caps: [...COMPANION_CAPABILITIES] })
    } else if (env.type === 'cancel' && id) {
      active.set(id, false)
      active.delete(id)
    } else if (env.type === 'req' && id) {
      if (env.method === 'echo') {
        send({ type: 'res', id, ok: true, value: env.params })
      } else if (env.method === 'fail') {
        send({ type: 'res', id, ok: false, error: { code: 'INTERNAL', message: 'stub failure' } })
      } else if (env.method === 'stream') {
        const params = (env.params ?? {}) as {
          bytes?: number
          chunkBytes?: number
          delayMs?: number
        }
        streamBytes(id, params.bytes ?? 0, params.chunkBytes ?? 256 * 1024, params.delayMs ?? 0)
      } else {
        send({ type: 'res', id, ok: false, error: { code: 'INVALID', message: 'unknown method' } })
      }
    }
  }
})

process.stdin.on('end', () => process.exit(0))
