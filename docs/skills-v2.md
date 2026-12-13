# Skills v2 — the SKILL.md specification

> spec-version: 2.0.0
> Implemented by `@vexel/core` (`packages/core/src/skills-v2.ts`); validated
> by `vexel-companion skills lint` and the conformance fixtures in
> `packages/core/test/fixtures/skills-v2/`.

Skills are Vexel's extensibility seed — and a prompt-injection surface.
Skills v2 makes the on-disk format explicit, validator-enforced, and
compatible with the ecosystems users already have (`~/.agents/skills`
layouts and Claude-style SKILL.md files load **unchanged**, through the
compatibility layer, with honest provenance).

## Design rules (ADR 0080)

1. **Fail-closed validation, compatibility-first loading.** Spec violations
   are caught by the validator (and the `skills lint` CLI); loading an
   existing third-party skill is never blocked by fields Vexel does not
   know — the known Claude-style extras are absorbed as metadata with a
   warning.
2. **Extension fields are namespaced.** Any frontmatter field outside the
   schema below must start with `x-` (the fragmentation mitigation). The
   two known legacy fields (`allowed-tools`, `metadata`) are absorbed with
   a warning instead of a violation.
3. **References are lazy; scripts are never executed.** Reference PATHS in
   frontmatter point at text files whose content loads on demand through
   the M24 `getSkillRef` seam. A skill may list scripts; Vexel lists them
   as metadata and **never executes them** in v2 — there is no execution
   seam. This repeats the M23 trust model: skills are text.

## The frontmatter schema

The grammar is the M1 scalar/list subset (`packages/core/src/frontmatter.ts`)
plus one spec-owned extension: the flat per-input map under `inputs:`.

| Field | Type | Required | Rule |
|---|---|---|---|
| `name` | string | yes | kebab id `[a-z0-9][a-z0-9-]*`, ≤ 64 chars; falls back to the directory id (compat) |
| `description` | string | yes | ≤ 1024 chars — the palette row's second line |
| `version` | string | no | semver `MAJOR.MINOR.PATCH[-pre]`; present ⇒ the author declares v2 |
| `tags` | string list | no | ≤ 10 lowercase tags |
| `triggers` | string list | no | ≤ 5 lowercase palette words (`[a-z0-9/_-]`) |
| `inputs` | input map list | no | ≤ 8 typed inputs (below) |
| `requires` | string list | no | lowercase capability tokens (`[a-z][a-z0-9._-]*`) |
| `license` | string | no | SPDX expression (identifiers joined by `AND`/`OR`/`WITH`) |
| `references` | string list | no | relative text-file paths — the M23 path policy (no traversal, no dotfiles, text extensions); loaded lazily |
| `mode` | boolean | no | M93 session-mode skill — `mode: true` lists the skill as a session mode; its body is the scoped thread instruction the mode bar composes with the draft (see `docs/session-modes.md`). The frontmatter grammar scalarizes values, so the unquoted (or quoted) `true`/`false` literals are coerced for this field only; anything else is a `BAD_MODE` violation. |

`x-*` fields are preserved verbatim and reported to the UI as vendor
extensions.

### The `inputs:` grammar

```
inputs:
  - id: tone
    kind: choice          # text | choice | file
    required: true
    prompt: How terse?
    options:
      - terse
      - detailed
  - id: focus
    kind: text
    default: the public API
```

- `id` — kebab, ≤ 40 chars, unique across the skill; the `{{id}}` the M87
  engine consumes.
- `kind` — one of `text`, `choice`, `file`.
- `required` — only `true` is meaningful; required inputs cannot carry a
  `default` (the default would mask the prompt).
- `options` — choice inputs MUST declare them; a `default` must be one of
  them.
- The M87 tables (`validateTemplateInputs`) validate collected values
  against these declarations at insertion time.

## The compatibility layer

| Layout | Behavior |
|---|---|
| Claude-style SKILL.md (`allowed-tools`, `metadata`) | loads unchanged; extras absorbed with warnings (`mapLegacySkillFields`) |
| Minimal agents-style skill (`name` + `description`) | loads unchanged with `compat` provenance |
| Frontmatter `name` missing | the directory id becomes the name (compat) |
| Old layouts (flat `name.md`, unstructured `name/`) | `planSkillsV2Migration` plans the v2 moves; `vexel-companion skills migrate` applies them after a dry-run |

`compat: true` means "loaded through the compatibility layer" — the skill
did not declare the full v2 schema. It is provenance for the UI, never a
blocker.

## The validator CLI

```
vexel-companion skills lint <dir>     # validate every <dir>/*/SKILL.md
vexel-companion skills migrate <dir> [--apply]   # dry-run by default
```

`skills lint` exits non-zero when any skill has violations; each violation
carries `code`/`field`/`reason` (see `SKILL_V2_VIOLATION_CODES`).

## Conformance fixtures

`packages/core/test/fixtures/skills-v2/` — `valid-minimal/`,
`valid-full/`, `claude-style/` (must load), and one directory per violation
class under `violations/` (must be caught, each tagged with its expected
code in a body comment). The test suite walks them all — "Validator catches
all spec violations in the fixture set."

## JSON Schema

`docs/skills-v2.schema.json` mirrors the table above for tooling; the
docs-match test pins its `required` list and property set against the
validator. The validator remains the enforcement point — the schema file
is for editors and third-party tooling.

## Changelog

### 2.0.0 — 2027 (M88)

- Initial published spec: the frontmatter schema (name, description,
  version, tags, triggers, inputs, requires, license, references), the
  flat `inputs:` grammar, the `x-` namespace rule, the compatibility layer
  for `~/.agents/skills` and Claude-style skills, the asset policy
  (references lazy, scripts never executed), the validator CLI and the
  migration planner.
- M93 (additive, same spec version): the `mode` boolean field — a skill
  with `mode: true` is a session-mode definition; the extension's mode
  picker lists it and applies its body as the scoped thread instruction.
  Additive and back-compatible: skills without `mode` parse exactly as
  before, and `mode: false` is an explicit "not a mode".
