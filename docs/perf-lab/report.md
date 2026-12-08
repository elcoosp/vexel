# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-08T10:13:31.969Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -11.4% | ok |
| core-secrets-scan-4kb | 0.0748 | 0.0749 | 0.2500 | -24.5% | ok |
| core-pack-plan-60-files | 1.3001 | 1.3007 | 2.0000 | -0.8% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0018 | 0.3000 | -24.7% | ok |
| loader-url-gate | 0.0049 | 0.0050 | 0.0500 | -52.4% | ok |
| skill-trust-warning-scan | 0.0133 | 0.0134 | 0.2500 | -35.4% | ok |
| git-diff-parse-200-entries | 0.0096 | 0.0098 | 0.0500 | -14.3% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
