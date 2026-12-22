# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-22T21:45:12.930Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -7.0% | ok |
| core-secrets-scan-4kb | 0.0748 | 0.0749 | 0.2500 | -22.4% | ok |
| core-pack-plan-60-files | 1.2550 | 1.2603 | 2.0000 | -5.2% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0019 | 0.3000 | -19.2% | ok |
| loader-url-gate | 0.0048 | 0.0048 | 0.0500 | -46.6% | ok |
| skill-trust-warning-scan | 0.0135 | 0.0135 | 0.2500 | -23.8% | ok |
| git-diff-parse-200-entries | 0.0092 | 0.0098 | 0.0500 | -10.4% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
