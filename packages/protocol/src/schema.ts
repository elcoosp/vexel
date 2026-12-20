/**
 * protocol/schema — a zero-dependency validation DSL for the typed RPC
 * protocol.
 *
 * M2 (milestones/M2.md): "a ~2 kB zero-dep schema DSL (s.object,
 * s.string().max(), s.union) that compiles to validators and TypeScript
 * types." Validators return issues with element/field paths; the inferred
 * types ride the generic parameter so call sites stay fully typed.
 */

export interface ValidationIssue {
  path: string
  message: string
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] }

export interface Schema<T> {
  readonly kind: string
  validate(value: unknown): ValidationResult<T>
}

/** Extract the validated type of a schema. */
export type Infer<S extends Schema<unknown>> = S extends Schema<infer U> ? U : never

function err<T>(issues: ValidationIssue[]): ValidationResult<T> {
  return { ok: false, issues }
}

function childPath(path: string, key: string): string {
  return path === '' ? key : path + '.' + key
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export interface StringSchema extends Schema<string> {
  min(n: number): StringSchema
  max(n: number): StringSchema
}

export function stringSchema(): StringSchema {
  const make = (minLen: number | null, maxLen: number | null): StringSchema => ({
    kind: 'string',
    min: (n) => make(n, maxLen),
    max: (n) => make(minLen, n),
    validate: (value) => {
      if (typeof value !== 'string') return err([{ path: '', message: 'expected string' }])
      if (minLen !== null && value.length < minLen) {
        return err([{ path: '', message: 'shorter than ' + minLen }])
      }
      if (maxLen !== null && value.length > maxLen) {
        return err([{ path: '', message: 'longer than ' + maxLen }])
      }
      return { ok: true, value }
    },
  })
  return make(null, null)
}

export function numberSchema(): Schema<number> {
  return {
    kind: 'number',
    validate: (value) =>
      typeof value === 'number' && Number.isFinite(value)
        ? { ok: true, value }
        : err([{ path: '', message: 'expected finite number' }]),
  }
}

export function booleanSchema(): Schema<boolean> {
  return {
    kind: 'boolean',
    validate: (value) =>
      typeof value === 'boolean'
        ? { ok: true, value }
        : err([{ path: '', message: 'expected boolean' }]),
  }
}

export function unknownSchema(): Schema<unknown> {
  return { kind: 'unknown', validate: (value) => ({ ok: true, value }) }
}

export function literalSchema<T extends string | number | boolean | null>(expected: T): Schema<T> {
  return {
    kind: 'literal',
    validate: (value) =>
      value === expected
        ? { ok: true, value: expected }
        : err([{ path: '', message: 'expected ' + String(expected) }]),
  }
}

export function arraySchema<T>(element: Schema<T>): Schema<T[]> {
  return {
    kind: 'array',
    validate: (value) => {
      if (!Array.isArray(value)) return err([{ path: '', message: 'expected array' }])
      const out: T[] = []
      const issues: ValidationIssue[] = []
      for (let i = 0; i < value.length; i++) {
        const res = element.validate(value[i])
        if (res.ok) out.push(res.value)
        else {
          for (const issue of res.issues) {
            const child = issue.path === '' ? String(i) : childPath(String(i), issue.path)
            issues.push({ path: child, message: issue.message })
          }
        }
      }
      if (issues.length > 0) return err(issues)
      return { ok: true, value: out }
    },
  }
}

export function recordSchema<T>(valueSchema: Schema<T>): Schema<Record<string, T>> {
  return {
    kind: 'record',
    validate: (value) => {
      if (!isPlainObject(value)) return err([{ path: '', message: 'expected object' }])
      const out: Record<string, T> = {}
      for (const [key, v] of Object.entries(value)) {
        const res = valueSchema.validate(v)
        if (!res.ok) return err([{ path: key, message: 'invalid value' }])
        out[key] = res.value
      }
      return { ok: true, value: out }
    },
  }
}

type ObjectShape = Record<string, Schema<unknown>>

/**
 * The `s.optional(...)` wrapper's type. Declaring it as an interface lets the
 * object inference below tell optional keys from required ones.
 */
export interface OptionalSchema<T> extends Schema<T> {
  readonly kind: 'optional'
}

type RequiredObjectKeys<Shape extends ObjectShape> = {
  [K in keyof Shape as Shape[K] extends OptionalSchema<unknown> ? never : K]: Infer<Shape[K]>
}

type OptionalObjectKeys<Shape extends ObjectShape> = {
  [K in keyof Shape as Shape[K] extends OptionalSchema<unknown> ? K : never]?: Infer<Shape[K]>
}

/**
 * Object inference that PRESERVES optional keys. The mapped form
 * `{ [K in keyof Shape]: Infer<Shape[K]> }` made every key required
 * (present, possibly undefined), which forced callers to spell
 * `ws: undefined` on untouched optional fields (M81 documented the wart
 * when it left the fs.writeConfirm `ws` selector undeclared on purpose).
 * Optional keys now infer as true `?` keys, so an optional selector can be
 * DECLARED in the catalogue without breaking the existing callers.
 */
export type InferObject<Shape extends ObjectShape> = RequiredObjectKeys<Shape> &
  OptionalObjectKeys<Shape>

export function objectSchema<Shape extends ObjectShape>(shape: Shape): Schema<InferObject<Shape>> {
  return {
    kind: 'object',
    validate: (value) => {
      if (!isPlainObject(value)) return err([{ path: '', message: 'expected object' }])
      const out: Record<string, unknown> = {}
      const issues: ValidationIssue[] = []
      for (const [key, schema] of Object.entries(shape)) {
        const present = key in value
        if (!present && schema.kind === 'optional') continue
        if (!present) {
          issues.push({ path: key, message: 'missing required field' })
          continue
        }
        const res = schema.validate(value[key])
        if (res.ok) out[key] = res.value
        else {
          for (const issue of res.issues) {
            const child = issue.path === '' ? key : childPath(key, issue.path)
            issues.push({ path: child, message: issue.message })
          }
        }
      }
      if (issues.length > 0) return err(issues)
      return { ok: true, value: out as InferObject<Shape> }
    },
  }
}

/**
 * The optional wrapper. The declared schema type carries `T | undefined`
 * (the undefined branch is the "absent" answer) while the interface marker
 * stays `'optional'` — the object inference reads that marker to give the
 * key a true `?` modifier.
 */
export function optionalSchema<T>(inner: Schema<T>): OptionalSchema<T | undefined> {
  return {
    kind: 'optional',
    validate: (value) =>
      value === undefined ? { ok: true, value: undefined } : inner.validate(value),
  }
}

function unionValidator(options: Array<Schema<unknown>>): Schema<unknown> {
  return {
    kind: 'union',
    validate: (value) => {
      let firstIssues: ValidationIssue[] = []
      for (const option of options) {
        const res = option.validate(value)
        if (res.ok) return res
        if (firstIssues.length === 0) firstIssues = res.issues
      }
      return err(
        firstIssues.length > 0 ? firstIssues : [{ path: '', message: 'no union branch matched' }]
      )
    },
  }
}

export function unionSchema<A, B>(a: Schema<A>, b: Schema<B>): Schema<A | B>
export function unionSchema<A, B, C>(a: Schema<A>, b: Schema<B>, c: Schema<C>): Schema<A | B | C>
export function unionSchema<A, B, C, D>(
  a: Schema<A>,
  b: Schema<B>,
  c: Schema<C>,
  d: Schema<D>
): Schema<A | B | C | D>
export function unionSchema(...options: Array<Schema<unknown>>): Schema<unknown> {
  return unionValidator(options)
}

/**
 * The DSL namespace. `s.union(a, b)` infers `Schema<A | B>` because every
 * `Schema<T>` is assignable to `Schema<never>` (covariant phantom).
 */
export const s = {
  string: stringSchema,
  number: numberSchema,
  boolean: booleanSchema,
  unknown: unknownSchema,
  literal: literalSchema,
  array: arraySchema,
  record: recordSchema,
  object: objectSchema,
  optional: optionalSchema,
  union: unionSchema,
}
