# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-23T09:30:00.287Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -6.7% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0748 | 0.2500 | -22.6% | ok |
| core-pack-plan-60-files | 1.2624 | 1.2693 | 2.0000 | -4.7% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -18.1% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -46.6% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0134 | 0.2500 | -24.5% | ok |
| git-diff-parse-200-entries | 0.0093 | 0.0094 | 0.0500 | -10.1% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
