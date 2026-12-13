/**
 * live-context-host — the M100 companion host (unit tests).
 *
 * milestones/M100.md scope pinned here (quoted verbatim):
 *   - "Subscription registry tied to thread and pack." — the live.*
 *     routes mutate the daemon-side registry through the REAL
 *     ServiceHost.dispatch (the M74 grant gate rides every mutating flow).
 *   - "Change detection ... vs last attached version." — a watcher batch
 *     through `onWatchBatch` nudges only subscribed, changed, non-ignored
 *     paths; the hash match against the attached version stays silent.
 *   - "UI nudge: N files changed since attached" — the emission is
 *     synchronous with the batch tick: the event lands well inside the
 *     M100 "Nudges appear within 2 s of change." budget (the host exposes
 *     the deadline; this test measures the actual gap).
 */
import { describe, expect, it } from 'vitest'
import {
  createLiveContextHost,
  liveRegistryFromRaw,
  liveRegistryToRaw,
} from '../src/live-context-host.ts'
import { createServiceHost } from '../src/services/index.ts'
import { createPolicyStore } from '../src/policy.ts'
import { emptyLiveRegistry, subscribeLive } from '@vexel/core'

const WORKSPACES = [
  {
    id: 'ws-1',
    name: 'demo',
    path: '/tmp/vexel-m100-' + String(process.pid),
    addedAt: '2027-04-02T00:00:00.000Z',
    caps: ['fs.read', 'search', 'git', 'index', 'workspace'],
  },
]

const IGNORE = { matches: (relPath: string): boolean => relPath.startsWith('dist/') }

describe('M100 — the live-context host (subscriptions + batch detection)', () => {
  it('nudges within the deadline and never for ignored paths', () => {
    const nudges: unknown[] = []
    const host = createLiveContextHost({
      onNudge: (n) => nudges.push(n),
      ignore: IGNORE,
      now: () => 5_000,
    })
    host.subscribe('thread-a', ['src/a.ts', 'dist/gen.js'], ['pack-core'])
    host.attach('thread-a', 'src/a.ts', 'h1')
    const started = Date.now()
    const count = host.onWatchBatch('ws-1', ['src/a.ts', 'dist/gen.js', 'src/b.ts'], (relPath) =>
      relPath === 'src/b.ts' ? undefined : 'h' + relPath.length
    )
    const elapsed = Date.now() - started
    // src/a.ts hash differs from h1 → changed; dist/gen.js is ignored;
    // src/b.ts vanished → removed (it is NOT subscribed → silent).
    expect(count).toBe(1)
    expect(nudges.length).toBe(1)
    expect((nudges[0] as Array<{ relPath: string }>)[0]?.relPath).toBe('src/a.ts')
    expect(elapsed).toBeLessThan(host.deadlineMs)
    expect(host.deadlineMs).toBe(2000)
  })

  it('a hash equal to the attached version stays silent; mute silences the thread', () => {
    let seen = 0
    const host = createLiveContextHost({ onNudge: () => seen++, now: () => 0 })
    host.subscribe('t', ['src/a.ts'], [])
    host.attach('t', 'src/a.ts', 'same')
    expect(host.onWatchBatch('ws', ['src/a.ts'], () => 'same')).toBe(0)
    host.setMuted('t', true)
    expect(host.onWatchBatch('ws', ['src/a.ts'], () => 'changed')).toBe(0)
    expect(seen).toBe(0)
    host.setMuted('t', false)
    expect(host.onWatchBatch('ws', ['src/a.ts'], () => 'changed')).toBe(1)
  })

  it('the registry round-trips through the persistence helpers', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 't', ['a.ts'], ['p'], 1)
    const raw = liveRegistryToRaw(registry)
    expect(liveRegistryFromRaw(raw).subs['t']?.packs).toEqual(['p'])
    expect(liveRegistryFromRaw(undefined).subs).toEqual({})
  })
})

describe('M100 — the live.* wire routes through the real service host', () => {
  it('subscribe → attach → the host state reflects the wire calls', async () => {
    const nudges: unknown[] = []
    const live = createLiveContextHost({ onNudge: (n) => nudges.push(n), now: () => 1_000 })
    // The M74 gate is armed by mounting the policy store: the enforced
    // mutating flows refuse without a matching grant (E_GRANT).
    const services = createServiceHost({
      workspaces: WORKSPACES,
      liveContexts: live,
      policy: createPolicyStore(null),
    })
    // The live.* routes ride the `workspace` capability alone: subscribe /
    // attach mutate METADATA-ONLY registry state (paths + hashes — no fs,
    // no exec, no process), so they are not M74 power flows (the same
    // shape as workspace.watch). The composed deltas still pass the M18
    // secret scan in the core composer.
    const ok = await services.dispatch({
      method: 'live.subscribe',
      params: { threadKey: 't', relPaths: ['src/a.ts'], packs: ['pack-core'] },
      caps: ['workspace'],
      signal: new AbortController().signal,
    })
    expect(ok).toMatchObject({ ok: true })
    await services.dispatch({
      method: 'live.attach',
      params: { threadKey: 't', relPath: 'src/a.ts', hash: 'h1' },
      caps: ['workspace'],
      signal: new AbortController().signal,
    })
    expect(live.registry().subs['t']?.relPaths).toEqual(['src/a.ts'])
    expect(live.registry().subs['t']?.versions['src/a.ts']).toBe('h1')
    // The watcher batch → the nudge event fires inside the deadline.
    live.onWatchBatch('ws-1', ['src/a.ts'], () => 'h2')
    expect(nudges.length).toBe(1)
    // Unsubscribe silences everything.
    await services.dispatch({
      method: 'live.unsubscribe',
      params: { threadKey: 't' },
      caps: ['workspace'],
      signal: new AbortController().signal,
    })
    expect(live.onWatchBatch('ws-1', ['src/a.ts'], () => 'h3')).toBe(0)
  })
})
