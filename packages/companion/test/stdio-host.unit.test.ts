/**
 * M66 — "Process model: stdio host process per browser connection that
 * attaches to one long-lived daemon over a local socket/pipe"
 * (milestones/M66.md).
 *
 * The stdio host is the process a browser actually spawns for Native
 * Messaging: M65 4-byte-LE framing on stdin/stdout, proxied frame by frame
 * to the daemon socket. This suite drives a REAL child process through the
 * full chain — client session → stdio framing → host process → daemon →
 * service — the same path `chrome.runtime.connectNative` takes in MV3.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createCompanionSession, type CompanionTransport } from '@vexel/protocol'
import { startCompanionDaemon, type CompanionDaemon } from '../src/daemon.ts'
import { stdioTransport } from '../src/stdio-host.ts'
import { makeSkillsDir, makeWorkspace } from './helpers.ts'

const HOST_ENTRY = path.resolve(import.meta.dirname, '../src/stdio-host.ts')

const daemons: CompanionDaemon[] = []
const children: ChildProcessWithoutNullStreams[] = []
const cleanups: Array<() => void> = []
afterAll(async () => {
  for (const d of daemons.splice(0)) await d.stop().catch(() => {})
})
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
  for (const fn of cleanups.splice(0)) fn()
})

function spawnHost(socketPath: string): {
  child: ChildProcessWithoutNullStreams
  session: ReturnType<typeof createCompanionSession>['session']
} {
  const child = spawn(process.execPath, [HOST_ENTRY, '--socket', socketPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as ChildProcessWithoutNullStreams
  children.push(child)
  const transport: CompanionTransport = stdioTransport(child.stdout, child.stdin)
  const session = createCompanionSession(transport, {
    caps: ['fs.read', 'fs.write', 'exec', 'git', 'index'],
    handshakeTimeoutMs: 15_000,
  }).session
  return { child, session }
}

describe('M66 stdio host process', () => {
  it('attaches to the daemon over stdio and serves a real round trip', async () => {
    const ws = makeWorkspace()
    const skillsDir = makeSkillsDir()
    cleanups.push(() => {
      fs.rmSync(ws.root, { recursive: true, force: true })
      fs.rmSync(skillsDir, { recursive: true, force: true })
    })
    const socketPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-stdio-')),
      'companion.sock'
    )
    const daemon = await startCompanionDaemon({
      dirs: {
        socketPath,
        stateDir: path.dirname(socketPath),
        logDir: path.dirname(socketPath),
        lockPath: path.join(path.dirname(socketPath), 'daemon.lock'),
      },
      workspaces: [ws.record],
      skillsDir,
    })
    daemons.push(daemon)

    const { session } = spawnHost(daemon.socketPath)
    const started = performance.now()
    const ready = await session.ready
    expect(ready.ok).toBe(true)

    const ping = await session.request('health.ping')
    expect(ping.ok).toBe(true)

    const read = await session.request('fs.read', { ws: 'ws-test', path: 'src/index.ts' })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect((read.value as { content: string }).content).toContain('answer = 42')
    }

    // Informational: the M66 budget is cold start < 80 ms (measured in the
    // bench); the test only asserts the host became usable.
    expect(performance.now() - started).toBeLessThan(15_000)
    session.close()
  }, 30_000)

  it('exits when the daemon socket disappears (clean shutdown)', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-stdio-exit-'))
    const deadSocket = path.join(stateDir, 'gone.sock')
    const { child, session } = spawnHost(deadSocket)
    const ready = await session.ready
    expect(ready.ok).toBe(false) // nothing listens on the socket
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000)
      child.on('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    expect(child.exitCode).not.toBe(null)
  }, 20_000)
})
