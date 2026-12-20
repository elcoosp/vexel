/**
 * M100 (milestones/M100.md) — the live-context daemon wiring, end to end
 * over the REAL seams: the live.* wire methods, the mounted
 * live-context host, the M70 watcher and the event broker.
 *
 *   "Subscribe to files/packs and offer one-click update attachments or
 *    send-only-the-diff for changed files during an ongoing conversation."
 *
 *   - "Subscription registry tied to thread and pack." — live.subscribe
 *      through the service host mounts the registry on the daemon; a
 *      clean stop snapshots it to <stateDir>/live-subs.json.
 *   - "Nudges appear within 2 s of change." — an edit to a watched file
 *      reaches the session as a `live.nudge` event inside the budget
 *      (NUDGE_DEADLINE_MS = 2000; emission is synchronous in the batch
 *      tick, so the wall clock between the write and the event is the
 *      debounce + poll scan, far under the deadline).
 *   - "No nudge for ignored files." — the watcher's shared deny machinery
 *      (core DEFAULT_WORKSPACE_DENY_GLOBS) filters node_modules before a
 *      batch ever exists, and the host re-checks through the same matcher.
 *   - "Delta attachments reproduce current file when applied to the old
 *      version." — the host records the attached hash (live.attach); a
 *      write that leaves the content hash-identical stays silent, a real
 *      change nudges again.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { sha256Hex, type WorkspaceRecord } from '@vexel/core'
import {
  createCompanionSession,
  type CompanionCapability,
  type CompanionTransport,
} from '@vexel/protocol'
import { startCompanionDaemon, socketTransport, type CompanionDaemon } from '../src/daemon.ts'
import { makeSkillsDir, makeWorkspace } from './helpers.ts'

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
  ws: { root: string; record: WorkspaceRecord }
  stateDir: string
}

async function startLiveStack(): Promise<Stack> {
  const ws = makeWorkspace()
  const skillsDir = makeSkillsDir()
  cleanups.push(() => {
    fs.rmSync(ws.root, { recursive: true, force: true })
    fs.rmSync(skillsDir, { recursive: true, force: true })
  })
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-test-live-state-'))
  cleanups.push(() => fs.rmSync(stateDir, { recursive: true, force: true }))
  const dirs = {
    socketPath: path.join(
      os.tmpdir(),
      'vexel-live-' + Math.random().toString(36).slice(2) + '.sock'
    ),
    stateDir,
    logDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-test-log-')), 'log'),
    lockPath: '',
  }
  dirs.lockPath = path.join(stateDir, 'daemon.lock')
  const daemon = await startCompanionDaemon({
    dirs,
    workspaces: [ws.record],
    skillsDir,
    watch: true,
    debounceMs: 10,
  })
  daemons.push(daemon)
  return { daemon, ws, stateDir }
}

interface LiveSession {
  request(
    method: string,
    params?: unknown
  ): Promise<{ ok: boolean; value?: unknown; error?: { code?: string; message?: string } }>
  close(): void
}

function connectLive(
  socketPath: string,
  onEvent: (name: string, payload: unknown) => void
): LiveSession {
  const socket = net.createConnection(socketPath)
  const transport: CompanionTransport = socketTransport(socket)
  const caps: CompanionCapability[] = ['workspace']
  const { session } = createCompanionSession(transport, { caps, minMinor: 1, onEvent })
  return {
    request: (method, params) => session.request(method, params) as never,
    close: () => socket.destroy(),
  }
}

/** Wait for the next event of one name; consumes matched events; null after `ms`. */
async function waitForEvent(
  events: Array<{ name: string; payload: unknown }>,
  name: string,
  ms: number
): Promise<{ payload: unknown; elapsed: number } | null> {
  const start = Date.now()
  for (;;) {
    const idx = events.findIndex((e) => e.name === name)
    if (idx >= 0) {
      const [match] = events.splice(idx, 1)
      return { payload: match!.payload, elapsed: Date.now() - start }
    }
    if (Date.now() - start >= ms) return null
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

interface NudgePayload {
  nudges?: Array<{ threadKey: string; relPath: string; kind: string; hasVersion: boolean }>
}

describe('M100 live context over the real daemon', () => {
  it('subscribes through the wire method and nudges within the budget when a watched file changes', async () => {
    const { daemon, ws } = await startLiveStack()
    const events: Array<{ name: string; payload: unknown }> = []
    const live = connectLive(daemon.socketPath, (name, payload) => events.push({ name, payload }))

    const sub = await live.request('live.subscribe', {
      threadKey: 'thread-1',
      relPaths: ['src/index.ts'],
    })
    console.log('SUB_RESULT', JSON.stringify(sub))
    expect(sub.ok).toBe(true)

    // The edit — a real watched-file change.
    const target = path.join(ws.root, 'src', 'index.ts')
    fs.writeFileSync(target, 'export const answer = 43\n')

    const nudge = await waitForEvent(events, 'live.nudge', 2000)
    expect(nudge).not.toBeNull()
    expect(nudge!.elapsed).toBeLessThanOrEqual(2000)
    const payload = nudge!.payload as NudgePayload
    expect(Array.isArray(payload.nudges)).toBe(true)
    expect(payload.nudges).toHaveLength(1)
    expect(payload.nudges![0]).toMatchObject({
      threadKey: 'thread-1',
      relPath: 'src/index.ts',
      kind: 'changed',
      hasVersion: false,
    })
    live.close()
  })

  it('stays silent for ignored files, muted threads and hash-identical rewrites', async () => {
    const { daemon, ws } = await startLiveStack()
    const events: Array<{ name: string; payload: unknown }> = []
    const live = connectLive(daemon.socketPath, (name, payload) => events.push({ name, payload }))
    await live.request('live.subscribe', {
      threadKey: 'thread-1',
      relPaths: ['src/index.ts', 'node_modules/pkg/x.js'],
    })

    // "No nudge for ignored files." — node_modules rides the shared deny
    // machinery: no batch, no nudge, ever.
    fs.mkdirSync(path.join(ws.root, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(ws.root, 'node_modules', 'pkg', 'x.js'), 'ignored\n')
    expect(await waitForEvent(events, 'live.nudge', 900)).toBeNull()

    // "Delta attachments reproduce current file when applied to the old
    // version." — record the attached version hash; rewriting the same
    // bytes is not a change.
    const content = 'export const answer = 44\n'
    const hash = await sha256Hex(content)
    const attach = await live.request('live.attach', {
      threadKey: 'thread-1',
      relPath: 'src/index.ts',
      hash,
    })
    expect(attach.ok).toBe(true)
    fs.writeFileSync(path.join(ws.root, 'src', 'index.ts'), content)
    expect(await waitForEvent(events, 'live.nudge', 900)).toBeNull()

    // A real change still nudges — with hasVersion now true (the delta
    // vs the recorded version is computable).
    fs.writeFileSync(path.join(ws.root, 'src', 'index.ts'), content + 'export const extra = 1\n')
    const nudge = await waitForEvent(events, 'live.nudge', 2000)
    expect(nudge).not.toBeNull()
    const payload = nudge!.payload as NudgePayload
    expect(payload.nudges![0]).toMatchObject({
      threadKey: 'thread-1',
      relPath: 'src/index.ts',
      kind: 'changed',
      hasVersion: true,
    })

    // The M100 risk mitigation — "noisy nudges. Mitigation: debounce and
    // per-thread mute." — a muted thread stays silent; unmuting restores.
    // Drain any duplicate batch nudges first so the mute window is clean.
    const drain = async (): Promise<void> => {
      while ((await waitForEvent(events, 'live.nudge', 350)) !== null) {}
    }
    await drain()
    const mute = await live.request('live.setMuted', { threadKey: 'thread-1', muted: true })
    expect(mute.ok).toBe(true)
    fs.writeFileSync(path.join(ws.root, 'src', 'index.ts'), content + 'export const extra = 2\n')
    expect(await waitForEvent(events, 'live.nudge', 1200)).toBeNull()
    const unmute = await live.request('live.setMuted', { threadKey: 'thread-1', muted: false })
    expect(unmute.ok).toBe(true)
    fs.writeFileSync(path.join(ws.root, 'src', 'index.ts'), content + 'export const extra = 3\n')
    expect(await waitForEvent(events, 'live.nudge', 2000)).not.toBeNull()
    live.close()
  })

  it('resolves the raw attach hash itself when the caller omits it', async () => {
    const { daemon, ws } = await startLiveStack()
    const events: Array<{ name: string; payload: unknown }> = []
    const live = connectLive(daemon.socketPath, (name, payload) => events.push({ name, payload }))
    await live.request('live.subscribe', { threadKey: 'thread-1', relPaths: ['src/index.ts'] })

    // The caller records the version WITHOUT a hash (the conversation
    // carries a possibly masked view) — the daemon hashes the raw file.
    const attach = await live.request('live.attach', {
      threadKey: 'thread-1',
      relPath: 'src/index.ts',
    })
    expect(attach.ok).toBe(true)

    // A write that leaves the bytes identical stays silent.
    fs.writeFileSync(path.join(ws.root, 'src', 'index.ts'), 'export const answer = 42\n')
    expect(await waitForEvent(events, 'live.nudge', 900)).toBeNull()

    // A real change nudges, hasVersion now true.
    fs.appendFileSync(path.join(ws.root, 'src', 'index.ts'), 'export const extra = 1\n')
    const nudge = await waitForEvent(events, 'live.nudge', 2000)
    expect(nudge).not.toBeNull()
    live.close()
  })

  it('snapshots the subscription registry to the state dir on clean stop', async () => {
    const { daemon, stateDir } = await startLiveStack()
    const live = connectLive(daemon.socketPath, () => {})
    const sub = await live.request('live.subscribe', {
      threadKey: 'thread-persist',
      relPaths: ['README.md'],
      packs: ['review-pack'],
    })
    expect(sub.ok).toBe(true)
    live.close()
    await daemon.stop()
    const raw = fs.readFileSync(path.join(stateDir, 'live-subs.json'), 'utf8')
    expect(raw).toContain('thread-persist')
  })
})
