# ADR 0093 — Answer grounding: flag only on definitive misses, resolve through the M71 index and root manifests, annotate non-blocking (M117)

- Status: accepted (M117, milestones/M117.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M117 window); recorded in the repo at the M117 milestone PR

## Context

M117 (milestones/M117.md) asks for the answer grounding checks: "Check code answers against the workspace index and flag references to files, symbols and imports that do not exist." Hallucinated APIs and paths are the most common wasted time — but the plan's own risk register names the failure mode of naive linters: "Risk: false positives erode trust. Mitigation: confidence labels and per-language gating." The acceptance criteria pull in both directions at once:

- "Detects ≥ 90% of seeded hallucinations in the eval set with ≤ 10% false positives."
- "Annotations are non-blocking."
- "Runs < 200 ms per block."

The workspace index (M71) and the declared dependencies (root manifests) are the two ground-truth sources; both live companion-side. The response model (M49) is where the code blocks live extension-side.

## Decisions

1. **Precision is structural: flag ONLY on a definitive miss.** The `GroundingIndexPort` answers `boolean | null` — `null` is "unknown" and every unknown stays silent. A partial index (no symbol table, no parsed manifests, a capability the session did not negotiate) degrades to silence, never to false alarms. This is the same discipline the M18 scanner and the M92 ingestion use: the engine never guesses.
2. **The index data stays companion-side; the engine is one pure core module.** `core/answer-grounding.ts` is pure logic (no `node:`, no DOM); the companion implements the port over `WorkspaceIndex.hasPath`/`hasSymbol` (new exact-lookup statements — the fuzzy `searchPaths`/`searchSymbols` stay untouched) plus `readDeclaredDependencies`, which parses the FOUR root manifests (package.json, Cargo.toml, go.mod, pyproject.toml) through `parseManifestDependencies` — read ONLY from the trusted, registered workspace root, never from a caller-supplied path. The `grounding.check` wire method rides the `index` capability, one block per call, under the 12 s timeout.
3. **Per-language packs with per-language call gating.** TS/JS, Python, Rust and Go ship first (the plan's list). Go's call dimension is gated OFF in the first wave (receiver-method surface is huge; only imports and paths ground); Rust skips macros structurally (`name!(` never matches the call grammar) and `Type::assoc(` via the member lookbehind; Python resolves import roots against the normalized distributions (`Beautiful_Soup4` → `beautiful-soup4`) with the known import-name mismatch documented as a residual risk. Builtins, keywords, members (`obj.method(`), short names (< 3 chars) and same-answer declarations never flag — the declaration filter is what keeps the clean blocks clean.
4. **Non-blocking by construction.** `groundCodeBlock` returns a report for EVERY input and never throws (hostile-input tests pin it); the extension renders an annotation footer under checked code cards and never alters, holds or cancels the answer; a failed wire call degrades that one block to `skipped: 'no-index'` (one broken block never poisons the others). The kill switch `features.answerGrounding` disables the whole surface.
5. **Confidence labels carry the epistemic weight.** File/dependency facts (`unknown-import`, `unknown-path`) answer `high`; symbol calls answer `medium` with the nearest known symbol as the quick fix (bounded edit distance ≤ 2 over the known vocabulary, capped at 256 candidates). The relative-import dedupe resolves each reference once (an import that also matches the path grammar never annotates twice).
6. **Honest caps.** `GROUNDING_MAX_ANNOTATIONS` (24) truncates with a flag, `GROUNDING_MAX_REFS` (400) bounds the scan per block, and the wire request caps code at 200 kB. The measured `elapsedMs` rides every result so the plan's 200 ms budget is observable, not assumed.

## Measured evidence (Linux, Node 24, packages/core/bench/answer-grounding.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Per-block p95 (498 lines, ~500 refs, in-memory index) | ~20 ms | < 200 ms (plan) |
| Manifest parse p95 (100-dep package.json + 80-dep Cargo.toml) | ~0.5 ms | ≤ 25 ms |
| Labeled eval (10 seeded dirty blocks over 4 clean) | 100% detected, 0 FP | ≥ 90% / ≤ 10% |

## Consequences

- False positives are bounded by construction: a reference needs a definitive index miss AND a non-filtered grammar position to annotate. The labeled eval pins 0 FP on clean blocks; precision regressions show up as eval failures, not as user complaints.
- The companion is required for grounding (the index is the ground truth); without it the surface is silent — documented degradation, not a hidden stub.
- Python's import-name ↔ distribution-name mismatch (bs4/beautifulsoup4-class cases) remains the known FP source; the message text always says "verify before running" and never blocks.
- New language packs extend `GROUNDING_LANGUAGES`, the extraction branch and the call policy table — the resolution and annotation layers are language-agnostic.
