---
'@vexel/extension': minor
'@vexel/bridge': minor
'@vexel/protocol': minor
---

M51 — Repair verification: the validity oracle seam (`features/repair/verify.ts`)
with a parser-backed bridge engine (new credentialed `POST /v1/repair/verify`
route running a real tree-sitter parse over the M44 grammar loader, 16 bundled
grammars, syntax errors with positions; languages without a grammar abstain)
and the documented heuristic fallback (delimiter closure + brace balance, the
flag-disagreement `reasons` seam). The repaired-code pill gains the
`verified-syntax` badge on a positive verdict (zero false positives — broken
output never carries it) and `RepairedCodeRecord.verification` records the
verdict. The M50 differential corpus is formalized as the accuracy corpus in
`packages/testkit/src/repair-corpus.ts` — 729 cases across 22 languages with
the input contract (head + spill chunks + payload → expected, provenance per
case) — and the deterministic accuracy report (`pnpm repair:report`,
`docs/repair-accuracy.md`, CI gate): 100% accuracy / 0 false positives over
the 593 comparable entries, 136 input-side divergences named in the report.
