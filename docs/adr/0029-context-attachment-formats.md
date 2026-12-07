# ADR 0029 — Context attachment formats: collision-safe markdown default, three formats, one marker spec (M47)

- Status: accepted (M47, milestones/M47.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M47 window); recorded in the repo at the M47 milestone PR

## Context

M47 asks for "selectable attachment formats (markdown fences, XML-tagged,
plain, with/without line numbers) with collision-safe fences and clear
truncation markers" and addresses BUG-13: "fixed 3/4-backtick fences corrupt
files that contain fences; format choice affects model comprehension". The
acceptance bar: "Files with nested fences round-trip", "All formats pass a
validity test", "Marker text localized only in UI, never in payload".

The M43 planner still rendered every file block with a FIXED 4-backtick
fence — exactly the BUG-13 pattern: a file containing a 4-backtick run
terminated its own wrapper and corrupted the pack.

## Decision

1. **One format module, three formats, no sprawl.** `packages/core/src/
   context-format.ts` renders every per-file block:
   - **markdown** (default): `#### File: <path>` header over the
     collision-safe core `fence()` — the wrapper run is always longer than
     the longest backtick run inside the content, so nested fences
     round-trip (`unfence(fence(x)) === x`, property-pinned). This replaces
     the fixed 4-backtick `fenceBlock` in the M43 engine (the BUG-13 fix).
   - **xml**: `<file path="...">` with an XML-escaped attribute and a
     CDATA-safe body (`]]>` becomes the `]]]]><![CDATA[>` idiom, so the
     payload can never terminate the section early).
   - **plain**: a `==== <path> ====` banner over the raw body — documented
     tradeoff: plain cannot escape anything and stays last-resort.
2. **Line numbers are a rendering option, not content.** The gutter
   (`N | line`, width-padded) applies to content lines only, never to
   markers; `stripLineNumberGutter` inverts a gutter line. The truncation
   cut happens BEFORE numbering/escaping, so all formats share the same
   marker semantics.
3. **The marker is a payload spec, not a UI string.** `[… N lines omitted
   …]` (`lineOmissionMarker`) is fixed English, a pure function of the
   omitted count; no locale input exists anywhere in the module — the
   acceptance "Marker text localized only in UI, never in payload" holds by
   construction.
4. **Stable ordering is the planner's job.** `formatContextAttachments`
   preserves the caller's order (the M43 ranking) and never re-sorts; the
   layer is deterministic byte-for-byte.
5. **Validity is structural and per-format.** `validateFormattedAttachment`
   checks: markdown — the header names the file, the block re-fences with a
   run that dominates the inner runs and `unfence` recovers the body; xml —
   the CDATA escape is a fixed point (`escape(unescape(x)) === x`); plain —
   the banner round-trips. The bench runs it over the corpus on every build.
6. **Override seams; default documented here.** The per-request override is
   `format`/`lineNumbers` on the M43 planner input and on
   `POST /v1/context/plan` (unknown formats → 400 E_INVALID). The persisted
   extension setting lands with the attachment-surface milestone that
   consumes this seam; until then the per-request override is the only
   entry point. **Default: markdown.** Evaluation note: markdown with the
   adaptive fence round-trips verbatim for every corpus shape in the bench,
   is the format every model already sees fenced code in, and degrades to
   plain-like clarity; xml buys machine-parseability for tool consumers
   (M78 command output) at a ~1.2x size cost (bench: 2.5 ms vs 3.0 ms is
   comparable, but the CDATA wrapper adds bytes), and plain is lossy-ambiguous
   for multi-file bundles. Markdown wins on comprehension, size and
   round-trip guarantees, so it stays the default.

## Consequences

- Every `planContext` document is now BUG-13-safe by construction; the doc
  shape change (3+ adaptive runs instead of fixed 4) is cosmetic for
  fence-free content.
- The copy (M62) and command-output (M78) milestones unlock against this
  seam without new format code.
- Rollback: the format option is additive; the default can flip back to a
  fixed-run block by pinning `fence()` inputs, and the route field strips
  cleanly.
