/**
 * M45 (milestones/M45.md) — Context packs: saved, named, refreshable
 * bundles.
 *
 * Acceptance criteria pinned here, quoted from milestones/M45.md:
 *   "Re-attaching a pack reproduces the same selection rules." —
 *     packToPlanInput maps a pack to the M43 planner input; the property
 *     below pins the round-trip through the share format (serialize →
 *     parse → plan) to the exact same selection rules.
 *   "Staleness detection accurate." — computePackFreshness classifies
 *     unchanged/changed/missing files against the attached snapshot and
 *     flags the M45 risk mitigation: "force confirm if > 20% changed".
 *   "Export contains no file content." — the share format carries only
 *     selection rules; a body marker can never appear (property).
 *
 * Test plan pinned here, quoted from milestones/M45.md:
 *   "Unit: schema/migrations." — v1 schema validation, unknown-version
 *     refusal, unknown-field stripping (forward compatibility).
 *   "Security: pack cannot reference outside workspace." — absolute
 *     paths, `..` escapes, drive letters and backslash paths are refused
 *     at parse time (the pack ids are slugs, so the storage filename is
 *     traversal-free too).
 *
 * Scope pinned here (M45 tasks): "Pack schema (v1) stored per workspace",
 * "Create from palette selection or current attachments; edit globs and
 * budgets" (createContextPack + editable rule fields), "Freshness
 * indicator (changed files since last attach) and quick re-pack"
 * (computePackFreshness + the snapshot the attach route stores),
 * "Share/export as file (no content, only selection rules) for teams"
 * (exportContextPack). The palette `/pack` surface integration is the
 * remaining task — it rides the same core seam (see the PR notes).
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  PACK_CONFIRM_RATIO,
  PackPathError,
  PackSchemaError,
  computePackFreshness,
  createContextPack,
  exportContextPack,
  packToPlanInput,
  parseContextPack,
  slugifyPackId,
  type ContextPackV1,
  type PackHashIo,
} from '../src/context-pack.ts'
import { fnv1a64Hex } from '../src/repo-map.ts'

function samplePack(overrides?: Partial<ContextPackV1>): ContextPackV1 {
  void overrides
  return createContextPack(
    {
      name: 'Review Auth Flow',
      description: 'Everything the login review needs.',
      selections: ['src/auth/login.ts', 'src/auth/session.ts'],
      includeGlobs: ['src/auth/**'],
      excludeGlobs: ['**/*.test.ts'],
      budgetTokens: 4000,
      notes: 'Everything the login review needs.',
      skills: ['explain-code'],
    },
    '2027-10-14T09:00:00.000Z'
  )
}

describe('M45 context pack: acceptance criteria', () => {
  it('re-attaching reproduces the same selection rules (round-trip)', () => {
    // Criterion: "Re-attaching a pack reproduces the same selection rules."
    const pack = samplePack()
    const settings = { budgetTokens: 60_000, maxFileBytes: 1024 * 1024 }
    const before = packToPlanInput(pack, settings)
    const restored = parseContextPack(exportContextPack(pack))
    const after = packToPlanInput(restored, settings)
    expect(after.selections).toEqual(before.selections)
    expect(after.includeGlobs).toEqual(before.includeGlobs)
    expect(after.excludeGlobs).toEqual(before.excludeGlobs)
    expect(after.budgetTokens).toBe(before.budgetTokens)
    expect(after.label).toBe('Review Auth Flow')
    // The pack budget override wins over the caller default.
    expect(after.budgetTokens).toBe(4000)
  })

  it('staleness detection classifies unchanged, changed and missing files', async () => {
    // Criterion: "Staleness detection accurate."
    const pack = samplePack()
    const files: Record<string, string> = {
      'src/auth/login.ts': 'export const login = 1\n',
      'src/auth/session.ts': 'export const session = 2\n',
    }
    const io: PackHashIo & { files: Record<string, string> } = {
      files,
      hash: async (rel) => (files[rel] === undefined ? null : fnv1a64Hex((files[rel] ?? '') + rel)),
    }
    // Attach: snapshot the current hashes.
    const hashes: Record<string, string> = {}
    for (const rel of pack.selections) {
      hashes[rel] = (await io.hash(rel)) ?? ''
    }
    const attached: ContextPackV1 = {
      ...pack,
      snapshot: { at: '2027-10-14T10:00:00.000Z', hashes },
    }

    // Nothing moved → fresh.
    const fresh = await computePackFreshness(attached, io)
    expect(fresh.state).toBe('fresh')
    expect(fresh.changed).toEqual([])
    expect(fresh.missing).toEqual([])
    expect(fresh.needsConfirm).toBe(false)

    // One of two files changed → stale, 50% changed → confirm forced.
    files['src/auth/login.ts'] = 'export const login = 999\n'
    const stale = await computePackFreshness(attached, io)
    expect(stale.state).toBe('stale')
    expect(stale.changed).toEqual(['src/auth/login.ts'])
    expect(stale.changedRatio).toBeCloseTo(0.5)
    expect(stale.needsConfirm).toBe(true)

    // A selected file vanishing counts as stale too.
    delete files['src/auth/session.ts']
    const worse = await computePackFreshness(attached, io)
    expect(worse.missing).toEqual(['src/auth/session.ts'])
    expect(worse.state).toBe('stale')
    expect(worse.changedRatio).toBeCloseTo(1)
  })

  it('a never-attached pack reports unattached (nothing to compare)', async () => {
    const pack = samplePack()
    const io: PackHashIo = { hash: async () => null }
    const freshness = await computePackFreshness(pack, io)
    expect(freshness.state).toBe('unattached')
    expect(freshness.needsConfirm).toBe(false)
  })

  it('export contains no file content — only selection rules', () => {
    // Criterion: "Export contains no file content."
    const attached: ContextPackV1 = {
      ...samplePack(),
      snapshot: {
        at: '2027-10-14T10:00:00.000Z',
        hashes: { 'src/auth/login.ts': 'deadbeef' },
      },
    }
    const exported = exportContextPack(attached)
    const parsed = JSON.parse(exported) as Record<string, unknown>
    // The snapshot (attach-time hashes) is attach state, not a rule — it
    // is stripped, so a fresh teammate starts unattached.
    expect(parsed.snapshot).toBeUndefined()
    // Only the rule fields survive, in a stable key order (deterministic
    // bytes for team shares).
    expect(Object.keys(parsed)).toEqual([
      'version',
      'id',
      'name',
      'description',
      'selections',
      'includeGlobs',
      'excludeGlobs',
      'budgetTokens',
      'notes',
      'skills',
      'createdAt',
      'updatedAt',
    ])
    // The share format is parseable by the same schema version.
    const restored = parseContextPack(exported)
    expect(restored.selections).toEqual(attached.selections)
    expect(restored.snapshot).toBeUndefined()
  })
})

describe('M45 context pack: schema/migrations', () => {
  it('creates a pack with a slug id and ISO stamps', () => {
    const pack = samplePack()
    expect(pack.version).toBe(1)
    expect(pack.id).toBe('review-auth-flow')
    expect(pack.createdAt).toBe('2027-10-14T09:00:00.000Z')
    expect(pack.updatedAt).toBe(pack.createdAt)
  })

  it('refuses unknown schema versions (migration seam)', () => {
    const raw = JSON.stringify({ ...JSON.parse(exportContextPack(samplePack())), version: 2 })
    expect(() => parseContextPack(raw)).toThrow(PackSchemaError)
    expect(() => parseContextPack(raw)).toThrow(/version 2/)
    expect(() => parseContextPack('{}')).toThrow(PackSchemaError)
  })

  it('strips unknown fields for forward compatibility', () => {
    const raw = JSON.stringify({
      ...JSON.parse(exportContextPack(samplePack())),
      futureField: 'ignored',
    })
    const pack = parseContextPack(raw)
    expect((pack as unknown as Record<string, unknown>).futureField).toBeUndefined()
    expect(pack.selections).toEqual(['src/auth/login.ts', 'src/auth/session.ts'])
  })

  it('validates required fields with precise messages', () => {
    const base = JSON.parse(exportContextPack(samplePack())) as Record<string, unknown>
    expect(() => parseContextPack(JSON.stringify({ ...base, name: '' }))).toThrow(PackSchemaError)
    expect(() => parseContextPack(JSON.stringify({ ...base, name: 42 }))).toThrow(PackSchemaError)
    expect(() => parseContextPack(JSON.stringify({ ...base, selections: 'not-an-array' }))).toThrow(
      PackSchemaError
    )
    expect(() => parseContextPack(JSON.stringify({ ...base, budgetTokens: -5 }))).toThrow(
      PackSchemaError
    )
  })

  it('id must be a slug; names slugify deterministically', () => {
    expect(slugifyPackId('Review Auth Flow!')).toBe('review-auth-flow')
    expect(slugifyPackId('  API   v2 -- pack  ')).toBe('api-v2-pack')
    const bad = JSON.stringify({
      ...JSON.parse(exportContextPack(samplePack())),
      id: '../escape',
    })
    expect(() => parseContextPack(bad)).toThrow(PackSchemaError)
  })
})

describe('M45 context pack: security (outside-workspace refs)', () => {
  it('refuses absolute, escaping, drive-letter and backslash paths', () => {
    const cases: string[] = [
      '/etc/passwd',
      '../outside.ts',
      'src/../../outside.ts',
      'C:\\Users\\x\\file.ts',
      'src\\auth\\login.ts',
      '',
    ]
    for (const bad of cases) {
      const raw = JSON.stringify({
        ...JSON.parse(exportContextPack(samplePack())),
        selections: ['src/ok.ts', bad],
      })
      expect(() => parseContextPack(raw)).toThrow(PackPathError)
      expect(() => parseContextPack(raw)).toThrow(/src\/ok\.ts|selections/)
    }
  })

  it('applies the same refusal to globs and snapshot hash keys', () => {
    const base = JSON.parse(exportContextPack(samplePack())) as Record<string, unknown>
    expect(() =>
      parseContextPack(JSON.stringify({ ...base, includeGlobs: ['../glob/**'] }))
    ).toThrow(PackPathError)
    expect(() =>
      parseContextPack(
        JSON.stringify({
          ...base,
          snapshot: { at: '2027-10-14T10:00:00.000Z', hashes: { '/abs.ts': 'h' } },
        })
      )
    ).toThrow(PackPathError)
  })
})

describe('M45 context pack: plan mapping (properties)', () => {
  it('round-trips arbitrary packs to identical plan rules (property)', () => {
    // Criterion: "Re-attaching a pack reproduces the same selection rules."
    const segmentArb = fc.constantFrom('src', 'lib', 'pkg', 'app', 'docs')
    const fileArb = fc
      .record({ dirs: fc.array(segmentArb, { minLength: 1, maxLength: 3 }), n: fc.nat(99) })
      .map(({ dirs, n }) => dirs.join('/') + '/file' + String(n) + '.ts')
    const globArb = fc
      .record({ dirs: fc.array(segmentArb, { minLength: 1, maxLength: 2 }), n: fc.nat(9) })
      .map(({ dirs, n }) => dirs.join('/') + '/g' + String(n) + '/**')
    const packArb = fc
      .record({
        name: fc
          .array(fc.constantFrom('alpha', 'beta', 'gamma'), { minLength: 1, maxLength: 3 })
          .map((parts) => parts.join(' ')),
        selections: fc.array(fileArb, { minLength: 1, maxLength: 6 }),
        includeGlobs: fc.array(globArb, { maxLength: 3 }),
        excludeGlobs: fc.array(globArb, { maxLength: 3 }),
        budget: fc.option(fc.integer({ min: 200, max: 1_000_000 }), { nil: undefined }),
      })
      .map((r) =>
        createContextPack(
          {
            name: r.name,
            selections: [...new Set(r.selections)],
            includeGlobs: r.includeGlobs,
            excludeGlobs: r.excludeGlobs,
            ...(r.budget !== undefined ? { budgetTokens: r.budget } : {}),
          },
          '2027-10-14T09:00:00.000Z'
        )
      )

    const settings = { budgetTokens: 60_000, maxFileBytes: 1024 * 1024 }
    fc.assert(
      fc.property(packArb, (pack) => {
        const restored = parseContextPack(exportContextPack(pack))
        const before = packToPlanInput(pack, settings)
        const after = packToPlanInput(restored, settings)
        expect(after.selections).toEqual(before.selections)
        expect(after.includeGlobs).toEqual(before.includeGlobs)
        expect(after.excludeGlobs).toEqual(before.excludeGlobs)
        expect(after.budgetTokens).toBe(before.budgetTokens)
        expect(after.label).toBe(before.label)
      }),
      { numRuns: 60 }
    )
  })

  it('the share format never carries more than the rule fields (property)', () => {
    const segmentArb = fc.constantFrom('src', 'lib', 'pkg')
    const fileArb = fc
      .record({ dirs: fc.array(segmentArb, { minLength: 1, maxLength: 2 }), n: fc.nat(50) })
      .map(({ dirs, n }) => dirs.join('/') + '/m' + String(n) + '.ts')
    const packArb = fc
      .record({
        name: fc.constantFrom('pack one', 'pack two'),
        selections: fc.array(fileArb, { minLength: 1, maxLength: 4 }),
        attach: fc.boolean(),
      })
      .map((r) => {
        const pack = createContextPack(
          { name: r.name, selections: [...new Set(r.selections)] },
          '2027-10-14T09:00:00.000Z'
        )
        if (!r.attach) return pack
        const hashes: Record<string, string> = {}
        for (const rel of pack.selections) hashes[rel] = 'hash-' + rel
        return { ...pack, snapshot: { at: '2027-10-14T10:00:00.000Z', hashes } }
      })

    const ALLOWED_KEYS = new Set([
      'version',
      'id',
      'name',
      'description',
      'selections',
      'includeGlobs',
      'excludeGlobs',
      'budgetTokens',
      'notes',
      'skills',
      'createdAt',
      'updatedAt',
    ])
    fc.assert(
      fc.property(packArb, (pack) => {
        const exported = JSON.parse(exportContextPack(pack)) as Record<string, unknown>
        for (const key of Object.keys(exported)) {
          expect(ALLOWED_KEYS.has(key)).toBe(true)
        }
        // No hash values survive (hashes are attach state, not rules).
        expect(exportContextPack(pack)).not.toContain('hash-')
      }),
      { numRuns: 40 }
    )
  })
})

describe('M45 context pack: confirm threshold', () => {
  it('forces confirm strictly above the 20% changed ratio', async () => {
    // Risk mitigation (milestones/M45.md): "force confirm if > 20% changed".
    expect(PACK_CONFIRM_RATIO).toBe(0.2)
    const selections = Array.from({ length: 10 }, (_, i) => 'src/f' + String(i) + '.ts')
    const pack = createContextPack({ name: 'Ratio Pack', selections }, '2027-10-14T09:00:00.000Z')
    const live: Record<string, string> = {}
    for (const rel of selections) live[rel] = 'content ' + rel
    const io: PackHashIo = {
      hash: async (rel) => (live[rel] === undefined ? null : fnv1a64Hex(live[rel] ?? rel)),
    }
    const hashes: Record<string, string> = {}
    for (const rel of selections) hashes[rel] = fnv1a64Hex(live[rel] ?? rel)
    const attached: ContextPackV1 = {
      ...pack,
      snapshot: { at: '2027-10-14T10:00:00.000Z', hashes },
    }

    // Exactly 20% changed (2/10) → stale but NO forced confirm.
    live['src/f0.ts'] = 'changed 0'
    live['src/f1.ts'] = 'changed 1'
    const at20 = await computePackFreshness(attached, io)
    expect(at20.changedRatio).toBeCloseTo(0.2)
    expect(at20.needsConfirm).toBe(false)

    // 30% changed → confirm forced.
    live['src/f2.ts'] = 'changed 2'
    const at30 = await computePackFreshness(attached, io)
    expect(at30.changedRatio).toBeCloseTo(0.3)
    expect(at30.needsConfirm).toBe(true)
  })
})
