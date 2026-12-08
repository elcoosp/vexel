---
'@vexel/extension': minor
---

M108 — Thread library: local store, import, dedupe, tags. An opt-in local
library of the conversations YOU capture, stored in extension-origin
chrome.storage and ENCRYPTED AT REST as ONE sealed AES-GCM envelope
(`vexel:thread-library:v1`, PRIV inventory entry added — the M94/M20 vault
discipline; plaintext exists only in memory and on the extension-internal
rpc wire). Schema v1 over the M61 export turns (LibraryThreadV1: title,
source/model metadata, turns/blocks with attachments metadata, tags,
collection, pin/archive, fnv1a64 content hash, size) — capture rides the
exact M61 seam the export dialog uses (`collectExportSource` →
`buildExportDocument`), on demand from the panel (Alt+Shift+L, remappable)
and optionally on the streaming→complete edge over the M10 observer hub
(`library.autoCapture`, a second opt-in). Dedupe by content hash is
structural — turn ids excluded, so a re-captured thread dedupes onto its
stored twin instead of duplicating; tags (normalized, capped), collections,
pin and archive are pure decision tables behind `library.act`; retention
keeps pinned threads first under the configured cap (default 200). Import
accepts the `vexel.library/v1` bundle and the M61 `vexel.export/v1`
document, both parsed fail-closed, and export answers the same bundle or a
Markdown document; the JSON round-trip is byte-identical over every field
(pinned by tests). Clear-all resets the store to the empty envelope. Bench:
capture of a 200-turn thread 0.51 ms p95 against the < 1 s acceptance
budget (background wire = off the page's main thread); dedupe sweep over
500 threads 0.51 ms p95. All strings extracted and translated across the 9
locales; ADR 0035 records the schema and privacy decisions.
