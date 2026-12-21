# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-21T13:17:46.043Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -10.0% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0747 | 0.2500 | -23.0% | ok |
| core-pack-plan-60-files | 1.3045 | 1.3070 | 2.0000 | -0.3% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0020 | 0.3000 | -21.8% | ok |
| loader-url-gate | 0.0049 | 0.0049 | 0.0500 | -52.2% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0134 | 0.2500 | -33.3% | ok |
| git-diff-parse-200-entries | 0.0092 | 0.0093 | 0.0500 | -18.4% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
