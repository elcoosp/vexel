# ADR 0103 — Evaluation harness: a pure contract in core, corpora stay with their engines, gates fail closed (M139)

- Status: accepted (M139, milestones/M139.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q4 (M139 window); recorded in the repo at the M139 milestone PR

## Context

M139 ("Build a privacy-safe evaluation harness with golden sets and regression thresholds for all AI features, run in CI on pinned model versions") has four decisions that are expensive to reverse:

1. **Where the harness contract lives** — a new package or an existing one.
2. **Where the golden datasets live** — centralized copies or beside their engines.
3. **How determinism is guaranteed** — convention or runtime invariant.
4. **What a failed gate does** — warn or fail CI.

## Decisions

1. **The contract is a pure core module (`packages/core/src/eval-harness.ts`); the bindings live in testkit.** The catalog (feature → eval → gates), the suite runner, the pins, the upgrade workflow, the human-rating queue and the trend ledger are pure and shared by CI, benches and examples unchanged. The four M139-dependency features (M110 autolabel, M115 PII, M117 grounding, M120 security lint) bind to their REAL eval runners in `packages/testkit/src/eval-corpus.ts` — the same corpora the unit suites and benches replay, no re-implementation, no duplicated corpus that could drift.
2. **Golden dataset CASES stay beside their engines; the registry carries the licensing facts.** A centralized case copy would become a second source of truth (the drift the docs-match-code tests exist to prevent). The registry instead records license line, review stamp, case count and source module per dataset — and the harness REFUSES to gate an eval whose dataset is unreviewed, unlicensed, or missing ("Golden datasets per feature with licensing review." is enforced by construction, not by prose). All four datasets are repo-internal MIT; the review stamp says so explicitly.
3. **Determinism is a runtime invariant.** Every suite runs 3 repetitions under its seed and the harness refuses non-identical repetitions loudly (RangeError) — a seed-sensitive eval is a broken eval and fails the run instead of producing a flaky gate. Reports carry no timestamps (the M51 repair-accuracy precedent): `docs/eval-report.md` is byte-deterministic and changes only when a corpus or an engine does, so the committed dashboard diff IS the regression diff. The same-seed byte-equality is pinned by test ("Determinism checks.").
4. **Gates fail closed, coverage included.** "Every AI feature has an eval and a gate." is a coverage invariant: a catalog feature without an adapter, or with a licensing gap, refuses the overall pass even when every executed suite is green. `pnpm eval:report` exits 1 on any failure (the gate-failure drill is pinned by test), and `planModelUpgrade` requires an overall pass produced under the candidate pins ("Model upgrades require passing evals.") — a stale report cannot ride an upgrade through.
5. **The trend ledger is a bounded, release-tagged JSON document** (`docs/eval-trends.json`, cap 200 entries, deduped by release tag — the latest run of a release replaces its entry). `deriveEvalTrends` answers the per-feature pass series and names regressions honestly (passed previously, failing now); the dashboard renders the series, never a verdict without its history.

## Measured evidence (Linux, Node 24, `node packages/core/bench/eval-harness.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| Full harness run (4 suites × 3 repetitions, stub adapters) | 0.417 ms p95 | ≤ 10 ms |
| Upgrade plan | 0.0048 ms p95 | ≤ 0.1 ms |
| Report render | 0.134 ms p95 | ≤ 1 ms |
| Real corpora replay (`pnpm eval:report`, all four suites) | PASS, exit 0 | the plan's thresholds |

The REAL corpora numbers on this runner: autolabel acceptableRatio 0.9167 (≥ 0.85), PII recall 1.0 / precision 1.0 (≥ 0.9 / ≥ 0.85), grounding detectionRate 1.0 / falsePositiveRate 0.0 (≥ 0.9 / ≤ 0.1), security lint detectionRate 1.0 / falsePositiveRate 0.0 (≥ 0.85 / ≤ 0.15).

## Consequences

- Rollback: the harness adds no runtime surface to the extension — the CI gate is `pnpm eval:report`; reverting the script and the CI step restores the pre-M139 pipeline (revert note in the milestone PR). The M195 transparency dashboard consumes the ledger JSON directly.
- A new AI feature joins by adding one catalog row, one adapter binding and one dataset meta — the harness refuses to pass while any row is missing its binding, so the catalog grows honestly.
- The 200-entry ledger cap keeps the committed file bounded; the full reports live in the release archives, the ledger keeps the series.
- The human-rating queue is a core model without a UI surface yet: the autolabel goldens ride the same verdict shape today, and a future rating UI (M89 editor-adjacent) can adopt the queue unchanged.
