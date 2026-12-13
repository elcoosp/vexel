/**
 * M89 example — the skill authoring chain end to end, without a browser:
 * the schema-aware form building a draft, the deterministic assembly into
 * SKILL.md, the inline lint through the SAME validator the fixtures pin,
 * the live preview with sample inputs and the token meter, the save gate
 * ("Invalid skills cannot be saved without override."), and the companion
 * `skills save` command those gates back.
 *
 * Run: node examples/skill-editor.mts
 */

import {
  SKILL_EDITOR_FIELDS,
  assembleSkillMarkdown,
  draftFromForm,
  parseSkillEditorDraft,
  planSkillPreview,
  planSkillSave,
  variablePaletteEntries,
} from '../packages/core/src/skill-editor.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. "schema-aware frontmatter form" — the fields the editor renders, in
//    assembly order, with their schema rules.
section('1. the schema-aware form')
for (const field of SKILL_EDITOR_FIELDS) {
  console.log(
    field.id.padEnd(12) +
      field.kind.padEnd(5) +
      (field.required ? 'required ' : 'optional ') +
      field.hint
  )
}

// ---------------------------------------------------------------------------
// 2. "A new skill can be created, linted and test-run in < 2 min." — the
//    ONE chain: form → assemble → lint → preview.
section('2. the create → lint → preview chain')
const draft = draftFromForm(
  {
    name: 'review-pr',
    description: 'Reviews a diff with severity-ranked findings.',
    tags: 'review, git',
    triggers: '/review-pr',
    license: 'MIT',
  },
  'Review {{focus}}. Report findings by severity.',
  [{ id: 'focus', kind: 'text', default: 'the whole diff' }]
)
const raw = assembleSkillMarkdown(draft)
console.log(raw)
const parsed = parseSkillEditorDraft(raw)
if (!parsed.ok) throw new Error(JSON.stringify(parsed.violations))
console.log('lint: ok, zero violations — inputs round-trip:', JSON.stringify(parsed.draft.inputs))

// The preview IS the payload: the editor previews exactly this text and
// test-run inserts exactly this text (the M87 insertion seam).
const preview = planSkillPreview(raw, { focus: 'the staged diff' })
if (!preview.ok) throw new Error(preview.code + ': ' + preview.reason)
console.log('preview:', JSON.stringify(preview.text))
console.log('token meter:', preview.tokens, 'tokens (M42 estimate)')

// The variables palette: declared inputs first, then the built-ins.
const palette = variablePaletteEntries(parsed.draft.inputs)
console.log('palette:', palette.map((entry) => entry.token).join('  '))

// ---------------------------------------------------------------------------
// 3. "Invalid skills cannot be saved without override." — the save gate
//    the editor surface and the companion `skills save` command share.
section('3. the save gate')
const broken = assembleSkillMarkdown(draftFromForm({ name: 'review-pr', description: '' }, 'Body.'))
const refused = planSkillSave(broken)
console.log('without override:', refused.ok ? 'saved' : 'refused (' + refused.code + ')')
if (!refused.ok && refused.code === 'VIOLATIONS') {
  for (const v of refused.violations) console.log('  ' + v.code + ' [' + v.field + ']: ' + v.reason)
}
const forced = planSkillSave(broken, { force: true })
console.log('with override:', forced.ok ? 'saved to ' + forced.relPath : 'refused')
const unsafe = planSkillSave(
  assembleSkillMarkdown(draftFromForm({ name: '../escape', description: 'Escape.' }, 'Body.')),
  { force: true }
)
console.log(
  'path safety (never overridable):',
  unsafe.ok ? 'saved' : 'refused (' + unsafe.code + ')'
)

// ---------------------------------------------------------------------------
// 4. The companion half: the same gate answers `vexel-companion skills
//    save <skills-dir> <skill.md> [--force]` (M89 "Save to workspace
//    `.vexel/skills` or user dir via companion") and the bridge route
//    POST /v1/skills/save — one gate, three surfaces.
section('4. the save surfaces')
console.log('companion CLI : vexel-companion skills save <skills-dir> <skill.md> [--force]')
console.log('bridge route  : POST /v1/skills/save  { raw, force }')
console.log('editor surface: features.skillEditor (Alt+Shift+E / vexel-skill-editor-open)')
console.log('\nM89 example complete.')
