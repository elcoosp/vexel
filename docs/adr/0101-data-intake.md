# ADR 0101 — Data intake: text readers in-repo, Parquet behind a seam, safe-by-default summaries (M134)

- Status: accepted (M134, milestones/M134.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M134 window); recorded in the repo at the M134 milestone PR

## Context

M134 ("Attach tabular data as schema + sample + statistics instead of raw dumps, with quick local charts to verify data") rides the M43 context engine and the M133 notebook display work, and has four decisions that are expensive to reverse:

1. **Where the format readers live.** The plan names "CSV/TSV/JSON/NDJSON/Parquet (WASM)".
2. **How "1 GB-scale streaming within memory cap" is structured** — a big-buffer parse or bounded accumulators.
3. **How PII flags stay precise without an on-device model everywhere.**
4. **What the summary renders when a column is flagged.**

## Decisions

1. **Four text readers in-repo, zero new dependencies; Parquet behind the `ParquetReaderPort` seam.** CSV/TSV (an RFC 4180 push parser: quoted commas, doubled quotes, embedded newlines, CR/CRLF), NDJSON (line-delimited with honest error-row accounting) and JSON (array-of-records within the bounded buffer) are pure TypeScript — auditable, chunk-streamable, and shared by bridge/extension unchanged. Parquet is a binary columnar container whose real reader is a WASM-sized dependency (the plan's own "(WASM)" note); bundling it would violate the zero-new-dependency rule the way Pyodide does for M133. The seam refuses `parquet-reader-unavailable` as data; an injected reader (the future optional local asset) plugs in with zero API change.
2. **Bounded state only — the memory profile is independent of the file size.** The summarizer consumes an async chunk iterator and retains: per-column accumulators (count/nulls/Welford mean/min/max), a bounded quantile buffer (10k values per numeric column, deterministic LCG reservoir), a bounded categorical map (≤ 12 distinct), and a seeded reservoir sample of ≤ 200 raw rows. No raw row beyond the sample is ever retained; the ingest planner refuses over-cap files BEFORE any byte is read (the M128 gate-first discipline); the row cap answers `capped` with an honest skip count. The bench pins 1M rows (~50 MB streamed in 256 KiB chunks) at 2.1 s p95 with the same structure 1 GB extends to.
3. **PII flags ride the M18 scanner plus the M115 detector seam, with three scan disciplines.** The scanner runs over (a) the first 256 values per column, (b) EVERY value that lands in the reservoir sample — the preview is scanned unconditionally — and (c) every NEW distinct value entering the categorical map (its raw value can print in the `top` list). Precision stays the detector's contract (M115's labeled eval, fail-open); the aggregation and the flag bookkeeping are pinned here. The negative corpus stays clean (zero false columns).
4. **The summary render is safe by default.** Flagged columns' raw values never print: the preview rides the redaction view and the categorical `top` lists collapse to placeholders. The redaction plan (`planDataRedaction`) covers every flagged column plus caller extras; redaction is a derived view — the summary object is never mutated, and the raw data never leaves the device (the M115/M116 model). The attach payload (`planDataAttach`) rides the M47 collision-safe fence within the char cap.
5. **Quick charts are sample-based and accessible.** Histograms bin the numeric column's bounded chart buffer (exact when the column fits it); scatter pairs two numeric columns; a time series counts rows per date value. Every chart answers BOTH an accessible SVG (role="img", `<title>`, `<desc>`, axis labels, escaped text) AND a plain data-table fallback string — the "Charts accessible." acceptance criterion is structural.
6. **The attach transform is a decision table, not a replacement.** `planTabularAttach` (extension pure layer) answers raw for non-tabular files and for small clean tabular files within the budget (the M48 text path unchanged); it answers the summary payload when the raw dump would dominate the budget (M42 estimator) or exceed the raw cap, and ALWAYS when a column is flagged (the leak mitigation is not optional). A failed summary degrades to raw — the attach never breaks.

## Measured evidence (Linux, Node 24, `node packages/core/bench/data-intake.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| Stream summarize, 1M rows × 5 cols, 256 KiB chunks | 2148 ms p95 | ≤ 3000 ms |
| Summary markdown render | 1.0 ms p95 | ≤ 5 ms |
| Histogram build over the bounded buffer | 0.4 ms p95 | ≤ 5 ms |
| Sample retained after 1M rows | 200 rows | ≤ 200 (hard cap) |

## Consequences

- Rollback: the M134 transform has no kill switch of its own — it rides the intake flow's existing rejection paths and degrades to the raw attach on every refusal; reverting the module removes the branch entirely (revert note in the milestone PR).
- The M71 workspace index and the M43 context engine can reuse the same bounded-statistics accumulators for tabular attachments at index time; the accumulator class is internal but the vocabulary is exported.
- A future Parquet reader lands as `opts.parquetReader` at the call sites (companion-side extraction, like the M128 extractors) — no schema change.
