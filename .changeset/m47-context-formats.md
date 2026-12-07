---
'@vexel/extension': minor
---

M47 — context formats and collision-safe fencing (BUG-13): `@vexel/core`
`context-format.ts` renders per-file attachment blocks in the three plan
formats — markdown (default) over the collision-safe core `fence()`
(wrapper run always longer than any run inside, so "Files with nested
fences round-trip"), CDATA-safe xml (`]]>` becomes the
`]]]]><![CDATA[>` idiom, attribute-escaped paths) and the plain banner
(documented tradeoff: no escaping) — with the line-number gutter
(content lines only) and the fixed payload marker spec
`[… N lines omitted …]` ("Marker text localized only in UI, never in
payload"). The M43 planner renders its file blocks through the module,
replacing the fixed 4-backtick `fenceBlock` that was the BUG-13
corruption shape; `POST /v1/context/plan` carries the per-request
`format`/`lineNumbers` override (unknown formats → 400 E_INVALID) — the
persisted extension setting lands with the attachment-surface milestone
that consumes this seam. Structural validity per format is pinned in the
suite and run over the corpus by the new bench (render+validate over 200
files ≤ 4.5 ms p95, budget 25 ms). Stable ordering stays the planner's
ranking. ADR 0029 records the formats, the validity contract and the
markdown-default evaluation note.
