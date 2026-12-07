---
'@vexel/extension': minor
---

M45 — context packs: `@vexel/core` `ContextPackV1` saves a selection
(files, globs, budget override, notes, skills) as a named, slug-id pack.
Re-attach maps to the M43 planner input with identical selection rules
(property-tested round-trip through the share format, which carries rule
fields only — no file content, no snapshot — in byte-deterministic key
order). Attach stamps an FNV-1a content-hash snapshot; freshness
classifies changed/missing files and forces confirm strictly above the
20% changed ratio. Path safety is parse-time and total: absolute paths,
drive letters, backslashes and traversal refuse with `PackPathError`
(the "pack cannot reference outside workspace" security bar); unknown
versions refuse at the migration seam, unknown fields strip. The bridge
exposes the pack lifecycle over `<workspace>/.vexel/packs/<id>.json`:
`POST /v1/packs` (save), `GET /v1/packs` + `GET /v1/packs/:id`,
`POST /v1/packs/:id/attach`, `POST /v1/packs/:id/freshness` and
`POST /v1/packs/:id/delete` — signed, v2-only, slug-validated ids,
symlink-refusing hashing. Validate+plan p95 ~11 ms and freshness ~9 ms
over 5k selections (budgets 25 ms / 250 ms). ADR 0027 records the schema.
