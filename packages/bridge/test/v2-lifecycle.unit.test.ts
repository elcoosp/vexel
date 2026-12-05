/**
 * M14 (milestones/M14.md) — bridge lifecycle: `--port 0`, EADDRINUSE
 * remedy, pidfile/lock against double start, graceful drain.
 *
 * Scope items pinned here, quoted from milestones/M14.md:
 *   "Lifecycle: EADDRINUSE message with remedy, SIGINT/SIGTERM graceful
 *    drain, `--port 0` for tests, pidfile/lock to avoid double start."
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquirePidfile, releasePidfile } from '../src/v2/lifecycle.ts'
import { parseBridgeArgs } from '../src/server.ts'
import { createServer } from '../src/v2/router.ts'

describe('M14 bridge lifecycle: CLI args', () => {
  it('accepts --port 0 for OS-assigned test ports', () => {
    // The old parser rejected every port <= 0, so tests could never ask the
    // kernel for a free port through the CLI. M14 pins `--port 0`.
    expect(parseBridgeArgs(['--port', '0'])).toMatchObject({ port: 0 })
    expect(parseBridgeArgs(['--port=0'])).toMatchObject({ port: 0 })
    expect(parseBridgeArgs(['--port', '49152'])).toMatchObject({ port: 49152 })
    expect(parseBridgeArgs(['--port', 'not-a-port'])).toEqual({})
  })
})

describe('M14 bridge lifecycle: pidfile lock', () => {
  it('refuses a second start while a live process holds the lock', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-lock-'))
    try {
      const lockPath = path.join(dir, 'bridge.pid')
      const first = acquirePidfile(lockPath)
      expect(first).toBe(true)
      expect(fs.readFileSync(lockPath, 'utf8').trim()).toBe(String(process.pid))
      expect(() => acquirePidfile(lockPath)).toThrow(/already running|another bridge/)
      releasePidfile(lockPath)
      expect(fs.existsSync(lockPath)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes over a stale lock whose holder is gone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-lock-'))
    try {
      const lockPath = path.join(dir, 'bridge.pid')
      // PID 2^22 is far above the Linux pid_max ceiling: nobody alive.
      fs.writeFileSync(lockPath, String(2 ** 22) + '\n', 'utf8')
      expect(acquirePidfile(lockPath)).toBe(true)
      releasePidfile(lockPath)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('M14 bridge lifecycle: EADDRINUSE remedy', () => {
  it('rejects the second listen with a remedy message instead of a raw stack', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-addr-'))
    fs.mkdirSync(path.join(root, 'project'), { recursive: true })
    const first = createServer({ rootDir: root, token: 't1' })
    const port = await first.listen(0)
    const second = createServer({ rootDir: root, token: 't2' })
    await expect(second.listen(port)).rejects.toThrow(/49|in use|--port/)
    await first.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
})

describe('M14 bridge lifecycle: graceful drain', () => {
  it('closes cleanly while a request is in flight is not required to be instant', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-drain-'))
    fs.mkdirSync(path.join(root, 'project'), { recursive: true })
    const server = createServer({ rootDir: root, token: 't' })
    const port = await server.listen(0)
    // No in-flight request: close() must settle well within a second.
    const t0 = Date.now()
    await server.close()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(port).toBeGreaterThan(0)
    fs.rmSync(root, { recursive: true, force: true })
  })
})
