---
'@vexel/core': minor
'@vexel/extension': minor
---

M134 — Data intake: CSV/JSON/Parquet summaries and quick charts. Core
gains the data-intake engine: the ingest gate (unsafe paths, unknown
extensions, the 1 GiB cap and deny globs refused BEFORE any byte is
read), the bounded-state streaming summarizer (per-column Welford +
quantile-buffer stats, ≤ 12-distinct categorical maps, a 200-row seeded
reservoir sample — the memory profile is independent of file size), the
four in-repo text readers (RFC 4180 CSV/TSV push parser, NDJSON with
honest error-row accounting, array-of-records JSON within the bounded
buffer) and the Parquet seam refusing `parquet-reader-unavailable`
honestly (ADR 0101), the PII column flags over the M18 scanner + the
M115 detector seam with three scan disciplines (first 256 values, every
sampled value, every new distinct categorical value — a late secret in
a big file cannot slip into the preview), the safe-by-default summary
render (flagged columns' raw values never print), quick charts
(histogram over the bounded buffer, scatter, time series — every chart
answers an accessible SVG with role="img"/title/desc/axis labels AND a
plain data-table fallback), the column redaction plan over the M18
engine, and the fenced composer attach payload. The extension gains the
`planTabularAttach` decision table wired into the drop/paperclip attach
path: tabular files summarize into schema+stats+redacted-sample payloads
whenever the raw dump would dominate the context budget, and always when
a column is flagged.
