---
'@vexel/core': minor
'@vexel/companion': minor
---

M88 — Skills v2 specification and compatibility. `@vexel/core` grows
`skills-v2.ts`: the SKILL.md frontmatter schema (name, description,
version, tags, triggers, inputs, requires, license, references) with a
fail-closed validator (one violation class per spec rule, the
conformance fixtures pin all thirteen), the compatibility layer that
loads `~/.agents/skills` and Claude-style skills UNCHANGED (absorbed
`allowed-tools`/`metadata` with warnings, directory-id name fallback,
compat provenance — never a load blocker), the asset policy (references
are lazy paths through the M24 seam; scripts are listed, never
executed), the typed input declarations over the M87 model, and the
migration planner for old layouts (flat files → `skills/<name>/SKILL.md`,
text side files → lazy `references/`, binaries refused by the M23
allowlist). The spec is versioned (`SKILLS_SPEC_VERSION` 2.0.0) with
`docs/skills-v2.md` + `docs/skills-v2.schema.json` docs-match-pinned.
`@vexel/companion` adds the validator CLI: `vexel-companion skills lint
<dir>` (exit 1 on violations) and `skills migrate <dir> [--apply]`
(dry-run default). Bench: parse+validate ≤ 0.5 ms p95, compat mapping ≤
0.05 ms, 200-entry migration plan ≤ 1 ms (measured 0.05 / 0.0007 /
0.19).
