import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import { makeWritePlan, unifiedDiff, validateWritePlan } from '../src/write-plan'

/**
 * M17 (milestones/M17.md) — safe write pipeline: the pure core half.
 *
 * Scope pinned here, quoted from milestones/M17.md:
 *   "`WritePlan {path, before?, after, mode}` produced in core; pure
 *    `validate(plan, policy)` returns allow/deny/needs-confirm with reasons."
 *
 * Acceptance criterion pinned here, quoted from milestones/M17.md:
 *   "Overwriting an existing file always shows a diff and requires
 *    confirmation."
 * (the diff itself is `unifiedDiff`; the bridge enforces the verdict)
 */
describe('core/write-plan — makeWritePlan (M17 plan shape)', () => {
  it('creates create-plans for null before and overwrite-plans otherwise', () => {
    const create = makeWritePlan('src/new.ts', 'export const a = 1\n', null)
    expect(create).toEqual({
      relPath: 'src/new.ts',
      before: null,
      after: 'export const a = 1\n',
      mode: 'create',
    })
    const overwrite = makeWritePlan('src/new.ts', 'export const b = 2\n', 'export const a = 1\n')
    expect(overwrite.mode).toBe('overwrite')
    expect(overwrite.before).toBe('export const a = 1\n')
  })
})

describe('core/write-plan — validateWritePlan (allow / deny / needs-confirm with reasons)', () => {
  const base = makeWritePlan('src/app.ts', 'export const x = 1\n', null)

  it('allows a clean create inside policy', () => {
    const res = validateWritePlan(base, {})
    expect(res.verdict).toBe('allow')
    expect(res.reasons).toEqual([])
  })

  it('needs confirmation for every overwrite (never silently replaces)', () => {
    const overwrite = makeWritePlan('src/app.ts', 'v2\n', 'v1\n')
    const res = validateWritePlan(overwrite, {})
    expect(res.verdict).toBe('needs-confirm')
    expect(res.reasons.join(' ')).toMatch(/overwrite/i)
  })

  it('denies readonly workspaces with the policy reason', () => {
    const res = validateWritePlan(base, { readonly: true })
    expect(res.verdict).toBe('deny')
    expect(res.reasons.join(' ')).toMatch(/readonly/i)
  })

  it('denies the shared SEC-06 write matrix (deny list lives in one place)', () => {
    const hook = makeWritePlan('.git/hooks/pre-commit', '#!/bin/sh\n', null)
    const res = validateWritePlan(hook, {})
    expect(res.verdict).toBe('deny')
    expect(res.reasons.join(' ')).toMatch(/deny/)
  })

  it('honours extra deny globs from the workspace policy file', () => {
    const generated = makeWritePlan('generated/out.ts', 'x\n', null)
    const res = validateWritePlan(generated, { denyGlobs: ['generated/**'] })
    expect(res.verdict).toBe('deny')
    expect(validateWritePlan(generated, {}).verdict).toBe('allow')
  })

  it('denies writes over max_file_size (byte-exact boundary)', () => {
    const big = makeWritePlan('src/big.ts', 'x'.repeat(11), null)
    expect(validateWritePlan(big, { maxFileBytes: 10 }).verdict).toBe('deny')
    expect(validateWritePlan(big, { maxFileBytes: 11 }).verdict).toBe('allow')
  })

  it('collects every reason on combined violations (deny wins over needs-confirm)', () => {
    const overwrite = makeWritePlan('src/app.ts', 'x'.repeat(20), 'v1\n')
    const res = validateWritePlan(overwrite, { readonly: true, maxFileBytes: 10 })
    expect(res.verdict).toBe('deny')
    expect(res.reasons.length).toBe(3)
  })
})

describe('core/write-plan — unifiedDiff (the overwrite preview)', () => {
  it('returns an empty diff for identical content', () => {
    expect(unifiedDiff('same\n', 'same\n')).toBe('')
  })

  it('renders an addition hunk with the context window', () => {
    const before = ['a', 'b', 'c'].join('\n') + '\n'
    const after = ['a', 'b', 'NEW', 'c'].join('\n') + '\n'
    const diff = unifiedDiff(before, after)
    expect(diff).toContain('@@')
    expect(diff).toContain('+NEW')
    expect(diff.split('\n').some((l) => l.startsWith(' '))).toBe(true)
  })

  it('renders removals and modifications with - and + lines', () => {
    const diff = unifiedDiff('old line\nkeep\n', 'new line\nkeep\n')
    expect(diff).toContain('-old line')
    expect(diff).toContain('+new line')
    expect(diff).toContain(' keep')
  })

  it('labels the hunks with the caller labels (default a/ and b/)', () => {
    const diff = unifiedDiff('a\n', 'b\n', { fromLabel: 'a/src/app.ts', toLabel: 'b/src/app.ts' })
    expect(diff.startsWith('--- a/src/app.ts')).toBe(true)
    expect(diff).toContain('+++ b/src/app.ts')
  })

  it('notes a missing trailing newline instead of inventing one', () => {
    const diff = unifiedDiff('no newline', 'no newline\n')
    expect(diff).toContain('\\ No newline at end of file')
  })

  it('property: diffing identical content never produces hunks', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (text) => {
        expect(unifiedDiff(text, text)).toBe('')
      }),
      { numRuns: 100 }
    )
  })
})
