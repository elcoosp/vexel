# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-06T16:19:43.156Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | +0.2% | ok |
| core-secrets-scan-4kb | 0.0749 | 0.0802 | 0.2500 | +0.2% | ok |
| core-pack-plan-60-files | 0.6029 | 0.6061 | 2.0000 | +2.5% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | +1.8% | ok |
| loader-url-gate | 0.0049 | 0.0049 | 0.0500 | -6.0% | ok |
| skill-trust-warning-scan | 0.0133 | 0.0134 | 0.2500 | -0.1% | ok |
| git-diff-parse-200-entries | 0.0091 | 0.0091 | 0.0500 | -7.6% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
