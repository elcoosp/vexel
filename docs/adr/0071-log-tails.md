# ADR 0071 — Log tails: redact structurally, window honestly

* Status: accepted (M80)
* Date: recorded at implementation

## Context

M80 (milestones/M80.md) wants log and stream tails with "filters: level, regex, time window, dedupe repeated lines", a "redaction pipeline from secret engine plus PII basic rules", "rotation handling and backpressure", and a "snapshot attach with summary header". The M73 journal viewer (`companion/logs.ts`) covers the crash journal only; a live tail of arbitrary workspace log files is a new surface that reads files a hostile process may be writing to.

## Decision

1. **The engine is pure and core-side** (`core/log-tails.ts`): parse, filters, redaction, the bounded window and the snapshot compose — the companion owns only the byte reader (`companion/tails.ts`), the extension only the panel. One linear pass per window; the "100 MB/min without UI jank" budget rests on that shape (measured ≈ 5 GB/min).
2. **Redaction is structural, not a mode**: every record passes the M18 engine (`redactSecrets`) plus the basic PII rules (emails → `<EMAIL>`, IPv4 → `<IP>`) BEFORE any caller sees it. There is no "send raw" setting — a tail window is not an attachment the user composed; it is machine text a secret-smuggling process may have written. The deep M115 PII engine stays on the prompt path; tails carry the cheap, always-on subset.
3. **Backpressure is a bounded window with honest counters**: the reader answers at most `maxBytes` per call and `maxLines` records (newest kept), and the panel keeps a fixed row cap — every eviction increments a `dropped` counter that reaches the UI. A still-growing partial last line is carried over (the cursor rewinds to its start), never emitted torn.
4. **Rotation is a cursor decision, not a heuristic**: a file that shrank under the cursor is rotated/truncated — the next read starts from zero with `rotated: true` and the UI announces it ("reading the new file"). No line written after the rotation is skipped.
5. **The snapshot is the M78 discipline**: fixed summary header (time range, per-level counts, dedupe/redaction/drop counters) over an M47-fenced body, metered with the M42 estimator, shrinking by dropping the OLDEST records (tail semantics) with the header never dropped and an honest `withinBudget` verdict.
6. **Tails are log-shaped files only** (`.log/.txt/.out/.err/.jsonl`) behind the `fs.read` capability and the M16 guard — source files keep riding `fs.read` and its extension allowlist; the two surfaces never merge.

## Consequences

- The tail pipeline cannot leak a planted secret by construction (pinned by canary tests at both the core and the service layer).
- Rotation detection is size-based; a same-size rewrite within one poll window can hide — the honest `rotated`/`truncated` flags keep the UI informed about what the cursor knows.
- Compose cost is window-bounded (≤ 200 records) and measured ≈ 2 ms p95; the throughput gate is the pipeline (20 MB ≤ 1 s p95).
