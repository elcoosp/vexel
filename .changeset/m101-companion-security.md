---
'@vexel/testkit': minor
'@vexel/core': patch
'@vexel/companion': patch
---

M101 — companion security review and protocol fuzzing: the M26 fuzz
registry gains four coverage-guided targets over the companion's
highest-privilege parsing surfaces — `companion-framing` (the M65
length-prefixed Native-Messaging decoder: fragmentation, the 1 MiB cap and
the poison-permanence rule), `companion-envelope` (the JSON envelope
grammar through `validateEnvelope`), `path-policy` (the SEC-06 write
decision table) and `patch-parse` (the M55 patch parser) — beside the
protocol/tarball pair, with verified seed/crash corpus entries replayed in
`pnpm test:unit`, a per-target bench, and the nightly budget rebalanced
across all six targets. The first sessions caught two real findings, both
closed with regression pins: F-1, `parsePatch` returned hostile
`diff --git` guess paths (absolute/traversal) from hunk-only git patches —
`checkPatchPath` now guards the guess route in `@vexel/core`; F-2, the
fuzz session's crash oracle minimized every artifact to a 0-byte
non-reproducer — the oracle now tests the minimizer's candidate. The
privilege review (capabilities, sandbox, temp files, env) and the pen-test
readiness scope/tracker live in docs/security/; CodeQL
(javascript-typescript, security-and-quality) runs in CI, and the review
closed L-1 by moving the review-staging temp file into an O_EXCL mkdtemp
directory.
