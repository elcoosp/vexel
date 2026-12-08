---
'@vexel/extension': minor
---

M61 — Export v2: the export dialog replaces the one-dump Markdown export.
Format choice (Markdown with front matter and stable heading levels /
self-contained HTML with embedded CSS, the M52 token highlighting and a
print stylesheet / versioned `vexel.export.v1` JSON for re-import), per-
turn selection over the M59-index-backed thread (100% of turns listed,
detached ones included), include/exclude options for code, attachments and
citations, the M18 secret scan with an explicit redaction option, and
streamed per-turn generation (1000 turns render under the 2 s budget; see
the new export-v2 bench).
