---
'@vexel/extension': minor
---

M50 — Code repair v2: the repair engine split into pure stages (detect →
assemble → validate in `features/repair/pure.ts`, no DOM; the transactional
renderer extracted to `features/repair/transaction.ts`), the sibling
absorption decision table ported verbatim behind the `RepairAssembler`
interface, the authoritative payload path wired through the M49
`readPayloadCarrier` seam (payload full code replaces head + spill,
`RepairedCodeRecord.provenance` records which path won), a loop guard —
content-hash card signatures (FNV-1a) plus a max-3 no-progress re-scan
budget per card per stream, and debug bundle v2: on-demand assembly from the
live DOM, no retained pre/post outerHTML per repaired card. Differential
corpus (real fixtures + authored seeds) pins ≥ 99% reconstructed-vs-
authoritative content agreement; fast-check properties pin non-destructive
bailout (head always a prefix) and idempotency under random sibling noise.
