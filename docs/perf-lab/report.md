# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-21T20:01:04.372Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | -10.8% | ok |
| core-secrets-scan-4kb | 0.0746 | 0.0781 | 0.2500 | -23.0% | ok |
| core-pack-plan-60-files | 1.2943 | 1.3135 | 2.0000 | -1.1% | ok |
| bridge-router-gate-steps | 0.0019 | 0.0019 | 0.3000 | -23.4% | ok |
| loader-url-gate | 0.0047 | 0.0047 | 0.0500 | -54.1% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0135 | 0.2500 | -33.4% | ok |
| git-diff-parse-200-entries | 0.0092 | 0.0113 | 0.0500 | -18.3% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
