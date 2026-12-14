/**
 * M117 (milestones/M117.md) — the answer grounding surface (the extension
 * half, unit level).
 *
 *   "Check code answers against the workspace index and flag references
 *    to files, symbols and imports that do not exist." / "Annotations are
 *    non-blocking."
 *
 * Pinned here: the wire-first checker (groundBlocks) with its honest
 * degradation — a failed `grounding.check` call answers
 * `skipped: 'no-index'` for that block ONLY (one broken block never
 * poisons the others), an unsupported language answers
 * `language-unsupported` without a wire call, and a definitive result
 * rides the wire shape verbatim. The engine itself (extraction,
 * resolution, precision, the seeded eval) is pinned in
 * packages/core/test/answer-grounding.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import { groundBlocks, GROUNDING_FOOTER_CLASS } from '../../src/features/answer-grounding'
import type { FeatureContext } from '../../src/features/host'

type Rpc = FeatureContext['rpc']

const ANNOTATION = {
  kind: 'unknown-import' as const,
  line: 1,
  text: './ghost-util.ts',
  message: "'./ghost-util.ts' does not resolve to a workspace file.",
  confidence: 'high' as const,
  suggestion: null,
}

function okResult(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    ok: true,
    language: 'ts',
    skipped: false,
    skipReason: null,
    checked: 2,
    annotations: [ANNOTATION],
    truncated: false,
    elapsedMs: 1.5,
    ...overrides,
  }
}

function fakeRpc(
  handler: (name: string, payload: Record<string, unknown>) => Promise<unknown>
): Rpc {
  return handler as unknown as Rpc
}

describe('M117 groundBlocks (wire-first, honest degradation)', () => {
  it('rides the wire and returns the result verbatim', async () => {
    const calls: Array<{ name: string; payload: Record<string, unknown> }> = []
    const rpc = fakeRpc(async (name, payload) => {
      calls.push({ name, payload })
      return { ok: true, value: okResult() }
    })
    const results = await groundBlocks(rpc, [
      { path: 'src/app.ts', code: "import { x } from './ghost-util.ts'" },
    ])
    expect(calls.length).toBe(1)
    expect(calls[0]?.name).toBe('grounding.check')
    expect(calls[0]?.payload['ws']).toBeUndefined()
    expect(results.get(0)).toEqual(okResult())
  })

  it('degrades a failed call to no-index for THAT block only', async () => {
    let calls = 0
    const rpc = fakeRpc(async () => {
      calls += 1
      if (calls === 1) throw new Error('companion down')
      return { ok: true, value: okResult() }
    })
    const results = await groundBlocks(rpc, [
      { path: 'src/a.ts', code: 'const a = 1' },
      { path: 'src/b.py', code: 'import requests' },
    ])
    expect(calls).toBe(2)
    expect(results.get(0)?.skipped).toBe(true)
    expect(results.get(0)?.skipReason).toBe('no-index')
    expect(results.get(1)?.skipped).toBe(false)
    expect(results.get(1)?.annotations.length).toBe(1)
  })

  it('answers language-unsupported without a wire call', async () => {
    const rpc = vi.fn()
    const results = await groundBlocks(rpc as unknown as Rpc, [
      { path: 'notes.md', code: '# not code' },
      { lang: 'yaml', code: 'key: value' },
    ])
    expect(rpc).not.toHaveBeenCalled()
    expect(results.get(0)?.skipReason).toBe('language-unsupported')
    expect(results.get(1)?.skipReason).toBe('language-unsupported')
  })

  it('detects the language from the language-* class token', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const rpc = fakeRpc(async (_name, payload) => {
      payloads.push(payload)
      return { ok: true, value: okResult() }
    })
    await groundBlocks(rpc, [{ lang: 'language-python', code: 'import requests' }])
    expect(payloads.length).toBe(1)
  })

  it('an error result degrades to no-index (never throws)', async () => {
    const rpc = fakeRpc(async () => ({ ok: false }) as unknown as never)
    const results = await groundBlocks(rpc, [{ path: 'src/a.ts', code: 'const a = 1' }])
    expect(results.get(0)?.skipped).toBe(true)
    expect(results.get(0)?.skipReason).toBe('no-index')
  })

  it('exposes the footer marker class the DOM renderer replaces', () => {
    expect(GROUNDING_FOOTER_CLASS).toBe('vexel-grounding-footer')
  })
})
