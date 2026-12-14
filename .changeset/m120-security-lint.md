---
'@vexel/core': minor
'@vexel/extension': minor
---

M120 — security linting of AI code (semgrep-class rules).
core/security-lint.ts adds the lint engine: 16 bundled rules over the
common CWE classes (shell assembly CWE-78, HTML injection CWE-79, SQL
concatenation CWE-89, dynamic evaluation CWE-95, TLS verification
disabled CWE-295, broken hashes CWE-327, PRNG tokens CWE-338, unsafe
deserialization CWE-502, hardcoded secrets CWE-798) in a simple pattern
DSL (one line matcher + a structural safe-shape exemption per rule — no
parsing, no flow analysis, no `g`/`y` flags so a rule can never carry
state between lines). The scan is ONE bounded pass well under the plan's
300 ms-per-block budget (6 ms p95 on a 2000-line block), runs locally in
the page / Worker / companion (pure: no node:, no DOM, no fetch), and
answers findings with severity, CWE id, line, snippet, explanation and
fix hint. Suppress-per-block rides the stable content hash
(securityLintBlockKey) with fail-closed filtering (suppressed rules are
named back; unknown ids never mute a rule) and the honest 40-finding
cap. The seeded vulnerable/safe eval corpus (33 samples across
ts/js/python/rust/go) passes the plan gate: detection 100% ≥ 85%,
false positives 0% ≤ 15%. The extension gains the security-lint surface
(local lint over fresh code cards, findings footer with explanations and
fix hints, persisted per-block suppressions through the
`vexel:security-lint:v1` store, kill switch `features.securityLint`,
default on) and the Apply gate hook: the save drawer warns on
unsuppressed findings and never blocks the write.
