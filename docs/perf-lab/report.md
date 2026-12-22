# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-22T19:19:47.434Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -6.2% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0746 | 0.2500 | -22.7% | ok |
| core-pack-plan-60-files | 1.2664 | 1.2708 | 2.0000 | -4.4% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0019 | 0.3000 | -19.0% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -46.8% | ok |
| skill-trust-warning-scan | 0.0133 | 0.0134 | 0.2500 | -24.9% | ok |
| git-diff-parse-200-entries | 0.0092 | 0.0092 | 0.0500 | -10.6% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
