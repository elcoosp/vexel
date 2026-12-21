# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-21T08:05:37.963Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -2.1% | ok |
| core-secrets-scan-4kb | 0.0747 | 0.0748 | 0.2500 | -26.0% | ok |
| core-pack-plan-60-files | 1.2738 | 1.2811 | 2.0000 | -7.1% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -20.0% | ok |
| loader-url-gate | 0.0050 | 0.0050 | 0.0500 | -49.8% | ok |
| skill-trust-warning-scan | 0.0133 | 0.0134 | 0.2500 | -22.9% | ok |
| git-diff-parse-200-entries | 0.0091 | 0.0092 | 0.0500 | -18.9% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
