---
'@vexel/extension': minor
---

M49 — Response model: structured turns/blocks and the stream-data spike.
`adapters/response-model.ts` builds ordered blocks (heading/text/list/
table/citation/code) over the answer body with provenance flags —
`authoritative` when the card's documented `TgQPHd|||[[…]]` payload backs
the code (payload-first, card-local so a sibling card's payload can never
leak) and `reconstructed` when the visible DOM text is all there is (the
mutation-tested fallback). Features consume the model through the new
optional `adapter.responseModel()` seam without touching the DOM; the
canary reports per-fixture `payloadCoverage` (52 fixtures, 34 code
blocks, 2 payload-backed on the generated corpus) every six hours; the
corpus gains the `code-payload` / `code-payload-mixed` carrier fixtures;
ADR 0030 records the payload-first decision with the quantified coverage
numbers and the failure-mode table. Bench: per-turn model ≤ 0.5 ms p95,
30-turn thread ≤ 5 ms p95, carrier read O(microseconds).
