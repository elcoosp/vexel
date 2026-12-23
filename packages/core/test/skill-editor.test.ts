/**
 * M89 — the skill editor model (packages/core/src/skill-editor.ts).
 *
 * milestones/M89.md scope, quoted verbatim:
 *   - "Editor page (options) with Markdown editing, schema-aware
 *     frontmatter form and variables palette."
 *   - "Live preview with sample inputs and token meter."
 *   - "Lint feedback inline."
 *   - "Save to workspace `.vexel/skills` or user dir via companion."
 *   - "Test-run inserts rendered text into the composer."
 *
 * The acceptance criteria pinned here (quoted verbatim):
 *   - "A new skill can be created, linted and test-run in < 2 min." — the
 *     structural pin for the UX budget: ONE chain (form → assemble →
 *     lint → preview) carries a new author from an empty form to a
 *     rendered, token-counted payload with no extra steps. The extension
 *     surface (features/skill-editor.ts) and the companion `skills save`
 *     command ride exactly these functions — no second implementation to
 *     drift.
 *   - "Invalid skills cannot be saved without override." — planSkillSave
 *     refuses with the violation codes unless `force` is set; the
 *     path-safety refusal is NOT overridable.
 *   - "Keyboard accessible editor." — pinned by the DOM test
 *     (packages/extension/test/dom/skill-editor.dom.test.ts): every
 *     control is a focusable button/input, Escape closes, focus restores.
 *
 * The lint feedback is the SAME validator the conformance fixtures pin
 * (parseSkillV2) — the editor never grows a second opinion about what is
 * valid, so what the editor shows inline is what `skills lint` reports and
 * what the palette will load.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SKILL_EDITOR_FIELDS,
  assembleSkillMarkdown,
  draftFromForm,
  parseSkillEditorDraft,
  planSkillPreview,
  planSkillSave,
  variablePaletteEntries,
} from '../src/skill-editor.ts'
import { SKILL_DESCRIPTION_MAX } from '../src/skills-v2.ts'

const VALID_RAW = [
  '---',
  'name: review-pr',
  'description: Reviews a diff with severity-ranked findings.',
  'version: 1.0.0',
  'tags:',
  '  - review',
  'triggers:',
  '  - /review-pr',
  'inputs:',
  '  - id: focus',
  '    kind: text',
  '    default: the public API',
  'license: MIT',
  '---',
  '',
  'Review {{focus}}. Report findings by severity.',
].join('\n')

describe('M89: "Invalid skills cannot be saved without override."', () => {
  it('refuses an invalid skill, naming every violation code', () => {
    const raw = assembleSkillMarkdown(
      draftFromForm({ name: 'review-pr', description: '' }, 'Body text.')
    )
    const plan = planSkillSave(raw)
    expect(plan.ok).toBe(false)
    if (!plan.ok && plan.code === 'VIOLATIONS') {
      expect(plan.violations.map((v) => v.code)).toContain('MISSING_DESCRIPTION')
    }
  })

  it('saves with the override flag, never without it', () => {
    const longDescription = 'x'.repeat(SKILL_DESCRIPTION_MAX + 1)
    const raw = assembleSkillMarkdown(
      draftFromForm({ name: 'review-pr', description: longDescription }, 'Body.')
    )
    expect(planSkillSave(raw).ok).toBe(false)
    const forced = planSkillSave(raw, { force: true })
    expect(forced.ok).toBe(true)
    if (forced.ok) {
      expect(forced.name).toBe('review-pr')
      expect(forced.relPath).toBe('skills/review-pr/SKILL.md')
    }
  })

  it('accepts a valid skill without any override', () => {
    const plan = planSkillSave(VALID_RAW)
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.relPath).toBe('skills/review-pr/SKILL.md')
  })

  it('never overrides the path-safety refusal (a bad name has no safe directory)', () => {
    const raw = assembleSkillMarkdown(
      draftFromForm({ name: '../escape', description: 'Tries to escape the skills root.' }, 'Body.')
    )
    const plan = planSkillSave(raw, { force: true })
    expect(plan.ok).toBe(false)
    if (!plan.ok && plan.code === 'PATH') {
      expect(plan.reason).toContain('name')
    }
  })
})

describe('M89: "A new skill can be created, linted and test-run in < 2 min."', () => {
  it('carries an empty form to a rendered, token-counted payload in one chain', () => {
    // 1. create — the schema-aware form fields order the draft, and the
    // declared input the author adds rides the M87 model verbatim.
    const draft = draftFromForm(
      {
        name: 'my-new-skill',
        description: 'Drafted from the editor form.',
        tags: 'review, git',
        triggers: '/my-new-skill',
        license: 'MIT',
      },
      'Summarize {{focus}}.',
      [{ id: 'focus', kind: 'text' }]
    )
    const raw = assembleSkillMarkdown(draft)
    // 2. lint — the same validator the fixtures pin, zero violations.
    const parsed = parseSkillEditorDraft(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.violations))
    expect(parsed.draft.name).toBe('my-new-skill')
    expect(parsed.draft.tags).toEqual(['review', 'git'])
    expect(parsed.draft.triggers).toEqual(['/my-new-skill'])
    expect(parsed.draft.inputs).toEqual([{ id: 'focus', kind: 'text' }])
    // 3. test-run — the preview IS the payload (the surface dispatches
    // exactly this text; the M87 insertion feature lands it unsent).
    const preview = planSkillPreview(raw, { focus: 'the staged diff' })
    expect(preview.ok).toBe(true)
    if (preview.ok) {
      expect(preview.text).toBe('Summarize the staged diff.')
      expect(preview.tokens).toBeGreaterThan(0)
    }
  })

  it('assembles the frontmatter in the spec field order, deterministically', () => {
    const raw = assembleSkillMarkdown(
      draftFromForm(
        {
          name: 'order-check',
          description: 'Field order pin.',
          version: '2.0.0',
          tags: 'a, b',
          triggers: '/order-check',
          requires: 'fs.read',
          license: 'MIT',
          references: 'refs/guide.md',
        },
        'Body.'
      )
    )
    const fm = raw.slice(4, raw.indexOf('---', 4))
    const keys = fm
      .split('\n')
      .filter((l) => /^[a-z-]+:/.test(l))
      .map((l) => l.replace(/:.*$/, ''))
    expect(keys).toEqual([
      'name',
      'description',
      'version',
      'tags',
      'triggers',
      'requires',
      'license',
      'references',
    ])
    expect(raw.endsWith('Body.')).toBe(true)
  })
})

describe('M89: "Live preview with sample inputs and token meter."', () => {
  it('fails UNRESOLVED when a required declared input gets no sample', () => {
    const raw = [
      '---',
      'name: needs-input',
      'description: Requires a focus value at run time.',
      'inputs:',
      '  - id: focus',
      '    kind: text',
      '    required: true',
      '---',
      'Review {{focus}}.',
    ].join('\n')
    const preview = planSkillPreview(raw, {})
    expect(preview.ok).toBe(false)
    if (!preview.ok) {
      expect(preview.code).toBe('INPUT')
      expect(preview.missing).toEqual(['focus'])
    }
  })

  it('refuses to preview a draft the validator rejects (SPEC, not PARSE)', () => {
    const raw = 'no frontmatter at all, just prose'
    const preview = planSkillPreview(raw)
    expect(preview.ok).toBe(false)
    if (!preview.ok) expect(preview.code).toBe('SPEC')
  })
})

describe('M89: "Lint feedback inline."', () => {
  it('reports the validator violations with their codes and fields', () => {
    const parsed = parseSkillEditorDraft('---\nname: BAD NAME!\ndescription: x\n---\nBody.')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.violations.map((v) => v.code)).toContain('BAD_NAME')
      expect(parsed.violations[0]?.field).toBe('name')
    }
  })

  it('survives Claude-style skills as compat warnings, never violations', () => {
    const raw = [
      '---',
      'name: legacy-skill',
      'description: A third-party skill the editor opened for a tweak.',
      'allowed-tools: Bash(git diff:*)',
      '---',
      'Body.',
    ].join('\n')
    const parsed = parseSkillEditorDraft(raw)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.compat).toBe(true)
      expect(parsed.warnings.length).toBeGreaterThan(0)
    }
  })
})

describe('M89: "schema-aware frontmatter form and variables palette"', () => {
  it('exposes the schema rules the form renders (kinds, required, ceilings)', () => {
    const name = SKILL_EDITOR_FIELDS.find((f) => f.id === 'name')
    const description = SKILL_EDITOR_FIELDS.find((f) => f.id === 'description')
    expect(name?.kind).toBe('text')
    expect(name?.required).toBe(true)
    expect(name?.pattern).toContain('a-z0-9')
    expect(description?.required).toBe(true)
    expect(description?.maxLength).toBe(SKILL_DESCRIPTION_MAX)
    // Only the scalar/list fields are form-edited; the structured `inputs`
    // rows ride the M87 declared-input model verbatim (round-tripped, not
    // re-modeled) — the milestone's "plain textarea first" mitigation.
    expect(SKILL_EDITOR_FIELDS.map((f) => f.id)).not.toContain('inputs')
  })

  it('round-trips declared inputs through assemble and parse', () => {
    const raw = VALID_RAW
    const parsed = parseSkillEditorDraft(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('fixture must parse')
    const rebuilt = assembleSkillMarkdown(parsed.draft)
    const reparsed = parseSkillEditorDraft(rebuilt)
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) {
      expect(reparsed.draft.inputs).toEqual(parsed.draft.inputs)
      expect(reparsed.draft.body).toBe(parsed.draft.body)
    }
  })

  it('builds the variables palette: declared inputs first, then the built-ins', () => {
    const parsed = parseSkillEditorDraft(VALID_RAW)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('fixture must parse')
    const entries = variablePaletteEntries(parsed.draft.inputs)
    expect(entries.some((e) => e.token === '{{focus}}' && !e.builtin)).toBe(true)
    expect(entries.some((e) => e.token === '{{selection}}' && e.builtin)).toBe(true)
    expect(entries.some((e) => e.token === '{{file path}}' && e.builtin)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Docs-match-code: docs/skill-editor.md pins the seam constants and the
// acceptance criteria this module implements — the doc cannot drift.
// ---------------------------------------------------------------------------
// M26: repo-root artifact read at describe scope — absent in the Stryker
// sandbox, enforced in normal vitest passes + CI.
describe.skipIf(process.cwd().includes('.stryker-tmp'))(
  'M89 docs-match-code (docs/skill-editor.md)',
  () => {
    // Read lazily: vitest 5 collects skipped suites too, so an eager
    // describe-scope read ENOENTs in the Stryker sandbox even though the
    // tests themselves never run.
    let docsCache: string | null = null
    const docs = (): string => {
      if (docsCache === null) {
        docsCache = readFileSync(
          resolve(import.meta.dirname, '../../../docs/skill-editor.md'),
          'utf8'
        )
      }
      return docsCache
    }

    it('declares the shared save gate and the never-overridable path refusal', () => {
      expect(docs()).toContain('planSkillSave')
      expect(docs()).toContain('Invalid skills cannot be saved without override.')
      expect(docs()).toContain('never overridable')
    })

    it('declares the surface ids, the kill switch and the bench chain command', () => {
      expect(docs()).toContain('skill-editor.ts')
      expect(docs()).toContain('features.skillEditor')
      expect(docs()).toContain('/v1/skills/save')
      expect(docs()).toContain('skills save <skills-dir> <skill.md> [--force]')
      expect(docs()).toContain('node packages/core/bench/skill-editor.bench.ts')
    })
  }
)
