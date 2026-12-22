# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-22T11:35:51.828Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -10.4% | ok |
| core-secrets-scan-4kb | 0.0749 | 0.0749 | 0.2500 | -22.6% | ok |
| core-pack-plan-60-files | 1.2982 | 1.3021 | 2.0000 | -0.8% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0021 | 0.3000 | -22.8% | ok |
| loader-url-gate | 0.0047 | 0.0047 | 0.0500 | -54.1% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0135 | 0.2500 | -33.1% | ok |
| git-diff-parse-200-entries | 0.0093 | 0.0093 | 0.0500 | -18.0% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
