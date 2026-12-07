# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-07T10:58:38.586Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0022 | 0.3000 | -0.3% | ok |
| core-secrets-scan-4kb | 0.0751 | 0.0884 | 0.2500 | +0.4% | ok |
| core-pack-plan-60-files | 0.5560 | 0.5584 | 2.0000 | -5.4% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -0.3% | ok |
| loader-url-gate | 0.0049 | 0.0049 | 0.0500 | -5.8% | ok |
| skill-trust-warning-scan | 0.0135 | 0.0135 | 0.2500 | +0.8% | ok |
| git-diff-parse-200-entries | 0.0091 | 0.0092 | 0.0500 | -7.2% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
