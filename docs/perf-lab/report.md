# Performance lab report (M27, generated — do not edit by hand)

Generated: 2026-12-23T14:30:39.592Z

| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |
|---|---|---|---|---|---|
| protocol-validate-request | 0.0015 | 0.0015 | 0.3000 | +0.5% | ok |
| core-secrets-scan-4kb | 0.0749 | 0.0749 | 0.2500 | +0.0% | ok |
| core-pack-plan-60-files | 1.3313 | 1.3466 | 2.0000 | +5.2% | ok |
| bridge-router-gate-steps | 0.0018 | 0.0018 | 0.3000 | -4.5% | ok |
| loader-url-gate | 0.0047 | 0.0068 | 0.0500 | -4.8% | ok |
| skill-trust-warning-scan | 0.0134 | 0.0135 | 0.2500 | +0.2% | ok |
| git-diff-parse-200-entries | 0.0094 | 0.0100 | 0.0500 | +3.2% | ok |

All budgets within limits; no baseline regression beyond the noise-aware tolerance.
