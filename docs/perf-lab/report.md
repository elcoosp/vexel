# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-22T20:38:41.855Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -6.5% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0747 | 0.2500 | -22.6% | ok |
| core-pack-plan-60-files | 1.2372 | 1.2432 | 2.0000 | -6.6% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0018 | 0.3000 | -20.7% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -46.3% | ok |
| skill-trust-warning-scan | 0.0135 | 0.0136 | 0.2500 | -24.0% | ok |
| git-diff-parse-200-entries | 0.0096 | 0.0115 | 0.0500 | -6.7% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
