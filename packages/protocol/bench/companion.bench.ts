/**
 * M65 budget bench (milestones/M65.md): the prototype must keep the framed
 * transport cheap enough to replace the loopback hop without becoming the
 * bottleneck. The plan pins no number for M65, so the gate follows the M2
 * rpc bar (≤ 0.3 ms p95) for the framing path and documents the measured
 * 5 MB reassembly cost in docs/adr/0033 (the ADR's latency evidence).
 *
 * Measures, over 3000 iterations each, the p95 of:
 * 1. frame encode + incremental decode of a realistic envelope (~1 KiB),
 * 2. envelope validation of a `stream` frame,
 * 3. a full echo request/answer round trip over the in-memory transport
 *    (handshake completed once, then request-path only),
 * 4. one-shot reassembly of a 5 MB transfer (20 × CHUNK_SIZE frames).
 *
 * Run: `pnpm bench` (root) or `node packages/protocol/bench/companion.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  CHUNK_SIZE,
  COMPANION_PROTO,
  FrameDecoder,
  createCompanionSession,
  encodeFrame,
  uint8ToBase64,
  validateEnvelope,
  type CompanionTransport,
} from '../src/companion.ts'

const ITERATIONS = 3000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const envelope = JSON.stringify({
  type: 'req',
  id: 'r1',
  method: 'fs.read',
  params: { path: 'src/pkg/module.ts', maxBytes: 65536 },
})
const envelopeBytes = new TextEncoder().encode(envelope)

// --- 1. framing path --------------------------------------------------------
for (let i = 0; i < 200; i++) new FrameDecoder().push(encodeFrame(envelopeBytes))

const framingSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const frame = encodeFrame(envelopeBytes)
  const decoder = new FrameDecoder()
  // Split inside the frame to include the buffering path.
  const split = 20
  decoder.push(frame.subarray(0, split))
  const out = decoder.push(frame.subarray(split))
  framingSamples.push(performance.now() - t0)
  if (out.length !== 1) throw new Error('bench framing unexpectedly failed')
}

// --- 2. envelope validation -------------------------------------------------
const streamFrame = {
  type: 'stream',
  id: 'r2',
  seq: 3,
  data: uint8ToBase64(new Uint8Array(CHUNK_SIZE).fill(7)),
}
const validationSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const checked = validateEnvelope(streamFrame)
  validationSamples.push(performance.now() - t0)
  if (!checked.ok) throw new Error('bench validation unexpectedly failed')
}

// --- 3. echo round trip over the in-memory transport ------------------------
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

const [clientBytes, peerBytes] = wiredPair()
const peerDecoder = new FrameDecoder()
peerBytes.onData((bytes) => {
  for (const payload of peerDecoder.push(bytes)) {
    const env = JSON.parse(new TextDecoder().decode(payload)) as {
      type: string
      id?: string
      params?: unknown
    }
    if (env.type === 'hello') {
      peerBytes.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({ type: 'ready', proto: COMPANION_PROTO, caps: ['fs.read'] })
          )
        )
      )
    } else if (env.type === 'req' && env.id) {
      peerBytes.send(
        encodeFrame(
          new TextEncoder().encode(
            JSON.stringify({ type: 'res', id: env.id, ok: true, value: env.params })
          )
        )
      )
    }
  }
})
const { session } = createCompanionSession(clientBytes, { caps: ['fs.read'] })
const ready = await session.ready
if (!ready.ok) throw new Error('bench handshake unexpectedly failed')

for (let i = 0; i < 200; i++) await session.request('echo', i)
const roundTripSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = await session.request('echo', i)
  roundTripSamples.push(performance.now() - t0)
  if (!res.ok) throw new Error('bench round-trip unexpectedly failed')
}

// --- 4. 5 MB reassembly (20 chunk frames, one session, hand-fed) ------------
const TOTAL = 5 * 1024 * 1024
const CHUNKS = Math.ceil(TOTAL / CHUNK_SIZE)
const reassemblySamples: number[] = []
for (let i = 0; i < 60; i++) {
  const sessionDecoder = new FrameDecoder()
  const t0 = performance.now()
  let received = 0
  for (let seq = 0; seq < CHUNKS; seq++) {
    const size = Math.min(CHUNK_SIZE, TOTAL - seq * CHUNK_SIZE)
    const frame = encodeFrame(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'stream',
          id: 'r9',
          seq,
          data: uint8ToBase64(new Uint8Array(size).fill(seq % 251)),
        })
      )
    )
    for (const payload of sessionDecoder.push(frame)) {
      const env = JSON.parse(new TextDecoder().decode(payload)) as { type: string; data?: string }
      if (env.type === 'stream' && env.data) received += atob(env.data).length
    }
  }
  reassemblySamples.push(performance.now() - t0)
  if (received !== TOTAL) throw new Error('bench reassembly byte count mismatch')
}
session.close()

const p95Framing = p95(framingSamples)
const p95Validation = p95(validationSamples)
const p95RoundTrip = p95(roundTripSamples)
const p95Reassembly = p95(reassemblySamples)

console.log('companion prototype bench (M65):')
console.log('  framing encode+decode (~1 KiB envelope) p95 :', p95Framing.toFixed(4), 'ms')
console.log('  stream-frame envelope validation p95       :', p95Validation.toFixed(4), 'ms')
console.log('  echo round trip (in-memory) p95            :', p95RoundTrip.toFixed(4), 'ms')
console.log('  5 MB chunk reassembly (20 frames) p95      :', p95Reassembly.toFixed(4), 'ms')
console.log('  M65 gate: framing path <= 0.3 ms p95 (the M2 rpc bar)')
const framingGate = Math.max(p95Framing, p95Validation)
if (framingGate > 0.3) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
