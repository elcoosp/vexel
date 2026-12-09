---
'@vexel/extension': minor
---

M121 — Citations and sources panel. The thread rail's Sources button opens
a panel that extracts the answer citations (the M49 blocks through the M60
turn source) into deduped domain groups with honest quality hints (HTTPS
flag, cited ×n, "domain age not fetched"), plus Markdown/BibTeX export
(structurally pinned: numbered link list, balanced braces, stable ASCII
keys). Reader view and dead-link detection fetch ONLY on an explicit click
through the internal 'citations' channel — the background performs the
optional per-origin permission request on demand and a 15 s-timeout GET
with credentials 'omit' (status-only checks, 512 kB reader cap). No
automatic network fetching: opening, grouping and exporting perform zero
requests (pinned by spy tests). Registered feature with the M6 kill switch
`features.citations` (default on), AI-Mode only.
