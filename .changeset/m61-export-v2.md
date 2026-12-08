---
'@vexel/core': minor
'@vexel/extension': minor
---

M61 — Export v2. `@vexel/core/src/export.ts` adds the pure builders:
`buildExportDocument` (selection — "100% of selected turns" — plus
include/exclude code, citations and attachments), `serializeExportMarkdown`
(YAML front matter with date/source URL/model label/schema, stable heading
levels — answer headings demoted below the document structure — and
BUG-13-safe fences), `serializeExportHtml` (self-contained offline HTML
with embedded CSS, the print stylesheet for PDF, and a trusted `highlight`
seam), `serializeExportJson` over the versioned `vexel.export/v1` schema
with the fail-closed `parseExportJson` re-import validator (the M108
contract), and `exportChunks` — the streaming primitive whose
concatenation is byte-identical to the serializers. The extension's export
dialog (`features/export-panel.ts`) rides the M30 vx-dialog primitive:
format picker, include switches, per-turn selection, the M18 outbound scan
with `secrets.scanMode` (redact exports the redacted document, block
refuses the download), and the chunked download that awaits between
chunks — 1000 turns generate in ~10 ms (budget 2 s) without freezing a
frame. The HTML format highlights through the M52 pure tokenizer. The
panel opens from the M60 rail's Export… action.
