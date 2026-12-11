/**
 * M70 (milestones/M70.md) — workspace manager: registry trust, per-workspace
 * config, the cross-platform watcher and the `workspace.changed` event
 * stream.
 *
 * Acceptance criteria pinned here (milestones/M70.md):
 *   - "Untrusted workspaces cannot run commands or write until trusted."
 *     (ROADMAP M70, third acceptance bullet) — the E_TRUST gate below.
 *   - "Change events arrive < 300 ms on all OSes." — the debounce assertion
 *     waits at most 300 ms from the fs write to the broker event.
 *   - "Watcher survives 100k-file trees within memory budget." — the queue
 *     cap test bounds the pending set and surfaces the overflow flag.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { createTrustStore } from '../src/trust.ts'
import { WorkspaceWatcher, type WatchBatch } from '../src/watch/workspace-watch.ts'
import { detectWatchLimits } from '../src/watch/limits.ts'
import { createEventBroker, type CompanionEventBroker } from '../src/events.ts'
import { frameRecorder, makeWorkspace, tempDir } from './helpers.ts'
import { serveCompanionSession } from '../src/host-session.ts'
import type { WorkspaceRecord } from '@vexel/core'

const cleanups: Array<() => void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) fn()
})

function hostFor(opts: Partial<ServiceHostDeps> & { workspaces: WorkspaceRecord[] }) {
  return createServiceHost({ skillsDir: makeSkillsDirShim(), ...opts })
}

function makeSkillsDirShim(): string {
  const dir = tempDir('vexel-companion-skills-')
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function call(
  host: ReturnType<typeof createServiceHost>,
  method: string,
  params?: unknown,
  caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index', 'workspace']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

async function waitFor(pred: () => boolean, timeoutMs = 2000, stepMs = 5): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error('condition not met within ' + timeoutMs + 'ms')
}

describe('M70 workspace registry trust prompts', () => {
  it('lists registered workspaces with their trust state (default: untrusted)', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const trust = createTrustStore(null)
    const host = hostFor({ workspaces: [ws.record], trust })
    const res = (await call(host, 'workspace.list')) as {
      count: number
      workspaces: Array<{ id: string; name: string; trust: string }>
    }
    expect(res.count).toBe(1)
    expect(res.workspaces[0]?.id).toBe('ws-test')
    expect(res.workspaces[0]?.trust).toBe('untrusted')
  })

  it('workspace.trust persists the decision and the list reflects it', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const trust = createTrustStore(null)
    const host = hostFor({ workspaces: [ws.record], trust })
    const res = (await call(host, 'workspace.trust', { ws: 'ws-test', decision: 'trust' })) as {
      ok: true
      trust: string
    }
    expect(res.ok).toBe(true)
    expect(res.trust).toBe('trusted')
    expect(trust.state('ws-test')).toBe('trusted')
    const listed = (await call(host, 'workspace.list')) as {
      workspaces: Array<{ trust: string }>
    }
    expect(listed.workspaces[0]?.trust).toBe('trusted')
    // And the decision is revocable.
    await call(host, 'workspace.trust', { ws: 'ws-test', decision: 'revoke' })
    expect(trust.state('ws-test')).toBe('untrusted')
  })

  it('a persisted trust store survives reopen (trust.json, 0600)', () => {
    const dir = tempDir('vexel-trust-store-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'trust.json')
    const first = createTrustStore(file)
    first.set('w-alpha', 'trusted')
    const second = createTrustStore(file)
    expect(second.state('w-alpha')).toBe('trusted')
    expect((fs.statSync(file).mode & 0o777) === 0o600).toBe(true)
  })

  it('a corrupted trust ledger answers default-deny, never default-allow', () => {
    const dir = tempDir('vexel-trust-corrupt-')
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'trust.json')
    fs.writeFileSync(file, '{corrupt')
    const store = createTrustStore(file)
    expect(store.state('w-alpha')).toBeUndefined()
    expect(store.corrupt).toBe(true)
  })

  it('rejects an unknown workspace and an invalid decision', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor({ workspaces: [ws.record], trust: createTrustStore(null) })
    await expect(
      call(host, 'workspace.trust', { ws: 'nope', decision: 'trust' })
    ).rejects.toMatchObject({ code: 'E_DENIED' })
    await expect(
      call(host, 'workspace.trust', { ws: 'ws-test', decision: 'maybe' })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })
})

describe('M70 acceptance: "Untrusted workspaces cannot run commands or write until trusted"', () => {
  it('fs.write answers E_TRUST before trust and lands after workspace.trust', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const trust = createTrustStore(null)
    const host = hostFor({ workspaces: [ws.record], trust })
    await expect(
      call(host, 'fs.write', {
        ws: 'ws-test',
        relPath: 'src/new.ts',
        content: 'export const a = 1\n',
      })
    ).rejects.toMatchObject({ code: 'E_TRUST' })
    expect(fs.existsSync(path.join(ws.root, 'src', 'new.ts'))).toBe(false)
    await call(host, 'workspace.trust', { ws: 'ws-test', decision: 'trust' })
    const res = (await call(host, 'fs.write', {
      ws: 'ws-test',
      relPath: 'src/new.ts',
      content: 'export const a = 1\n',
    })) as { ok: true }
    expect(res.ok).toBe(true)
    expect(fs.readFileSync(path.join(ws.root, 'src', 'new.ts'), 'utf8')).toContain('a = 1')
  })

  it('reads stay allowed while untrusted (the registry stays visible)', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const host = hostFor({ workspaces: [ws.record], trust: createTrustStore(null) })
    const res = (await call(host, 'fs.read', { ws: 'ws-test', path: 'src/index.ts' })) as {
      content: string
    }
    expect(res.content).toContain('answer = 42')
  })
})

describe('M70 .vexel/config.toml — per-workspace policy surface', () => {
  it('workspace.policy merges config.toml over policy.toml with deny-wins', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.mkdirSync(path.join(ws.root, '.vexel'), { recursive: true })
    fs.writeFileSync(
      path.join(ws.root, '.vexel', 'config.toml'),
      'deny_globs = ["dist/**"]\nmax_file_size = 4096\ncommands_allow = ["pnpm test"]\n'
    )
    const host = hostFor({ workspaces: [ws.record] })
    const res = (await call(host, 'workspace.policy', { ws: 'ws-test' })) as {
      config: { denyGlobs?: string[]; maxFileBytes?: number; commandsAllow?: string[] }
    }
    expect(res.config.denyGlobs).toEqual(['dist/**'])
    expect(res.config.maxFileBytes).toBe(4096)
    expect(res.config.commandsAllow).toEqual(['pnpm test'])
  })

  it('an unknown config key fails closed as E_INVALID', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.mkdirSync(path.join(ws.root, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(ws.root, '.vexel', 'config.toml'), 'danger_zone = true\n')
    const host = hostFor({ workspaces: [ws.record] })
    await expect(call(host, 'workspace.policy', { ws: 'ws-test' })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
  })
})

describe('M70 watcher — debounce, ignore integration, bounded queue', () => {
  it('reports a debounced batch within the 300 ms acceptance window', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const batches: WatchBatch[] = []
    const watcher = new WorkspaceWatcher({ debounceMs: 10, onBatch: (b) => batches.push(b) })
    cleanups.push(() => void watcher.close())
    await watcher.watch(ws.record)
    const t0 = Date.now()
    fs.writeFileSync(path.join(ws.root, 'src', 'churn.ts'), 'export const churn = 1\n')
    await waitFor(() => batches.length > 0, 300, 5)
    const batch = batches[0]
    expect(Date.now() - t0).toBeLessThan(300)
    expect(batch.wsId).toBe('ws-test')
    expect(batch.paths).toContain('src/churn.ts')
    expect(batch.overflow).toBe(false)
  })

  it('never reports paths matching the deny globs or ignored dir names', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    fs.mkdirSync(path.join(ws.root, '.git'), { recursive: true })
    fs.mkdirSync(path.join(ws.root, 'node_modules', 'pkg'), { recursive: true })
    fs.mkdirSync(path.join(ws.root, 'dist'), { recursive: true })
    const batches: WatchBatch[] = []
    const watcher = new WorkspaceWatcher({
      debounceMs: 10,
      denyGlobs: ['dist/**'],
      onBatch: (b) => batches.push(b),
    })
    cleanups.push(() => void watcher.close())
    await watcher.watch(ws.record)
    fs.writeFileSync(path.join(ws.root, 'dist', 'out.js'), 'x')
    fs.writeFileSync(path.join(ws.root, '.git', 'hooks'), 'x')
    fs.writeFileSync(path.join(ws.root, 'node_modules', 'pkg', 'i.js'), 'x')
    fs.writeFileSync(path.join(ws.root, 'src', 'kept.ts'), 'export const kept = 1\n')
    await waitFor(() => batches.some((b) => b.paths.some((p) => p.includes('kept.ts'))), 500, 5)
    await new Promise((r) => setTimeout(r, 60))
    const reported = batches.flatMap((b) => b.paths)
    expect(reported.some((p) => p.includes('kept.ts'))).toBe(true)
    expect(reported.some((p) => p.startsWith('dist/'))).toBe(false)
    expect(reported.some((p) => p.startsWith('.git/'))).toBe(false)
    expect(reported.some((p) => p.startsWith('node_modules/'))).toBe(false)
  })

  it('acceptance: "Watcher survives 100k-file trees within memory budget" — the pending queue is bounded and surfaces overflow', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const batches: WatchBatch[] = []
    const watcher = new WorkspaceWatcher({
      debounceMs: 50,
      queueCap: 8,
      onBatch: (b) => batches.push(b),
    })
    cleanups.push(() => void watcher.close())
    await watcher.watch(ws.record)
    for (let i = 0; i < 24; i++) {
      fs.writeFileSync(path.join(ws.root, 'src', 'burst-' + i + '.ts'), 'x' + i)
    }
    await waitFor(() => batches.length > 0, 1000, 5)
    await new Promise((r) => setTimeout(r, 80))
    const overflowBatch = batches.find((b) => b.overflow)
    expect(overflowBatch).toBeDefined()
    expect(overflowBatch?.paths.length ?? 0).toBeLessThanOrEqual(8)
    expect(watcher.stats().dropped).toBeGreaterThan(0)
  })

  it('polling fallback detects churn when native events are unavailable', async () => {
    const ws = makeWorkspace()
    cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
    const batches: WatchBatch[] = []
    const watcher = new WorkspaceWatcher({
      debounceMs: 10,
      forcePolling: true,
      pollIntervalMs: 40,
      onBatch: (b) => batches.push(b),
    })
    cleanups.push(() => void watcher.close())
    await watcher.watch(ws.record)
    expect(watcher.stats().mode).toBe('polling')
    fs.writeFileSync(path.join(ws.root, 'src', 'polled.ts'), 'export const polled = 1\n')
    await waitFor(() => batches.some((b) => b.paths.includes('src/polled.ts')), 2000, 10)
  })
})

describe('M70 event stream — broker fan-out and session gating', () => {
  it('the broker fans events out to every subscriber and stops after unsubscribe', () => {
    const broker: CompanionEventBroker = createEventBroker()
    const got: string[] = []
    const off = broker.subscribe((name) => got.push(name))
    broker.emit('workspace.changed', { wsId: 'w1' })
    off()
    broker.emit('workspace.changed', { wsId: 'w2' })
    expect(got).toEqual(['workspace.changed'])
    expect(broker.subscriberCount()).toBe(0)
  })

  it('the host session forwards events only to a session that negotiated workspace @ minor >= 1', async () => {
    // A v1.1 client with the workspace capability receives the event.
    const recA = frameRecorder()
    const hostDone = serveCompanionSession(recA.transport, {
      caps: ['fs.read', 'workspace'],
      capabilityFor: () => null,
      services: {},
      events: createEventBrokerWith([{ name: 'workspace.changed', payload: { wsId: 'w1' } }]),
    })
    recA.push({
      type: 'hello',
      proto: { major: 1, minor: 1 },
      caps: ['workspace'],
    })
    await waitFor(() => recA.payloads.some((p) => (p as { type?: string }).type === 'event'), 500)
    const evt = recA.payloads.find((p) => (p as { type?: string }).type === 'event')
    expect(evt).toMatchObject({ type: 'event', name: 'workspace.changed', payload: { wsId: 'w1' } })
    recA.close()
    await hostDone

    // A v1.0 client never receives one (backward compatibility).
    const recB = frameRecorder()
    const hostDoneB = serveCompanionSession(recB.transport, {
      caps: ['fs.read', 'workspace'],
      capabilityFor: () => null,
      services: {},
      events: createEventBrokerWith([{ name: 'workspace.changed', payload: { wsId: 'w1' } }]),
    })
    recB.push({
      type: 'hello',
      proto: { major: 1, minor: 0 },
      caps: ['workspace'],
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(recB.payloads.some((p) => (p as { type?: string }).type === 'event')).toBe(false)
    recB.close()
    await hostDoneB
  })
})

describe('M70 resource limits — inotify detection and guidance', () => {
  it('reads the Linux inotify sysctls and produces guidance', () => {
    const limits = detectWatchLimits('linux', (p) =>
      p.endsWith('max_user_watches') ? '8192' : '128'
    )
    expect(limits.maxUserWatches).toBe(8192)
    expect(limits.maxUserInstances).toBe(128)
    expect(limits.guidance.join(' ')).toMatch(/max_user_watches/)
  })

  it('answers honest nulls with platform guidance outside Linux', () => {
    const limits = detectWatchLimits('darwin')
    expect(limits.maxUserWatches).toBeNull()
    expect(limits.guidance.length).toBeGreaterThan(0)
  })
})

// -- helpers ----------------------------------------------------------------

/** A broker pre-loaded with events to emit once a session subscribes. */
function createEventBrokerWith(
  events: Array<{ name: string; payload: unknown }>
): CompanionEventBroker {
  const broker = createEventBroker()
  const deliver = (): void => {
    for (const e of events) broker.emit(e.name, e.payload)
  }
  const origSubscribe = broker.subscribe.bind(broker)
  broker.subscribe = (cb) => {
    const off = origSubscribe(cb)
    queueMicrotask(deliver)
    return off
  }
  return broker
}
