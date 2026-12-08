---
'@vexel/extension': minor
---

M60 — thread model and navigation rail v2. The thread gets a pure outline
(`features/thread-model.ts`): stable IDs per turn/block
(`vexel-turn-<n>-block-<m>`, keyed on the M59 index ordinal), rail items
for prompts, H2/H3 sections and code blocks with filenames (first-line
comment token via the M52 registry), search-within-rail and the
`resolveRailNavigation` decision table (next/prev prompt, next/prev code
block). The rail (`features/thread-rail.ts`) renders the outline as an
ARIA tree (role=tree/treeitem/group, aria-level/aria-expanded, roving
tabindex) with `↑`/`↓`/`Home`/`End`, `→`/`←` expand-collapse (APG pattern),
`Enter` jump and `n`/`p`/`c`/`C` keyboard navigation, a search filter, and
collapsible turn groups. Refresh is observer-driven — the pre-M60
fixed-delay refresh bursts (100…2700 ms) are gone — detached turns are
first-class entries sourced from the M59 plain-text index ("100% of turns
navigable regardless of virtualization"), and jumps restore
content-visibility containment first. `thread-tools.ts` keeps export/copy
and delegates the rail. Bench: 310-turn outline ≤ 2 ms p95, rail search
≤ 1 ms p95, 310 nav commands ≤ 0.5 ms p95.
