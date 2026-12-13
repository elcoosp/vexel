/**
 * live-context — the M100 core layer (unit tests, RED first).
 *
 * milestones/M100.md scope pinned here (quoted verbatim):
 *   - "Subscription registry tied to thread and pack." — the bounded
 *     `vexel.live-subs/v1` registry: thread keys subscribe relPaths and
 *     packs, record the hash of the LAST ATTACHED version per path, and
 *     carry the per-thread mute (the anti-noise mitigation). Metadata
 *     only — paths and hashes, never file content.
 *   - "Change detection and diff computation vs last attached version." —
 *     a watcher batch (the M70 shape) is matched against the registry:
 *     only subscribed paths nudge, a hash equal to the attached version
 *     stays silent, removals nudge as `removed`, and ignored files never
 *     nudge (the injected ignore matcher — the M70 shared deny machinery).
 *   - "Delta format with explicit headers." / "Respect budgets and scans."
 *     — the delta composer emits `### Delta:` headers over unified hunks,
 *     rides the M18 secret policy and the token estimate, and refuses to
 *     emit a delta past the bounded line budget (the caller falls back to
 *     a full re-attach instead of shipping a truncated — and therefore
 *     lying — delta).
 *
 * ROADMAP.md §14 / M100 acceptance criteria pinned here (quoted where the
 * test enforces them):
 *   - "Delta attachments reproduce current file when applied to the old
 *     version." — the property test: for every generated old/new pair the
 *     composed delta, applied to the old text, reproduces the new text
 *     byte-for-byte.
 *   - "Nudges appear within 2 s of change." — the emission is synchronous
 *     with the watcher batch; `NUDGE_DEADLINE_MS` pins the budget the host
 *     must keep (the companion test asserts the event lands within it).
 *   - "No nudge for ignored files." — the matcher filters the batch before
 *     the registry is consulted; a deny-glob hit never becomes a nudge.
 */
import { describe, expect, it } from 'vitest'
import {
  LIVE_SUBS_SCHEMA,
  LIVE_MAX_THREADS,
  NUDGE_DEADLINE_MS,
  applyLineDelta,
  composeLiveDeltaAttachment,
  computeLineDelta,
  muteThread,
  parseLiveRegistry,
  planLiveNudges,
  recordAttachedVersion,
  serializeLiveRegistry,
  subscribeLive,
  unsubscribeLive,
  emptyLiveRegistry,
  type LiveChange,
} from '../src/live-context.ts'

function change(
  relPath: string,
  hash: string,
  kind: 'changed' | 'removed' = 'changed'
): LiveChange {
  return { relPath, kind, ...(kind === 'changed' ? { hash } : {}) }
}

describe('M100 — "Subscription registry tied to thread and pack."', () => {
  it('subscribes a thread to paths and packs and round-trips the envelope', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 'thread-a', ['src/a.ts', 'src/b.ts'], ['pack-core'], 1000)
    registry = recordAttachedVersion(registry, 'thread-a', 'src/a.ts', 'h1', 1100)
    expect(registry.subs['thread-a']?.relPaths).toEqual(['src/a.ts', 'src/b.ts'])
    expect(registry.subs['thread-a']?.packs).toEqual(['pack-core'])
    expect(registry.subs['thread-a']?.versions['src/a.ts']).toBe('h1')
    const raw = serializeLiveRegistry(registry)
    expect(raw).toContain(LIVE_SUBS_SCHEMA)
    const round = parseLiveRegistry(raw)
    expect(round.subs['thread-a']?.versions['src/a.ts']).toBe('h1')
  })

  it('unsubscribes and mutes per thread (the anti-noise mitigation)', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 'thread-a', ['src/a.ts'], [], 1000)
    registry = muteThread(registry, 'thread-a', true)
    const nudges = planLiveNudges(registry, 'thread-a', [change('src/a.ts', 'h2')], { nowMs: 0 })
    expect(nudges).toEqual([])
    registry = muteThread(registry, 'thread-a', false)
    expect(
      planLiveNudges(registry, 'thread-a', [change('src/a.ts', 'h2')], { nowMs: 0 }).length
    ).toBe(1)
    registry = unsubscribeLive(registry, 'thread-a')
    expect(planLiveNudges(registry, 'thread-a', [change('src/a.ts', 'h2')], { nowMs: 0 })).toEqual(
      []
    )
  })

  it('is bounded and parses fail-closed (a corrupted document never breaks nudges)', () => {
    let registry = emptyLiveRegistry()
    for (let i = 0; i < LIVE_MAX_THREADS + 3; i++) {
      registry = subscribeLive(registry, 't' + String(i), ['a.ts'], [], i)
    }
    expect(Object.keys(registry.subs).length).toBe(LIVE_MAX_THREADS)
    expect(parseLiveRegistry('{broken').subs).toEqual({})
    expect(parseLiveRegistry('{"schema":"wrong","subs":{}}').subs).toEqual({})
  })
})

describe('M100 — change detection ("No nudge for ignored files.")', () => {
  const matcher = { matches: (relPath: string): boolean => relPath.startsWith('dist/') }

  it('ignores deny-matched paths before the registry is consulted', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 'thread-a', ['dist/gen.js', 'src/a.ts'], [], 1000)
    const nudges = planLiveNudges(
      registry,
      'thread-a',
      [change('dist/gen.js', 'h9'), change('src/a.ts', 'h2')],
      { ignore: matcher, nowMs: 0 }
    )
    expect(nudges.length).toBe(1)
    expect(nudges[0]?.relPath).toBe('src/a.ts')
  })

  it('stays silent when the hash matches the last attached version', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 'thread-a', ['src/a.ts'], [], 1000)
    registry = recordAttachedVersion(registry, 'thread-a', 'src/a.ts', 'h1', 1100)
    expect(planLiveNudges(registry, 'thread-a', [change('src/a.ts', 'h1')], { nowMs: 0 })).toEqual(
      []
    )
    const nudges = planLiveNudges(registry, 'thread-a', [change('src/a.ts', 'h2')], { nowMs: 0 })
    expect(nudges[0]?.hasVersion).toBe(true)
    expect(nudges[0]?.kind).toBe('changed')
  })

  it('nudges removals and unsubscribed paths never surface', () => {
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 'thread-a', ['src/a.ts', 'src/gone.ts'], [], 1000)
    registry = recordAttachedVersion(registry, 'thread-a', 'src/gone.ts', 'h1', 1100)
    const nudges = planLiveNudges(
      registry,
      'thread-a',
      [change('src/gone.ts', '', 'removed'), change('other.ts', 'h3')],
      {
        nowMs: 0,
      }
    )
    expect(nudges.map((n) => n.kind)).toEqual(['removed'])
    // Unrelated threads are untouched: detection is per-thread.
    expect(planLiveNudges(registry, 'thread-b', [change('src/a.ts', 'h9')], { nowMs: 0 })).toEqual(
      []
    )
  })
})

describe('M100 — "Delta attachments reproduce current file when applied to the old version."', () => {
  it('the property holds for generated old/new pairs', () => {
    // Deterministic pseudo-random pairs (seeded LCG — no Math.random flake).
    let seed = 42
    const rand = (n: number): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return Math.floor((seed / 4294967296) * n)
    }
    for (let iter = 0; iter < 40; iter++) {
      const base: string[] = []
      for (let i = 0; i < 30 + rand(20); i++)
        base.push('line ' + String(i) + ' — ' + 'x'.repeat(rand(12)))
      const oldText = base.join('\n')
      const mutated = [...base]
      const edits = 1 + rand(6)
      for (let e = 0; e < edits; e++) {
        const op = rand(3)
        const idx = rand(mutated.length)
        if (op === 0) mutated.splice(idx, 1)
        else if (op === 1) mutated.splice(idx, 0, 'inserted ' + String(e) + ' at ' + String(idx))
        else mutated[idx] = 'mutated ' + String(e) + ' at ' + String(idx)
      }
      const newText = mutated.join('\n')
      const delta = computeLineDelta(oldText, newText)
      expect(delta.ok, 'iter ' + String(iter)).toBe(true)
      if (!delta.ok) continue
      const applied = applyLineDelta(oldText, delta.delta)
      expect(applied.ok, 'iter ' + String(iter)).toBe(true)
      if (applied.ok) expect(applied.text, 'iter ' + String(iter)).toBe(newText)
    }
  })

  it('carries the explicit header with the path and version', () => {
    const delta = computeLineDelta('a\nb\nc', 'a\nB\nc')
    expect(delta.ok).toBe(true)
    if (delta.ok) {
      // The raw delta body is unified hunks; the explicit header is added
      // by the composer (asserted below with the path and versions).
      expect(delta.delta.startsWith('@@')).toBe(true)
      expect(delta.added).toBe(1)
      expect(delta.removed).toBe(1)
    }
    const composed = composeLiveDeltaAttachment({
      relPath: 'src/a.ts',
      fromVersion: 'h1',
      toVersion: 'h2',
      deltaText: delta.ok ? delta.delta : '',
    })
    expect(composed.body.startsWith('### Delta: src/a.ts')).toBe(true)
    expect(composed.body).toContain('h1')
    expect(composed.label).toBe('delta-src-a.ts.md')
  })

  it('identical versions produce an empty delta (nothing to re-attach)', () => {
    const delta = computeLineDelta('same\n', 'same\n')
    expect(delta.ok).toBe(true)
    if (delta.ok) expect(delta.delta).toBe('')
  })

  it('refuses oversized inputs honestly (the caller falls back to a full re-attach)', () => {
    const big = Array.from({ length: 3000 }, (_, i) => 'line ' + String(i)).join('\n')
    const delta = computeLineDelta(big, big + '\nextra')
    expect(delta.ok).toBe(false)
    if (!delta.ok) expect(delta.reason).toContain('full re-attach')
    // An unparseable delta refuses instead of corrupting the file.
    expect(applyLineDelta('a\n', 'not a delta').ok).toBe(false)
  })
})

describe('M100 — "Nudges appear within 2 s of change." (the budget pin)', () => {
  it('exposes the deadline and the watcher-batch emission stays inside it', () => {
    expect(NUDGE_DEADLINE_MS).toBe(2000)
    // The emission path is synchronous (the host calls planLiveNudges and
    // publishes in the same batch handling tick) — the deadline pin is the
    // constant the companion test asserts against.
    const started = Date.now()
    let registry = emptyLiveRegistry()
    registry = subscribeLive(registry, 't', ['src/a.ts'], [], 0)
    const nudges = planLiveNudges(registry, 't', [change('src/a.ts', 'h2')], { nowMs: 0 })
    expect(Date.now() - started).toBeLessThan(NUDGE_DEADLINE_MS)
    expect(nudges.length).toBe(1)
  })
})
