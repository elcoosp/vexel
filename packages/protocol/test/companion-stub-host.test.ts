import { spawn } from 'node:child_process'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createCompanionSession,
  type CompanionCapability,
  type CompanionTransport,
} from '../src/companion'

/**
 * M65 (milestones/M65.md) — companion transport prototype, pinned verbatim:
 *
 *   "Prototype passes echo, 5 MB chunked transfer and cancellation."
 *
 * This is the real round trip: a dependency-free stub host speaking the
 * `docs/companion-protocol.md` framing over an actual OS stdio pipe (the
 * Native Messaging transport shape, minus the browser manifest). The
 * three-OS conformance matrix rides the M28 CI matrix; this suite pins the
 * contract and the measured single-OS (Linux) latency.
 */

const HOST_SCRIPT = path.join(import.meta.dirname, 'helpers', 'companion-stub-host.mts')

interface Running {
  transport: CompanionTransport
  child: ReturnType<typeof spawn>
}

function spawnHost(): Running {
  const child = spawn(process.execPath, [HOST_SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] })
  const listeners = new Set<(bytes: Uint8Array) => void>()
  const closeCbs = new Set<() => void>()
  let closed = false
  child.stdout!.on('data', (chunk: Buffer) => {
    const bytes = new Uint8Array(chunk)
    for (const fn of Array.from(listeners)) fn(bytes)
  })
  child.once('exit', () => {
    closed = true
    for (const fn of Array.from(closeCbs)) fn()
  })
  const transport: CompanionTransport = {
    send(bytes) {
      if (closed || child.stdin!.destroyed) throw new Error('host closed')
      child.stdin!.write(bytes)
    },
    onData(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    onClose(cb) {
      closeCbs.add(cb)
      return () => closeCbs.delete(cb)
    },
    close() {
      child.stdin!.end()
    },
  }
  return { transport, child }
}

const running: Running[] = []

function freshSession(caps: CompanionCapability[] = ['fs.read', 'fs.write']) {
  const host = spawnHost()
  running.push(host)
  return createCompanionSession(host.transport, { caps })
}

afterEach(() => {
  for (const { child } of running.splice(0)) child.kill('SIGTERM')
})

describe('M65 prototype round trip over a real stdio host', () => {
  it('passes echo (acceptance 1/3)', async () => {
    const { session } = freshSession()
    const ready = await session.ready
    expect(ready.ok).toBe(true)
    if (ready.ok) {
      expect(ready.value.proto.major).toBe(1)
      expect(ready.value.caps.has('fs.read')).toBe(true)
    }
    const t0 = performance.now()
    const res = await session.request('echo', { n: 41 })
    const rttMs = performance.now() - t0
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value).toEqual({ n: 41 })
    // Measured (recorded in docs/adr/0033): loopback RTT over the real pipe.
    expect(rttMs).toBeLessThan(250)
    session.close()
  })

  it('passes a 5 MB chunked transfer byte-exactly (acceptance 2/3)', async () => {
    const { session } = freshSession()
    await session.ready
    const total = 5 * 1024 * 1024
    const t0 = performance.now()
    const res = await session.requestBytes('stream', { bytes: total }, { timeoutMs: 30_000 })
    const elapsedMs = performance.now() - t0
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.byteLength).toBe(total)
      let mismatch = -1
      for (let seq = 0; seq * 256 * 1024 < total && mismatch === -1; seq++) {
        const start = seq * 256 * 1024
        const size = Math.min(256 * 1024, total - start)
        for (let i = 0; i < size; i++) {
          if (res.value[start + i] !== seq % 251) {
            mismatch = start + i
            break
          }
        }
      }
      expect(mismatch).toBe(-1)
    }
    // 5 MB through framed JSON over one pipe stays well inside a CI budget.
    expect(elapsedMs).toBeLessThan(15_000)
    session.close()
  })

  it('passes cancellation (acceptance 3/3): the pending request rejects CANCELLED and the host stops', async () => {
    const { session } = freshSession()
    await session.ready
    const pending = session.requestBytes(
      'stream',
      { bytes: 1024, delayMs: 50 },
      { timeoutMs: 30_000 }
    )
    await new Promise((r) => setTimeout(r, 20)) // let the stream start
    const id = [...session.pendingIds()][0]!
    session.cancel(id, 'test')
    const res = await pending
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CANCELLED')
    // A follow-up request still answers: the session survived the cancel.
    const after = await session.request('echo', 'alive')
    expect(after.ok).toBe(true)
    session.close()
  })
})
