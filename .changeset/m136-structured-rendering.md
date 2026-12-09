---
'@vexel/extension': minor
---

M136: the structured content viewer — math blocks render to safe, accessible MathML (TeX-subset engine behind the new `MathEngine` seam, ADR 0052; unsupported commands fail closed to the original text), Markdown tables gain sticky headers with numeric-aware sort, substring filter and RFC 4180 CSV / GFM Markdown copy (every host mutation restored byte-exact on dispose), and JSON code blocks gain a bounded ARIA tree with search and copy-path (`$.deps[0].n`). One lazy chunk, one scan pass over the M49 model on the M10 hub's idle lane, kill switch `features.structured` (default on).
