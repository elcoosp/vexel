# ADR 0080 — Skills v2: compatibility-first loading, namespaced extensions, a validator not a gate

* Status: accepted (M88)
* Date: recorded at implementation

## Context

M88 (milestones/M88.md) publishes the Skills v2 spec: a SKILL.md frontmatter schema, an asset policy, a validator CLI, a migration tool and conformance fixtures. The ecosystem reality is the constraint: users already carry `~/.agents/skills` layouts and Claude-style SKILL.md files, and the format-fragmentation risk in the milestone ("Mitigation: align with widely used conventions and keep extension fields namespaced") means the spec must ADOPT conventions, not fight them. Skills are also the standing prompt-injection surface (M23's quarantine receipts, the M18 warning rules) — v2 must not loosen that.

## Decision

1. **Compatibility-first loading; the validator is a linter, not a gate.** `parseSkillV2` loads any text skill the M1 parser can read: a Claude-style file loads with its extras (`allowed-tools`, `metadata`) absorbed as metadata with warnings, and a minimal `name`+`description` skill loads with `compat: true` provenance. "Existing user skills load unchanged" is the acceptance criterion the compat fixtures pin — violations are reported by `vexel-companion skills lint` (exit 1), never by blocking a load.
2. **The schema is the M1 grammar plus one spec-owned extension.** The M1 frontmatter parser deliberately does not model nested maps, so v2 defines exactly one: the flat per-input map under `inputs:` (id/kind/required/prompt/default/options). No ecosystem defines `inputs`, so Vexel owns that grammar outright; everything else stays inside the M1 scalar/list subset.
3. **Extension fields are `x-` namespaced.** Any unknown top-level field is a spec violation (the fragmentation mitigation); `x-*` fields are preserved verbatim for vendors. The two known Claude-style fields are absorbed, not flagged.
4. **References are lazy; scripts are never executed.** `references` frontmatter carries PATHS validated through the M23 text-path policy (no traversal, no dotfiles, text extensions); content loads on demand through the M24 `getSkillRef` seam. Scripts may be listed but Vexel has no execution seam in v2 — the policy constant (`SKILL_V2_ASSET_POLICY`) is the documented contract, and nothing in the loader can run one.
5. **Migration plans, never surprises.** `planSkillsV2Migration` is a pure planner (flat `name.md` → `skills/name/SKILL.md`, text side files → lazy `references/`, binaries refused by the M23 allowlist); `skills migrate` shows the plan as a dry-run and only renames with `--apply`, inside the given root. Refusals never block the safe moves.
6. **The typed inputs reuse the M87 model.** Input declarations validate against the same kinds the M87 engine consumes (`validateTemplateInputs` on collected values), so a v2 skill's form and its rendering cannot drift apart.

## Consequences

- M89 (skill authoring) gets a lint command it can ride — editor feedback uses the same validator and fixtures, not a second opinion.
- M90 (registry client v2) can publish/verify against `SKILLS_SPEC_VERSION` (`2.0.0`) with the changelog in `docs/skills-v2.md` as the version contract; the JSON Schema file (`docs/skills-v2.schema.json`) serves third-party tooling while the validator stays the enforcement point.
- The bridge/companion listings keep their M23/M24 machinery untouched — v2 is a reader/validator layer on top, not a storage migration; adopting the v2 reader inside the listings is the follow-up seam M89/M90 consume.
