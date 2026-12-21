# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-21T14:36:45.620Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -11.1% | ok |
| core-secrets-scan-4kb | 0.0747 | 0.0748 | 0.2500 | -22.8% | ok |
| core-pack-plan-60-files | 1.3071 | 1.3117 | 2.0000 | -0.1% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0019 | 0.3000 | -24.3% | ok |
| loader-url-gate | 0.0049 | 0.0050 | 0.0500 | -52.1% | ok |
| skill-trust-warning-scan | 0.0132 | 0.0132 | 0.2500 | -34.2% | ok |
| git-diff-parse-200-entries | 0.0092 | 0.0095 | 0.0500 | -18.2% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
