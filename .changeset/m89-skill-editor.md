---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
'@vexel/bridge': minor
'@vexel/protocol': minor
---

M89 — Skill authoring: editor, live preview, lint, test-run.
`@vexel/core` grows `skill-editor.ts`: the schema-aware frontmatter form
spec (`SKILL_EDITOR_FIELDS`), the deterministic SKILL.md assembler (spec
field order, declared inputs round-trip byte-identically through the
M87 model), `parseSkillEditorDraft` (the SAME `parseSkillV2` validator
the conformance fixtures pin — the editor cannot disagree with
`skills lint` or the palette), `planSkillPreview` (the M87 engine over
the draft body with sample inputs; the token meter is the M42 estimate,
and the preview text IS the test-run payload), `planSkillSave` (the
shared save gate: "Invalid skills cannot be saved without override." —
`force` overrides spec violations only; the path-safety refusal is never
overridable) and `variablePaletteEntries` (declared inputs first, then
the built-ins). The extension adds the `skill-editor` feature (kill
switch `features.skillEditor`, default on): the editor dialog with the
schema-aware form, Markdown body, variables palette, live preview with
per-input sample fields, inline lint, an explicit override button, and a
test-run that dispatches the M87 `vexel-template-insert` seam (no send
seam exists). The save rides the new `skills.save` rpc over
`POST /v1/skills/save` (bridge: `saveLocalSkill`, planSkillSave-gated)
and the companion CLI grows `skills save <skills-dir> <skill.md>
[--force]`. Bench: assemble ≤ 0.2 ms p95, inline lint ≤ 0.5 ms, preview
render ≤ 1 ms, save gate ≤ 0.5 ms (measured 0.014 / 0.034 / 0.030 /
0.019).
