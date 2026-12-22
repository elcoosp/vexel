# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-22T10:39:12.342Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -10.8% | ok |
| core-secrets-scan-4kb | 0.0748 | 0.1079 | 0.2500 | -22.8% | ok |
| core-pack-plan-60-files | 1.2980 | 1.3108 | 2.0000 | -0.8% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -22.6% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -53.2% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0135 | 0.2500 | -33.1% | ok |
| git-diff-parse-200-entries | 0.0094 | 0.0099 | 0.0500 | -16.3% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
