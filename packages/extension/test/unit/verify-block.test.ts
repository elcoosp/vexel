/**
 * M118 (milestones/M118.md) — the Verify action surface (the extension
 * half, unit level).
 *
 *   "Offer a Verify action that typechecks/compiles/lints a snippet in an
 *    isolated temp workspace and reports results next to the block."
 *
 * Pinned here: the wire-first runner (verifyBlock) with its honest
 * degradation — a failed `verify.block` call answers the `unavailable`
 * badge for that block ONLY (nothing ran, and the footer says so), and a
 * definitive result rides the wire shape verbatim. The engine itself
 * (recipes, overlay grammar, limits, cache keys) is pinned in
 * packages/core/test/verify-block.test.ts; the executor in
 * packages/companion/test/verify.unit.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { cardVerifyLanguage, verifyBlock } from '../../src/features/verify-block'
import type { FeatureContext } from '../../src/features/host'

type Rpc = FeatureContext['rpc']

function fakeRpc(
  handler: (name: string, payload: Record<string, unknown>) => Promise<unknown>
): Rpc {
  return handler as unknown as Rpc
}

describe('M118 cardVerifyLanguage (the trigger mounts only where a recipe exists)', () => {
  it('maps the fence tokens to the verify languages', () => {
    expect(cardVerifyLanguage({ lang: 'language-ts', code: 'const x = 1' })).toBe('ts')
    expect(cardVerifyLanguage({ lang: 'language-python', code: 'x = 1' })).toBe('python')
    expect(cardVerifyLanguage({ lang: 'language-rust', code: 'fn main() {}' })).toBe('rust')
    expect(cardVerifyLanguage({ lang: 'language-go', code: 'package main' })).toBe('go')
    expect(cardVerifyLanguage({ lang: 'language-markdown', code: '# hi' })).toBe(null)
    expect(cardVerifyLanguage({ lang: null, code: 'const x = 1' })).toBe(null)
  })
})

describe('M118 verifyBlock (wire-first, honest degradation)', () => {
  it('rides the wire and returns the result verbatim', async () => {
    const result = {
      ok: true,
      language: 'ts',
      status: 'pass',
      exitCode: 0,
      findings: [],
      truncated: false,
      cached: false,
      durationMs: 4210,
      elapsedMs: 4300,
      toolchain: 'tsc',
    }
    const calls: Array<{ name: string; payload: Record<string, unknown> }> = []
    const rpc = fakeRpc(async (name, payload) => {
      calls.push({ name, payload })
      return { ok: true, value: result }
    })
    const res = await verifyBlock(rpc, { lang: 'language-ts', code: 'const x = 1\n' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.name).toBe('verify.block')
    expect(calls[0]?.payload['language']).toBe('ts')
    expect(res).toEqual(result)
  })

  it('a failed wire call degrades to the unavailable badge for that block only', async () => {
    const rpc = fakeRpc(async () => {
      throw new Error('companion gone')
    })
    const res = await verifyBlock(rpc, { lang: 'language-python', code: 'x = 1\n' })
    expect(res.status).toBe('unavailable')
    expect(res.findings).toEqual([])
    expect(res.language).toBe('python')
  })

  it('a not-ok wire answer degrades the same way', async () => {
    const rpc = fakeRpc(async () => ({ ok: false }))
    const res = await verifyBlock(rpc, { lang: 'language-rust', code: 'fn main() {}' })
    expect(res.status).toBe('unavailable')
  })
})

describe('M118 the kill switch surface contract (registry shape)', () => {
  it('the trigger is user-initiated: the runner never fires without a click (import shape pin)', async () => {
    // The surface module exports ONLY the explicit pieces the registry
    // and the tests use — no turn-completion auto-run for verify: the
    // spawn is always a deliberate click (the M76 "never executing
    // without consent" discipline rides the trigger).
    const mod = await import('../../src/features/verify-block')
    expect(typeof mod.initVerifyBlock).toBe('function')
    expect(typeof mod.renderVerifyFooter).toBe('function')
    expect(mod.VERIFY_FOOTER_CLASS).toBe('vexel-verify-footer')
    expect(mod.VERIFY_TRIGGER_CLASS).toBe('vexel-verify-trigger')
    expect(mod.verifyBadgeLabel('timeout')).toBeTruthy()
  })
})
