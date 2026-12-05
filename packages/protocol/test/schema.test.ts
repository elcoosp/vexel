import { describe, expect, expectTypeOf, it } from 'vitest'

import { s } from '../src/schema'

/**
 * M2 (milestones/M2.md) — schema DSL acceptance:
 *   "Create packages/protocol with a ~2 kB zero-dep schema DSL (s.object,
 *    s.string().max(), s.union) that compiles to validators and TypeScript types."
 */
describe('protocol/schema — primitives', () => {
  it('validates strings with max/min constraints', () => {
    const str = s.string().max(5)
    expect(str.validate('ok')).toEqual({ ok: true, value: 'ok' })
    expect(str.validate('too long')).toMatchObject({ ok: false })
    expect(str.validate(42)).toMatchObject({ ok: false, issues: [{ path: '' }] })
    const bounded = s.string().min(2).max(4)
    expect(bounded.validate('a').ok).toBe(false)
    expect(bounded.validate('abc').ok).toBe(true)
  })

  it('validates numbers and booleans', () => {
    expect(s.number().validate(1.5)).toEqual({ ok: true, value: 1.5 })
    expect(s.number().validate('1').ok).toBe(false)
    expect(s.boolean().validate(true)).toEqual({ ok: true, value: true })
    expect(s.boolean().validate(0).ok).toBe(false)
  })

  it('literal and unknown accept exactly what they promise', () => {
    expect(s.literal('a').validate('a')).toEqual({ ok: true, value: 'a' })
    expect(s.literal('a').validate('b').ok).toBe(false)
    expect(s.unknown().validate(Symbol('anything')).ok).toBe(true)
  })
})

describe('protocol/schema — composition', () => {
  it('s.object validates known keys, ignores extras, infers types', () => {
    const shape = s.object({ dir: s.string(), query: s.optional(s.string()) })
    const good = shape.validate({ dir: 'src', query: 'x', extra: 1 })
    expect(good).toEqual({ ok: true, value: { dir: 'src', query: 'x' } })
    expect(shape.validate({}).ok).toBe(false)
    expect(shape.validate({ dir: 1 }).ok).toBe(false)
    expect(shape.validate('not an object').ok).toBe(false)
    if (good.ok) {
      expectTypeOf(good.value.dir).toBeString()
      expectTypeOf(good.value.query).toEqualTypeOf<string | undefined>()
    }
  })

  it('reports the failing path inside nested objects and arrays', () => {
    const shape = s.object({
      files: s.array(s.object({ relPath: s.string().max(4) })),
    })
    const res = shape.validate({ files: [{ relPath: 'ok' }, { relPath: 'way too long' }] })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.issues.some((i) => i.path === 'files.1.relPath')).toBe(true)
    }
  })

  it('s.union tries alternatives in order', () => {
    const u = s.union(s.literal('browse'), s.literal('pack'), s.number())
    expect(u.validate('browse')).toEqual({ ok: true, value: 'browse' })
    expect(u.validate('pack')).toEqual({ ok: true, value: 'pack' })
    expect(u.validate(7)).toEqual({ ok: true, value: 7 })
    expect(u.validate(true).ok).toBe(false)
    const picked = u.validate('browse')
    if (picked.ok) {
      expectTypeOf(picked.value).toEqualTypeOf<'browse' | 'pack' | number>()
    }
  })

  it('s.record validates arbitrary key maps', () => {
    const rec = s.record(s.number())
    expect(rec.validate({ a: 1, b: 2 })).toEqual({ ok: true, value: { a: 1, b: 2 } })
    expect(rec.validate({ a: 'x' }).ok).toBe(false)
  })

  it('never throws on hostile input', () => {
    const shape = s.object({ a: s.array(s.string()) })
    for (const v of [null, undefined, 0, () => {}, Symbol('x'), { a: new Date() }, [], 'x']) {
      expect(() => shape.validate(v)).not.toThrow()
    }
  })
})
