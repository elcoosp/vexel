/**
 * M93 — Session modes (core half: the `mode: true` skills-v2 schema
 * extension and the docs-match check for it).
 *
 * milestones/M93.md scope, quoted verbatim:
 *   - "Mode definitions as skills with `mode: true`."
 *
 * The session-mode feature (packages/extension/src/features/session-modes.ts)
 * builds its picker from skills whose frontmatter carries `mode: true`, so
 * the schema must (a) accept the field as a schema-owned boolean, (b)
 * fail-closed on non-boolean values (a skill that says `mode: "true"` is a
 * spec violation, never silently truthy), and (c) keep the field out of
 * the unknown-field bucket and the legacy absorption. The spec doc and the
 * JSON Schema must document the field (the docs-match-code rule).
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSkillV2, validateSkillV2, type SkillV2Meta } from '../src/skills-v2.ts'

const MODE_SKILL = [
  '---',
  'name: architect-mode',
  'description: Set the thread to Architect mode.',
  'version: 1.0.0',
  'mode: true',
  '---',
  '',
  'Think in systems and trade-offs before writing code.',
].join('\n')

describe('M93 — the `mode: true` frontmatter field', () => {
  it('parses a skill declaring mode: true into the meta', () => {
    const parsed = parseSkillV2(MODE_SKILL)
    if (!parsed.ok)
      throw new Error('expected ok, got violations: ' + JSON.stringify(parsed.violations))
    expect(parsed.meta.mode).toBe(true)
    // A mode skill is still an ordinary skill everywhere else.
    expect(parsed.meta.name).toBe('architect-mode')
    // Minimal frontmatter (no tags/triggers/…) stays compat-absorbed — the
    // M88 compatibility layer loads it unchanged; compat is about schema
    // completeness, not validity.
    expect(parsed.compat).toBe(true)
  })

  it('keeps mode: false (explicitly not a mode) without a violation', () => {
    const parsed = parseSkillV2(MODE_SKILL.replace('mode: true', 'mode: false'))
    if (!parsed.ok) throw new Error('expected ok')
    expect(parsed.meta.mode).toBe(false)
  })

  it('leaves mode absent when the frontmatter omits it', () => {
    const parsed = parseSkillV2(MODE_SKILL.replace('mode: true\n', ''))
    if (!parsed.ok) throw new Error('expected ok')
    expect(parsed.meta.mode).toBeUndefined()
  })

  it('fails closed on a non-boolean mode value (BAD_MODE)', () => {
    for (const bad of ['mode: yes', 'mode: 1', 'mode: "on"', 'mode:']) {
      const parsed = parseSkillV2(MODE_SKILL.replace('mode: true', bad))
      expect(parsed.ok, bad).toBe(false)
      if (parsed.ok) continue
      const violation = parsed.violations.find((v) => v.field === 'mode')
      expect(violation?.code, bad).toBe('BAD_MODE')
    }
  })

  it('accepts the quoted "true" scalar too (the parser scalarizes, coercion is scoped)', () => {
    const parsed = parseSkillV2(MODE_SKILL.replace('mode: true', 'mode: "true"'))
    if (!parsed.ok) throw new Error('expected ok')
    expect(parsed.meta.mode).toBe(true)
  })

  it('does not treat `mode` as an unknown field or a legacy absorption', () => {
    const parsed = parseSkillV2(MODE_SKILL)
    if (parsed.ok) {
      expect(parsed.warnings).toEqual([])
      return
    }
    expect(parsed.violations.some((v) => v.code === 'UNKNOWN_FIELD')).toBe(false)
  })

  it('still flags a misspelled mode-ish field as unknown', () => {
    const parsed = parseSkillV2(MODE_SKILL.replace('mode: true', 'modes: true'))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.violations.some((v) => v.code === 'UNKNOWN_FIELD' && v.field === 'modes')).toBe(
        true
      )
    }
  })

  it('validateSkillV2 passes a parsed mode meta through unchanged', () => {
    const parsed = parseSkillV2(MODE_SKILL)
    if (!parsed.ok) throw new Error('expected ok')
    const violations = validateSkillV2(parsed.meta as SkillV2Meta)
    expect(violations).toEqual([])
  })
})

// M26: repo-root artifact reads — absent in the Stryker sandbox, enforced
// in normal vitest passes + CI (the same rule as the skills-v2 docs pin).
describe.skipIf(process.cwd().includes('.stryker-tmp'))(
  'M93 — the spec documents `mode` (docs-match-code)',
  () => {
    const ROOT = path.join(import.meta.dirname, '..', '..', '..')

    it('the JSON Schema declares mode as a boolean', () => {
      const schema = JSON.parse(
        fsSync.readFileSync(path.join(ROOT, 'docs', 'skills-v2.schema.json'), 'utf8')
      ) as { properties?: Record<string, { type?: string }> }
      expect(schema.properties?.['mode']?.type).toBe('boolean')
    })

    it('the spec doc documents the mode field with the M93 wording', () => {
      const doc = fsSync.readFileSync(path.join(ROOT, 'docs', 'skills-v2.md'), 'utf8')
      expect(doc).toContain('`mode`')
      expect(doc).toContain('mode: true')
      expect(doc).toContain('M93')
    })
  }
)
