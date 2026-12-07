---
'@vexel/extension': minor
---

M42 — token estimation engine and budget meter knobs: the M1 `len/4` stub is
replaced at the same `estimateTokens` seam by a calibrated BPE-lite engine
(`@vexel/core` tokens.ts): five content families (prose, code per language,
JSON, YAML, minified) with constants fitted against public OpenAI `gpt2`
reference counts over a committed 45-sample corpus — measured median error
2.4% and p95 12.4% (bar: ≤8% / ≤20%), 100 kB counted in ~1.3 ms p95, and an
incremental counter whose streaming totals equal the batch count exactly.
The M41 attachment meter reads its thresholds from the new
`context.warnPercent` (default 80) and `context.calibrationPercent`
(default 100) settings, labels get 9-locale translations, and content above
200 kB counts through a token Worker (`features/token-counter.ts` +
`token-worker.ts`, injected-spawn seams, fail-closed to the sync estimator)
so large attachments never block the main thread; deferred items render the
byte-ratio placeholder and land the exact calibrated count on refinement.

M43 — context engine v1: `@vexel/core` `planContext` builds a token-budgeted
`ContextBundle` (selections > entry points/manifests > recently changed >
source > config > docs > tests) with stat-before-read, capped partial reads,
symlink refusal, head/tail/signature truncation with visible markers,
workspace-policy and secret-scan denies, and machine-readable skip reasons
rendered in the document. The bridge exposes it at `POST /v1/context/plan`
(signed, workspace-scoped, M18-scanned, docs regenerated) and the
extension's local fs-host folder pack rides the same engine, honoring
`context.honorIgnore` and `context.tokenBudget`; the 50k-file plan p95 is
~357 ms against the 3 s budget.
