# Skill editor (M89)

The in-extension skill authoring surface: an editor dialog with a schema-aware
frontmatter form, a Markdown body editor, a variables palette, a live preview
with sample inputs and a token meter, inline lint, a save gated by the Skills v2
validator, and a test-run that inserts the rendered text into the composer
without sending.

Milestone: `milestones/M89.md` (track SKILL, v1.5.0). The pure model lives in
`packages/core/src/skill-editor.ts`; the surface is
`packages/extension/src/features/skill-editor.ts` (feature id `skill-editor`,
kill switch `features.skillEditor`, default on).

## Surfaces of one gate

The acceptance criterion — "Invalid skills cannot be saved without override." —
is enforced by ONE function (`planSkillSave`) shared by three surfaces:

| Surface | Entry |
|---|---|
| Editor dialog | Save button — refuses invalid drafts, explicit "Save anyway (override)" passes `force: true` |
| Bridge | `POST /v1/skills/save` (`{ raw, force }`) — refused drafts answer `E_INVALID` with the violation codes and write nothing |
| Companion CLI | `vexel-companion skills save <skills-dir> <skill.md> [--force]` — exit 1 on a refusal |

`--force` (and the override button) override **spec violations only**. The
path-safety refusal — a name that is not a kebab id has no safe
`skills/<name>/SKILL.md` target — is **never overridable**, on any surface.

## The chain

`draftFromForm` → `assembleSkillMarkdown` → `parseSkillEditorDraft` →
`planSkillPreview` is the whole create → lint → preview path:

- **Assemble** emits the frontmatter in the spec field order (name,
  description, version, tags, triggers, inputs, requires, license,
  references); the declared `inputs` ride the M87 model verbatim and
  round-trip byte-identically.
- **Lint** is the same `parseSkillV2` validator the conformance fixtures pin —
  the editor cannot disagree with `skills lint` or the palette.
- **Preview** renders the body through the M87 engine with the sample values;
  the token meter is the M42 estimate the engine returns. The preview text is
  exactly what test-run inserts (the M87 preview-equals-payload guarantee).
- **Test-run** dispatches `vexel-template-insert` (the M87 seam). The editor
  has no send seam: nothing is ever submitted automatically.

## Keyboard model

Every control is a real button/input/textarea with an accessible name, none is
tab-negative, Escape closes the dialog, and focus returns to the opener (the
M30/BUG-30 `saveFocus` seam). The editor opens through the
`vexel-skill-editor-open` DOM event or `Alt+Shift+E` on AI-Mode pages.

## Benchmarks

`node packages/core/bench/skill-editor.bench.ts` (in the `pnpm bench` chain):
assemble ≤ 0.2 ms p95, inline lint ≤ 0.5 ms p95, preview render ≤ 1 ms p95,
save gate ≤ 0.5 ms p95 — the chain runs per keystroke, so each step must stay
imperceptible.

Run `node examples/skill-editor.mts` for the end-to-end walkthrough without a
browser.
