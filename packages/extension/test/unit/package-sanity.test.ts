/**
 * M119 (milestones/M119.md) — the package sanity surface (the extension
 * half, unit level).
 *
 *   "Check dependencies suggested in answers against registries and
 *    local lockfiles" / "No registry calls without opt-in."
 *
 * Pinned here: the wire-first checker (checkAnswerPackages) with its
 * silence degradation — a failed `packages.check` call answers null
 * (the surface renders nothing), a clean answer (flagged = 0) answers
 * null too (no chrome without findings), and the network opt-in rides
 * the request ONLY when the user turned it on (default OFF — the
 * payload carries no allowNetwork key without it). The engine itself
 * (parsers, heuristics, the ≥ 95% seeded corpus) is pinned in
 * packages/core/test/package-sanity.test.ts; the lockfile + egress
 * proof in packages/companion/test/package-sanity.unit.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  checkAnswerPackages,
  sanityVerdictLabel,
  PACKAGE_SANITY_FOOTER_CLASS,
} from '../../src/features/package-sanity'
import type { FeatureContext } from '../../src/features/host'

type Rpc = FeatureContext['rpc']

function fakeRpc(
  handler: (name: string, payload: Record<string, unknown>) => Promise<unknown>
): Rpc {
  return handler as unknown as Rpc
}

function wireResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    mode: 'offline',
    checked: 2,
    flagged: 1,
    findings: [
      {
        name: 'lodashes',
        ecosystem: 'npm',
        verdict: 'typosquat',
        evidence: [
          '"lodashes" is 1 edit(s) from the popular "lodash" and no registry data is available (offline mode, no opt-in) to confirm it — verify the spelling.',
        ],
        alternatives: ['lodash'],
      },
    ],
    ...overrides,
  }
}

describe('M119 checkAnswerPackages (wire-first, offline by construction)', () => {
  it('rides the wire with allowNetwork FALSE by default (no opt-in)', async () => {
    const calls: Array<{ name: string; payload: Record<string, unknown> }> = []
    const rpc = fakeRpc(async (name, payload) => {
      calls.push({ name, payload })
      return { ok: true, value: wireResult() }
    })
    const res = await checkAnswerPackages(rpc, 'npm install lodashes', false)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.name).toBe('packages.check')
    expect(calls[0]?.payload['allowNetwork']).toBe(false)
    expect(res).not.toBe(null)
    expect(res?.flagged).toBe(1)
  })

  it('the network opt-in rides the request only when the user turned it on', async () => {
    const calls: Array<Record<string, unknown>> = []
    const rpc = fakeRpc(async (_name, payload) => {
      calls.push(payload)
      return { ok: true, value: wireResult() }
    })
    await checkAnswerPackages(rpc, 'npm install lodashes', true)
    expect(calls[0]?.['allowNetwork']).toBe(true)
  })

  it('a clean answer answers null (no chrome without findings)', async () => {
    const rpc = fakeRpc(async () => ({ ok: true, value: wireResult({ flagged: 0, findings: [] }) }))
    expect(await checkAnswerPackages(rpc, 'const x = 1', false)).toBe(null)
  })

  it('a failed wire call degrades to silence', async () => {
    const rpc = fakeRpc(async () => {
      throw new Error('companion gone')
    })
    expect(await checkAnswerPackages(rpc, 'npm install lodashes', false)).toBe(null)
    const notOk = fakeRpc(async () => ({ ok: false }))
    expect(await checkAnswerPackages(notOk, 'npm install lodashes', false)).toBe(null)
  })

  it('empty text never rides the wire', async () => {
    let calls = 0
    const rpc = fakeRpc(async () => {
      calls += 1
      return { ok: true, value: wireResult() }
    })
    expect(await checkAnswerPackages(rpc, '   ', false)).toBe(null)
    expect(calls).toBe(0)
  })
})

describe('M119 the verdict vocabulary', () => {
  it('labels every verdict the engine answers', () => {
    for (const verdict of [
      'nonexistent',
      'typosquat',
      'very-new',
      'low-usage',
      'deprecated',
      'license-blocked',
      'unknown',
      'ok',
    ]) {
      expect(sanityVerdictLabel(verdict).length).toBeGreaterThan(0)
    }
    expect(PACKAGE_SANITY_FOOTER_CLASS).toBe('vexel-package-sanity-footer')
  })
})
