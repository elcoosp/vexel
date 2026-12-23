# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-23T11:43:33.113Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -6.9% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0747 | 0.2500 | -22.6% | ok |
| core-pack-plan-60-files | 1.2728 | 1.2765 | 2.0000 | -3.9% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -18.9% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -46.3% | ok |
| skill-trust-warning-scan | 0.0133 | 0.0135 | 0.2500 | -25.0% | ok |
| git-diff-parse-200-entries | 0.0091 | 0.0094 | 0.0500 | -11.3% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
