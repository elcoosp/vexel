# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-06T14:28:31.674Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -0.3% | ok |
| core-secrets-scan-4kb | 0.0747 | 0.0749 | 0.2500 | -0.1% | ok |
| core-pack-plan-60-files | 0.5889 | 0.6052 | 2.0000 | +0.2% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -1.1% | ok |
| loader-url-gate | 0.0049 | 0.0049 | 0.0500 | -6.0% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0136 | 0.2500 | +0.3% | ok |
| git-diff-parse-200-entries | 0.0095 | 0.0100 | 0.0500 | -3.6% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
