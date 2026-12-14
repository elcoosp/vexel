---
'@vexel/core': minor
'@vexel/testkit': minor
---

M139 — Evaluation harness for on-device features. Core gains the pure
harness contract: the eval catalog answering "Every AI feature has an
eval and a gate." (M110 autolabel titles ≥ 85%, M115 PII recall ≥ 90% /
precision ≥ 85%, M117 grounding detection ≥ 90% / FP ≤ 10%, M120
security lint detection ≥ 85% / FP ≤ 15% — each feature's own
plan-pinned bar), the golden dataset registry with the fail-closed
licensing review (an unreviewed or unlicensed dataset cannot gate), the
seeded suite runner with the 3-repetition determinism invariant (a
seed-sensitive eval is refused loudly, never a flaky gate), the fail-
closed coverage verdict (a catalog feature without an adapter refuses
the overall pass), the model pins and the upgrade workflow
("Model upgrades require passing evals." — an overall pass produced
under the candidate pins, an unknown feature refused, a stale report
rejected), the human-rating queue for the subjective evals, the bounded
release trend ledger with the honest regression list ("Dashboard of
trends."), and the byte-deterministic markdown report ("Reports
published per release." — the M51 precedent, no timestamps). Testkit
binds the four REAL eval runners over their existing corpora (the M110
human-rated sample, the M115 labeled PII corpus, the M117 seeded
hallucination blocks, the M120 vulnerable/safe corpus) — no duplicated
corpus. CI gains `pnpm eval:report`: it writes `docs/eval-report.md` +
`docs/eval-trends.json` and exits 1 on any failed suite, missing
coverage or licensing gap (ADR 0103); the measured run passes all four
suites (autolabel 0.9167, PII 1.0/1.0, grounding 1.0/0.0, lint 1.0/0.0).
