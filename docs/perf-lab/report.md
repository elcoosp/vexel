# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-21T10:39:09.981Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -2.7% | ok |
| core-secrets-scan-4kb | 0.0748 | 0.0749 | 0.2500 | -25.9% | ok |
| core-pack-plan-60-files | 1.3171 | 1.3194 | 2.0000 | -4.0% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0019 | 0.3000 | -22.7% | ok |
| loader-url-gate | 0.0049 | 0.0049 | 0.0500 | -50.2% | ok |
| skill-trust-warning-scan | 0.0132 | 0.0132 | 0.2500 | -23.6% | ok |
| git-diff-parse-200-entries | 0.0094 | 0.0095 | 0.0500 | -16.1% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
