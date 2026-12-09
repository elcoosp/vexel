---
'@vexel/extension': minor
---

M137: the reading card adds one-click TL;DR, outline and extraction of TODOs/commands/links to long answers — the M60 rail header's Read button opens a tabbed card over the M49 block anchors. The TL;DR rides the on-device AI tier (M105 `ai.run`) with the bundled extractive engine as the heuristic fallback and is always labeled generated with its engine line; the reply sanitizer strips boilerplate, markdown and over-cap sentences before anything lands in the card. Outline rows and extraction rows jump over the M49 anchors (restored turns say so honestly), extracted commands are display-only forever, and the whole card drives from one pure keyboard decision table (←/→ tabs, ↑/↓ items, t/o/e, c copy, Esc). Kill switch: `features.reading` (default on).
