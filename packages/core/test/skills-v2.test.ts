/**
 * M88 — Skills v2 specification and compatibility (core half: the SKILL.md
 * frontmatter schema, the spec validator, the compatibility layer that
 * loads existing skills unchanged, the asset policy, the migration
 * planner and the conformance fixtures).
 *
 * milestones/M88.md scope, quoted verbatim:
 *   - "Spec doc with JSON Schema for frontmatter (name, description,
 *     version, tags, triggers, inputs, requires, license)."
 *   - "Compatibility layer reading existing `~/.agents/skills` and
 *     Claude-style skills without changes."
 *   - "Asset handling: references lazily loaded; scripts never executed
 *     by Vexel in v2 (documented)."
 *   - "Validator CLI `vexel skills lint`." (the CLI half lives in the
 *     companion bin; this module is the validator it runs)
 *   - "Migration tool for old layouts."
 *   - "Conformance fixtures."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Existing user skills load unchanged." — a Claude-style SKILL.md and
 *     a minimal agents-style skill parse to ok with compat provenance and
 *     ZERO required edits (no migration needed to load).
 *   - "Validator catches all spec violations in the fixture set." — every
 *     fixture under fixtures/skills-v2/violations/ is caught, each with
 *     the violation code its directory name advertises.
 *   - "Spec versioned with changelog." — SKILLS_SPEC_VERSION is pinned and
 *     the spec doc declares the same version with a changelog entry
 *     (docs-match).
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SKILL_INPUT_KINDS,
  SKILLS_SPEC_VERSION,
  SKILL_V2_ASSET_POLICY,
  SKILL_V2_VIOLATION_CODES,
  mapLegacySkillFields,
  parseSkillV2,
  planSkillsV2Migration,
  validateSkillV2,
  validateTemplateInputDecls,
  type LegacySkillEntry,
  type SkillV2Meta,
} from '../src/skills-v2.ts'

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'skills-v2')

function readFixture(...segments: string[]): string {
  return fsSync.readFileSync(path.join(FIXTURES, ...segments), 'utf8')
}

function parseOk(
  raw: string,
  fallbackName = ''
): {
  ok: true
  meta: SkillV2Meta
  compat: boolean
  warnings: readonly string[]
  extensions: Readonly<Record<string, string>>
  body: string
} {
  const res = parseSkillV2(raw, fallbackName)
  if (!res.ok) throw new Error('expected ok, got: ' + JSON.stringify(res.violations))
  return res
}

// ---------------------------------------------------------------------------
// The valid fixtures load — "Existing user skills load unchanged."
// ---------------------------------------------------------------------------

describe('the compatibility layer — existing skills load unchanged', () => {
  it('loads a minimal agents-style SKILL.md (name + description only) with compat provenance', () => {
    const res = parseOk(readFixture('valid-minimal', 'SKILL.md'), 'valid-minimal')
    expect(res.meta.name).toBe('valid-minimal')
    expect(res.meta.description).toContain('minimal')
    expect(res.compat).toBe(true)
    expect(res.warnings).toHaveLength(0)
    // Loading unchanged means: no migration is REQUIRED to run it.
    expect(res.meta.version).toBeUndefined()
  })

  it('loads a full v2 skill with every schema field', () => {
    const res = parseOk(readFixture('valid-full', 'SKILL.md'), 'valid-full')
    expect(res.compat).toBe(false)
    expect(res.meta.version).toBe('1.2.0')
    expect(res.meta.tags).toEqual(['review', 'git'])
    expect(res.meta.triggers).toEqual(['/review-skill'])
    expect(res.meta.license).toBe('MIT')
    expect(res.meta.requires).toEqual(['fs.read'])
    expect(res.meta.references).toEqual(['references/rubric.md'])
    expect(res.meta.inputs).toEqual([
      { id: 'tone', kind: 'choice', required: true, options: ['terse', 'detailed'] },
      { id: 'focus', kind: 'text', default: 'the public API' },
    ])
  })

  it('loads a Claude-style skill with extra fields as absorbed metadata, not violations', () => {
    const res = parseOk(readFixture('claude-style', 'SKILL.md'), 'claude-style')
    expect(res.meta.name).toBe('claude-style')
    expect(res.compat).toBe(true)
    // The Claude-specific extras are warnings, never validation failures —
    // "Existing user skills load unchanged."
    expect(res.warnings.some((w) => w.includes('allowed-tools'))).toBe(true)
    expect(res.warnings.some((w) => w.includes('metadata'))).toBe(true)
  })

  it('maps Claude-style extras through mapLegacySkillFields (pure, reusable)', () => {
    const mapped = mapLegacySkillFields({
      'allowed-tools': 'Bash(git:*), Read',
      metadata: 'source: community v2',
    })
    expect(mapped.absorbed).toEqual(['allowed-tools', 'metadata'])
    expect(mapped.warnings.length).toBe(2)
    expect(mapped.data['allowed-tools']).toBe('Bash(git:*), Read')
  })

  it('keeps the body verbatim (the prompt text is the skill)', () => {
    const res = parseOk(readFixture('valid-minimal', 'SKILL.md'), 'valid-minimal')
    expect(res.body).toContain('Do the minimal thing')
  })
})

// ---------------------------------------------------------------------------
// The validator — "Validator catches all spec violations in the fixture
// set."
// ---------------------------------------------------------------------------

describe('the spec validator over the conformance fixtures', () => {
  const VIOLATION_DIRS = [
    'missing-name',
    'bad-name-format',
    'missing-description',
    'description-too-long',
    'bad-version',
    'unknown-field',
    'bad-input-kind',
    'choice-without-options',
    'bad-trigger-format',
    'bad-requires-format',
    'bad-license-format',
    'reference-escaping-path',
    'reference-non-text-extension',
  ] as const

  it('the fixture set covers one skill per violation class, all caught', () => {
    expect(SKILL_V2_VIOLATION_CODES).toContain('UNKNOWN_FIELD')
    for (const dir of VIOLATION_DIRS) {
      const raw = readFixture('violations', dir, 'SKILL.md')
      // missing-name pins the no-fallback case: neither the frontmatter
      // nor the directory supplies a name.
      const res = parseSkillV2(raw, dir === 'missing-name' ? '' : dir)
      expect(res.ok, 'fixture violations/' + dir + ' must be caught').toBe(false)
      if (res.ok) continue
      // Each violation directory advertises the expected code in a
      // comment line; the validator must answer with that code.
      const expected = /expected-code:\s*(\S+)/.exec(raw)?.[1]
      if (expected !== undefined) {
        expect(
          res.violations.some((v) => v.code === expected),
          'violations/' +
            dir +
            ' expected code ' +
            expected +
            ', got ' +
            JSON.stringify(res.violations)
        ).toBe(true)
      }
    }
  })

  it('validateSkillV2 catches violations on an already-parsed meta (the CLI path)', () => {
    const violations = validateSkillV2({ name: 'Bad Name', description: 'x' })
    expect(violations.some((v) => v.code === 'BAD_NAME')).toBe(true)
    const clean = validateSkillV2({ name: 'ok-name', description: 'fine' })
    expect(clean).toEqual([])
  })

  it('x-prefixed extension fields are allowed and preserved (the fragmentation mitigation)', () => {
    const res = parseOk(
      ['---', 'name: ext-ok', 'description: fine', 'x-vendor-pin: "abc"', '---', 'body'].join('\n'),
      'ext-ok'
    )
    expect(res.ok).toBe(true)
    expect(res.extensions['x-vendor-pin']).toBe('abc')
  })
})

// ---------------------------------------------------------------------------
// The input declarations share the M87 input model — validated as DECLS.
// ---------------------------------------------------------------------------

describe('the input declaration validator (M87 shared model)', () => {
  it('accepts the three kinds and pins the vocabulary', () => {
    expect(SKILL_INPUT_KINDS).toEqual(['text', 'choice', 'file'])
    const res = validateTemplateInputDecls([
      { id: 'tone', kind: 'choice', options: ['a', 'b'] },
      { id: 'path', kind: 'file', required: true },
      { id: 'note', kind: 'text', default: '' },
    ])
    expect(res.ok).toBe(true)
  })

  it('rejects bad ids, bad kinds, choice-without-options and defaults on required inputs', () => {
    expect(validateTemplateInputDecls([{ id: 'Bad Id', kind: 'text' }]).ok).toBe(false)
    expect(validateTemplateInputDecls([{ id: 'x', kind: 'number' as never }]).ok).toBe(false)
    expect(validateTemplateInputDecls([{ id: 'x', kind: 'choice' }]).ok).toBe(false)
    expect(
      validateTemplateInputDecls([{ id: 'x', kind: 'text', required: true, default: 'filled' }]).ok
    ).toBe(false)
    expect(
      validateTemplateInputDecls([{ id: 'x', kind: 'choice', options: ['a'], default: 'b' }]).ok
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The asset policy — "references lazily loaded; scripts never executed."
// ---------------------------------------------------------------------------

describe('the asset policy', () => {
  it('pins lazy references and never-executed scripts (documented policy)', () => {
    expect(SKILL_V2_ASSET_POLICY).toEqual({
      references: 'lazy — paths only; content rides the M24 getSkillRef seam on demand',
      scripts: 'listed as metadata, never executed by Vexel (v2, documented)',
    })
  })

  it('reference paths must pass the M23 text-path policy (no traversal, text extensions)', () => {
    // The fixtures carry one escaping path and one non-text extension;
    // the validator catches both (covered by the fixture loop above).
    const res = parseSkillV2(
      [
        '---',
        'name: ref-check',
        'description: fine',
        'references:',
        '  - ../escape.md',
        '---',
        'body',
      ].join('\n'),
      'ref-check'
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.violations.some((v) => v.code === 'BAD_REFERENCE')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The migration planner — "Migration tool for old layouts."
// ---------------------------------------------------------------------------

describe('the migration planner', () => {
  const ENTRIES: LegacySkillEntry[] = [
    { path: 'review.md', kind: 'flat-file', name: 'review' },
    {
      path: 'old-pack',
      kind: 'directory',
      name: 'old-pack',
      files: ['old-pack.md', 'notes.txt', 'blob.bin'],
    },
    { path: 'already-v2', kind: 'already-v2', name: 'already-v2' },
    { path: '../escape', kind: 'directory', name: 'escape' },
  ]

  it('plans the v2 layout moves, skips already-v2 and refuses unsafe paths', () => {
    const plan = planSkillsV2Migration(ENTRIES)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const fileMove = plan.moves.find((m) => m.from === 'review.md')
    expect(fileMove?.to).toBe('skills/review/SKILL.md')
    const dirMoves = plan.moves.filter((m) => m.from.startsWith('old-pack'))
    // The main file becomes SKILL.md; text side files land under
    // references/ (lazy in v2); the binary is refused.
    expect(dirMoves.some((m) => m.to === 'skills/old-pack/SKILL.md')).toBe(true)
    expect(dirMoves.some((m) => m.to === 'skills/old-pack/references/notes.txt')).toBe(true)
    expect(plan.skipped).toEqual(['already-v2'])
    expect(plan.refused.some((r) => r.path === '../escape')).toBe(true)
    expect(plan.refused.some((r) => r.path === 'old-pack/blob.bin')).toBe(true)
  })

  it('is idempotent: re-planning the v2 layout changes nothing', () => {
    const plan = planSkillsV2Migration(ENTRIES)
    if (!plan.ok) throw new Error('plan failed')
    const again = planSkillsV2Migration([
      { path: 'skills/review/SKILL.md', kind: 'already-v2', name: 'review' },
      { path: 'skills/old-pack/SKILL.md', kind: 'already-v2', name: 'old-pack' },
      { path: '../escape', kind: 'directory', name: 'escape' },
    ])
    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.moves).toHaveLength(0)
    expect(again.skipped).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// "Spec versioned with changelog." (docs-match)
// ---------------------------------------------------------------------------

// M26: repo-root artifact read at describe scope — absent in the Stryker
// sandbox, so the whole docs-match describe skips there and is enforced in
// normal vitest passes + CI (the same rule as the M90/M89 docs pins).
describe.skipIf(process.cwd().includes('.stryker-tmp'))(
  'the spec document (docs-match-code)',
  () => {
    const readDoc = (): string =>
      fsSync.readFileSync(
        path.join(import.meta.dirname, '..', '..', '..', 'docs', 'skills-v2.md'),
        'utf8'
      )

    it('declares the pinned spec version and a changelog entry', () => {
      const DOC = readDoc()
      expect(SKILLS_SPEC_VERSION).toBe('2.0.0')
      expect(DOC).toContain('spec-version: ' + SKILLS_SPEC_VERSION)
      expect(DOC).toContain('## Changelog')
      expect(DOC).toContain('2.0.0')
    })

    it('documents the never-executed script policy and the JSON Schema frontmatter fields', () => {
      const DOC = readDoc()
      expect(DOC).toContain('never executed')
      for (const field of [
        'name',
        'description',
        'version',
        'tags',
        'triggers',
        'inputs',
        'requires',
        'license',
      ]) {
        expect(DOC).toContain('`' + field + '`')
      }
    })

    it('ships the JSON Schema beside the doc with the required field list', () => {
      const schemaPath = path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'docs',
        'skills-v2.schema.json'
      )
      const schema = JSON.parse(fsSync.readFileSync(schemaPath, 'utf8')) as {
        required?: string[]
        properties?: Record<string, unknown>
      }
      expect(schema.required).toEqual(['name', 'description'])
      for (const field of [
        'name',
        'description',
        'version',
        'tags',
        'triggers',
        'inputs',
        'requires',
        'license',
      ]) {
        expect(schema.properties?.[field]).toBeDefined()
      }
    })
  }
)
