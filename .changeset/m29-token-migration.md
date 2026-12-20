---
'@vexel/ui': minor
'@vexel/extension': minor
---

M29 — the token migration end state: the last 19 surface styles leave the
legacy `ui-tokens.ts` constants and the file is deleted. `@vexel/ui` gains
the non-color primitives the milestone names (`packages/ui/src/primitives.ts`
→ generated `--vx-font-sans/--vx-font-mono`, `--vx-radius-pill/panel/card/
row/chip`, `--vx-shadow-popover/floating/subtle` at both document and
shadow-tree scope, plus the `--vx-accent-tint` role the palette-ui row
highlight consumed) so the 19-surface migration onto `var(--vx-…)` is
mechanical and every Vexel surface colors through the themed generated
tokens (light/dark/high-contrast, forced-colors aware). Spacing stays
per-surface px — the surfaces share no measured scale, minted-but-unused
spacing constants were deliberately not added. The M196 deprecation record
`dep-ui-tokens-legacy-constants` is resolved (registry + docs/maintenance.md

- AGENTS.md module map), the migration is pinned by the import-boundary scan
  `packages/extension/test/unit/ui-token-migration.test.ts` and the extended
  `packages/ui/test/tokens-gen.test.ts` (RED first: 7 failures over the
  missing primitive variables, the live file and the 19 imports).
