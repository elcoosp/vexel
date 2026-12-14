---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M117 — answer grounding checks: unknown paths, symbols and imports.
core/answer-grounding.ts adds the grounding engine: language detection
(paths and bare code-card tokens) with the first-wave packs (TS/JS,
Python, Rust, Go — Go gates calls off per the precision plan), the
reference extraction (import forms per language, path-shaped literals
with scheme exclusion, call targets with builtin/keyword/member/short-
name filters and same-answer declarations counting as known), the
resolution port (`GroundingIndexPort` — a reference is flagged ONLY on a
definitive `false`; unknowns stay silent, so a partial index degrades to
silence, never to false alarms), the non-blocking report
(`groundCodeBlock` never throws, carries the measured `elapsedMs` against
the plan's < 200 ms per-block budget, caps annotations at 24 with an
honest truncation flag) and the declared-dependency parser
(`parseManifestDependencies` over package.json, Cargo.toml, go.mod and
pyproject.toml — unknown manifests answer null, malformed known ones
answer [], never a fake list). The companion resolves for real: the M71
index gains the exact `hasPath`/`hasSymbol` lookups and the
`grounding.check` wire method rides the `index` capability (root
manifests read from the trusted, registered workspace root only). The
extension grounds completed turns' code cards wire-first (a failed call
degrades to `skipped: 'no-index'` for THAT block only) and answers with
an inline annotation footer — kind, line, confidence label, explanation
and the nearest-known-symbol quick fix — that never alters or blocks the
answer. The kill switch is `features.answerGrounding` (default on). The
labeled eval detects 100% of the seeded hallucinations with 0 false
positives. ADR 0093 records the decisions. Bench: a 498-line block
grounds in ~20 ms p95 — an order under the plan budget.
