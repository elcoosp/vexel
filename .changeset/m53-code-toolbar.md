---
'@vexel/extension': minor
---

M53 — Code block toolbar v2: one shadow-root component per repaired card
(`features/code-toolbar/`) unifying the scattered controls — copy variants
(raw byte-exact via the M52 exact-source seam, as Markdown fence through the
M1 collision-safe core fence, with filename header using the M52 grammar
registry's comment syntax; a formatted variant is supported and deduped when
it equals raw), wrap, collapse and line numbers (shadow gutter, scroll-synced,
user-select: none) with native keyboard activation under a role="toolbar"
container, no `copy`-event interception (the M0 native-copy override stays
untouched), and re-attach guarded per card so repair re-renders never
duplicate toolbars. Wrap/collapse/line numbers persist per language through
the new `vexel:code-toolbar-prefs:v1` store (bounded per-language map,
inventoried; PRIVACY.md/store listing regenerated). All six new strings are
extracted and translated across all 9 locales. Gates: unit + dom suites, the
byte-exactness property (fast-check, 300 runs), `bench/code-toolbar.bench.ts`
(variants 0.28 ms p95 for 12 kB, prefs patch 0.0009 ms p95, shadow attach
0.14 ms p95) and the runnable `examples/code-toolbar.mts`.
