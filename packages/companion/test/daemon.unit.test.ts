/**
 * M66 — the daemon end to end over a real Unix-domain socket, plus the
 * acceptance criteria quoted from milestones/M66.md:
 *
 *   "Process model: stdio host process per browser connection that attaches
 *    to one long-lived daemon over a local socket/pipe (shared index across
 *    tabs)."
 *   "Config/state directories per OS standards; single-instance lock."
 *   "Crash in a service does not kill the daemon."
 *
 * The parity block pins the M66 mitigation strategy — "port module by
 * module with parity tests against the Node bridge" — by firing the same
 * logical request at the live HTTP v2 bridge and at the companion daemon
 * and comparing the JSON answers.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
  type WorkspaceRecord,
} from '@vexel/core'
import {
  createCompanionSession,
  type CompanionCapability,
  type CompanionTransport,
} from '@vexel/protocol'
import { createServer } from '@vexel/bridge/src/v2/router.ts'
import { startCompanionDaemon, socketTransport, type CompanionDaemon } from '../src/daemon.ts'
import { makeGitWorkspace, makeSkillsDir, makeWorkspace } from './helpers.ts'

const KEY_ID = 'k1111111111111111'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

const daemons: CompanionDaemon[] = []
const cleanups: Array<() => void> = []
afterAll(async () => {
  for (const d of daemons.splice(0)) await d.stop().catch(() => {})
})
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

interface Stack {
  daemon: CompanionDaemon
  workspaces: WorkspaceRecord[]
  skillsDir: string
}
async function startStack(
  opts: { skillsDir?: string; extraServices?: Record<string, unknown> } = {}
): Promise<Stack> {
  const ws = makeWorkspace()
  const skillsDir = opts.skillsDir ?? makeSkillsDir()
  cleanups.push(() => {
    fs.rmSync(ws.root, { recursive: true, force: true })
    fs.rmSync(skillsDir, { recursive: true, force: true })
  })
  const dirs = {
    socketPath: path.join(
      os.tmpdir(),
      'vexel-test-' + Math.random().toString(36).slice(2) + '.sock'
    ),
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-test-state-')),
    logDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-test-log-')), 'log'),
    lockPath: '',
  }
  dirs.lockPath = path.join(dirs.stateDir, 'daemon.lock')
  const daemon = await startCompanionDaemon({
    dirs,
    workspaces: [ws.record],
    skillsDir,
    ...(opts.extraServices !== undefined ? { extraServices: opts.extraServices as never } : {}),
  })
  daemons.push(daemon)
  return { daemon, workspaces: [ws.record], skillsDir }
}

function connect(
  socketPath: string,
  caps: CompanionCapability[] = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace']
) {
  const socket = net.createConnection(socketPath)
  const transport: CompanionTransport = socketTransport(socket)
  return createCompanionSession(transport, { caps, handshakeTimeoutMs: 10_000 }).session
}

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce = 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body ?? '')
  const canonical = canonicalSigningString(method, urlPath, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(KEY_SECRET, KEY_ID)
  const signature = await signBridgeRequest(await importHmacKey(material), canonical)
  return {
    'X-Vexel-Key-Id': KEY_ID,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

describe('M66 daemon over a real socket', () => {
  it('handshakes, serves fs read/write/confirm/undo and shares state across connections', async () => {
    const { daemon } = await startStack()
    const first = connect(daemon.socketPath)
    const ready = await first.ready
    expect(ready.ok).toBe(true)

    // M70: the daemon mounts a trust ledger, so the first write rides the
    // trust gate — an untrusted workspace answers E_TRUST; trust the
    // fixture workspace and retry.
    let created = await first.request('fs.write', {
      ws: 'ws-test',
      relPath: 'src/daemon-made.ts',
      content: 'export const viaDaemon = true\n',
    })
    if (!created.ok) {
      const trust = await first.request('workspace.trust', { ws: 'ws-test', decision: 'trust' })
      expect(trust.ok).toBe(true)
      created = await first.request('fs.write', {
        ws: 'ws-test',
        relPath: 'src/daemon-made.ts',
        content: 'export const viaDaemon = true\n',
      })
    }
    expect(created.ok).toBe(true)

    const read = await first.request('fs.read', { ws: 'ws-test', path: 'src/daemon-made.ts' })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect((read.value as { content: string }).content).toContain('viaDaemon = true')
    }

    // A second connection reaches the SAME daemon and sees the same file.
    const second = connect(daemon.socketPath)
    await second.ready
    const readAgain = await second.request('fs.read', { ws: 'ws-test', path: 'src/daemon-made.ts' })
    expect(readAgain.ok).toBe(true)
    second.close()
    first.close()
  })

  it('enforces the single-instance lock and frees the socket on stop', async () => {
    const stack = await startStack()
    // The second attempt reuses the SAME lock file (the single-instance
    // contract) with a different socket path; after stop() both are free.
    const dirs = {
      socketPath: stack.daemon.socketPath,
      stateDir: path.dirname(stack.daemon.lockPath),
      logDir: path.dirname(stack.daemon.lockPath),
      lockPath: stack.daemon.lockPath,
    }
    const second = await startCompanionDaemon({
      dirs: { ...dirs, socketPath: dirs.socketPath + '.second' },
      workspaces: stack.workspaces,
      skillsDir: stack.skillsDir,
    }).then(
      (d) => ({ started: true as const, d }),
      () => ({ started: false as const })
    )
    // Same lock file → the second start must refuse (single-instance).
    expect(second.started).toBe(false)
    await stack.daemon.stop()
    const third = await startCompanionDaemon({
      dirs: {
        ...dirs,
        socketPath: stack.daemon.socketPath + '.third',
        lockPath: dirs.lockPath + '.third',
      },
      workspaces: stack.workspaces,
      skillsDir: stack.skillsDir,
    })
    daemons.push(third)
    expect(fs.existsSync(third.socketPath)).toBe(true)
    await third.stop()
    expect(fs.existsSync(stack.daemon.socketPath + '.third')).toBe(false)
  })

  it('crash in a service does not kill the daemon (M66 acceptance)', async () => {
    const { daemon } = await startStack({
      extraServices: {
        'fault.bomb': {
          call: async () => {
            throw new Error('service exploded')
          },
        },
        'fault.async-escape': {
          call: async () => {
            // Escape the handler's promise entirely: an unhandled rejection
            // that only the daemon supervisor may answer.
            void Promise.reject(new Error('async rocket'))
            return { ok: true }
          },
        },
      },
    })
    const session = connect(daemon.socketPath)
    await session.ready
    const failed = await session.request('fault.bomb')
    expect(failed.ok).toBe(false)
    const escaped = await session.request('fault.async-escape')
    expect(escaped.ok).toBe(true)
    // Let the escaped rejection surface into the supervisor.
    await new Promise((r) => setTimeout(r, 50))
    const healthy = await session.request('health.ping')
    expect(healthy.ok).toBe(true)
    expect(fs.existsSync(daemon.crashLogPath)).toBe(true)
    const crashes = fs.readFileSync(daemon.crashLogPath, 'utf8')
    expect(crashes).toContain('async rocket')
    session.close()
  })

  it('cancels a long request through the socket transport', async () => {
    const { daemon } = await startStack({
      extraServices: {
        'slow.block': {
          call: (req: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              req.signal.addEventListener('abort', () => reject(new Error('aborted')))
            }),
        },
      },
    })
    const session = connect(daemon.socketPath)
    await session.ready
    const pending = session.request('slow.block', {}, { timeoutMs: 5_000 })
    await new Promise((r) => setTimeout(r, 50))
    const ids = [...session.pendingIds()]
    expect(ids.length).toBe(1)
    session.cancel(ids[0]!, 'test')
    const res = await pending
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('CANCELLED')
    session.close()
  })
})

describe('M66 parity against the live HTTP bridge (same engine calls)', () => {
  it('fs/git/format/skills answers match the v2 wire JSON', async () => {
    process.env.VEXEL_SKILLS_DIR = makeSkillsDir()
    cleanups.push(() => {
      delete process.env.VEXEL_SKILLS_DIR
    })
    const stack = await startStack({ skillsDir: process.env.VEXEL_SKILLS_DIR })
    const httpServer = createServer({
      workspaces: stack.workspaces,
      token: 'parity-token',
      pinnedOrigins: ['chrome-extension://parity'],
      pairedKeys: [PAIRED_KEY],
      legacyPaths: false,
      log: () => {},
    })
    cleanups.push(() => {
      void httpServer.close()
    })
    const port = await httpServer.listen(0)
    const base = 'http://127.0.0.1:' + String(port)

    const httpCall = async (
      method: 'GET' | 'POST',
      p: string,
      body?: string
    ): Promise<Record<string, unknown>> => {
      const headers: Record<string, string> = { Origin: 'chrome-extension://parity' }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      Object.assign(headers, await signHeaders(method, p, body))
      const res = await fetch(base + p, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
      })
      return (await res.json()) as Record<string, unknown>
    }
    const compCall = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
      const session = connect(stack.daemon.socketPath)
      await session.ready
      const res = await session.request(method, params)
      session.close()
      if (!res.ok) throw new Error(res.error.message)
      return res.value as Record<string, unknown>
    }

    // fs.read — byte-for-byte the same JSON (content, length, name).
    const httpRead = await httpCall('GET', '/v1/fs/file?ws=ws-test&path=src/index.ts')
    const compRead = await compCall('fs.read', { ws: 'ws-test', path: 'src/index.ts' })
    expect(compRead).toEqual(httpRead)

    // fs.write (create) — same shape; paths and journal ids differ per
    // transport (each write creates its own file + journal entry).
    // M70: the companion mounts a trust ledger — trust the workspace first
    // (the HTTP bridge has no trust gate; only the companion write is gated).
    const trustRes = await compCall('workspace.trust', { ws: 'ws-test', decision: 'trust' })
    expect(trustRes['ok']).toBe(true)
    const httpWrite = await httpCall(
      'POST',
      '/v1/fs/write',
      JSON.stringify({ ws: 'ws-test', relPath: 'parity-http.ts', content: 'ok\n' })
    )
    const compWrite = await compCall('fs.write', {
      ws: 'ws-test',
      relPath: 'parity-companion.ts',
      content: 'ok\n',
    })
    expect(compWrite['ok']).toBe(httpWrite['ok'])
    expect(compWrite['bytes']).toBe(httpWrite['bytes'])
    expect(typeof compWrite['journalId']).toBe(typeof httpWrite['journalId'])

    // git.diff — same document.
    const ws = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const gitStack = await startCompanionDaemon({
      dirs: {
        socketPath: path.join(
          os.tmpdir(),
          'vexel-test-git-' + Math.random().toString(36).slice(2) + '.sock'
        ),
        stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-state-')),
        logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-log-')),
        lockPath: path.join(
          fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-lock-')),
          'daemon.lock'
        ),
      },
      workspaces: [ws.record],
      skillsDir: stack.skillsDir,
    })
    daemons.push(gitStack)
    const gitHttp = createServer({
      workspaces: [ws.record],
      token: 'parity-token',
      pinnedOrigins: ['chrome-extension://parity'],
      pairedKeys: [PAIRED_KEY],
      legacyPaths: false,
      log: () => {},
    })
    cleanups.push(() => {
      void gitHttp.close()
    })
    const gitPort = await gitHttp.listen(0)
    const gitHeaders: Record<string, string> = { Origin: 'chrome-extension://parity' }
    Object.assign(gitHeaders, await signHeaders('GET', '/v1/git/diff?ws=ws-git&dir=', undefined))
    const httpDiff = (await (
      await fetch('http://127.0.0.1:' + String(gitPort) + '/v1/git/diff?ws=ws-git&dir=', {
        headers: gitHeaders,
      })
    ).json()) as Record<string, unknown>
    const gitSession = connect(gitStack.socketPath)
    await gitSession.ready
    const compDiffRes = await gitSession.request('git.diff', { ws: 'ws-git', dir: '' })
    gitSession.close()
    expect(compDiffRes.ok).toBe(true)
    if (compDiffRes.ok) {
      expect(compDiffRes.value).toEqual(httpDiff)
    }

    // format.code — same engine verdict (the shared formatter LRU may
    // answer cached on either side, so the cache flag is not compared).
    const fmtBody = JSON.stringify({ code: '{"a":1}', lang: 'json' })
    const httpFmt = await httpCall('POST', '/v1/format', fmtBody)
    const compFmt = await compCall('format.code', { code: '{"a":1}', lang: 'json' })
    const stripCache = (v: Record<string, unknown>): Record<string, unknown> => {
      const { cached: _cached, ...rest } = v
      return rest
    }
    expect(stripCache(compFmt)).toEqual(stripCache(httpFmt))

    // skills.list — same inventory from the shared skills root.
    const httpSkills = await httpCall('GET', '/v1/skills')
    const compSkills = await compCall('skills.list', {})
    expect(compSkills).toEqual(httpSkills)
  })
})
