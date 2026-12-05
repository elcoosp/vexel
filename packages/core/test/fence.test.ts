import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import { fence, maxBacktickRun, unfence } from '../src/fence'

/**
 * M1 (milestones/M1.md) — core/fence test plan:
 *   "Unit: fence with nested fences of length 3–9."
 *   "Property (fast-check): unfence(fence(x)) === x."
 */
describe('core/fence — maxBacktickRun', () => {
  it('measures the longest backtick run', () => {
    expect(maxBacktickRun('')).toBe(0)
    expect(maxBacktickRun('no fences here')).toBe(0)
    expect(maxBacktickRun('`a`')).toBe(1)
    expect(maxBacktickRun('``x```y')).toBe(3)
    expect(maxBacktickRun('```py\ncode\n```')).toBe(3)
    expect(maxBacktickRun('``````')).toBe(6)
  })
})

describe('core/fence — fence picks a run longer than any run in the content', () => {
  it('uses three backticks for plain content', () => {
    expect(fence('print(1)', 'python')).toBe('```python\nprint(1)\n```')
  })

  it('always terminates the body with exactly one newline before the closing run', () => {
    expect(fence('x')).toBe('```\nx\n```')
    expect(fence('x\n')).toBe('```\nx\n\n```')
  })

  it('escapes nested fences of length 3–9 by out-running them', () => {
    for (let n = 3; n <= 9; n++) {
      const inner = '`'.repeat(n) + 'txt\nnested\n' + '`'.repeat(n)
      const out = fence(inner, 'md')
      const open = out.slice(0, out.indexOf('\n'))
      expect(open.startsWith('`'.repeat(n + 1))).toBe(true)
      expect(out).not.toContain('`'.repeat(n + 1) + 'txt')
      expect(unfence(out)).toBe(inner)
    }
  })

  it('keeps the language tag on the opening line only', () => {
    const out = fence('body', 'ts')
    expect(out.startsWith('```ts\n')).toBe(true)
    expect(out.endsWith('```')).toBe(true)
  })
})

describe('core/fence — unfence', () => {
  it('strips the fence and the language line', () => {
    expect(unfence('```python\nprint(1)\n```')).toBe('print(1)')
    expect(unfence('```\nplain\n```')).toBe('plain')
  })

  it('returns the input unchanged when it is not a fenced block', () => {
    expect(unfence('just text')).toBe('just text')
    expect(unfence('```python\nunclosed')).toBe('```python\nunclosed')
  })

  it('round-trips content that itself ends with newlines', () => {
    expect(unfence(fence('a\n\n\n'))).toBe('a\n\n\n')
  })
})

describe('core/fence — property: unfence(fence(x)) === x', () => {
  it('holds for arbitrary unicode strings', () => {
    const arb = fc.string({ minLength: 0, maxLength: 400 })
    fc.assert(
      fc.property(arb, (x) => unfence(fence(x)) === x),
      { numRuns: 500 }
    )
  })

  it('holds for strings full of adversarial backtick runs', () => {
    const run = fc.integer({ min: 1, max: 12 })
    const arb = fc
      .array(
        fc.record({
          run: run,
          text: fc.constantFrom('x', '\n', ' ', '`'),
        }),
        { maxLength: 24 }
      )
      .map((parts) => parts.map((p) => '`'.repeat(p.run) + p.text).join(''))
    fc.assert(
      fc.property(arb, (x) => unfence(fence(x)) === x),
      { numRuns: 300 }
    )
  })
})
