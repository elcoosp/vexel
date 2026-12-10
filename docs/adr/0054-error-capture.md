# ADR 0054 — The local error log: sanitize at capture, seal at rest, share by hand

- **Status:** Accepted (M171)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M171](../../milestones/M171.md) — Local error capture and crash viewer with opt-in sharing

## Context

M171 asks for local error capture with a viewer and an explicit, previewed,
user-initiated share flow. Three constraints decide the shape:

1. **The content risk.** Error messages and stacks can carry fragments of
   anything the page was doing — conversation text echoed in a log line,
   absolute workspace paths, attachment names. A crash report is exactly
   the artifact users forward without re-reading, so the "Bundles contain
   no prompt or file content (canary tests)" acceptance must hold by
   CONSTRUCTION, not by review diligence.
2. **The at-rest rule.** The M20 architecture already answers this: the
   offscreen vault holds the non-extractable AES-GCM key; storage keys
   for content-shaped data hold ciphertext envelopes only (M94 history,
   M108 library, M113 ledger, M116 map). Error records can carry page
   URLs, so they inherit the same discipline.
3. **The telemetry boundary.** "Nothing is transmitted automatically" is
   a structural claim about the code, not a promise about behavior — it
   must be enforced by the same guard tests that enforce the M0
   no-egress policy.

## Decision

- **Sanitize AT CAPTURE.** `sanitizeErrorRecord`
  (`features/error-capture.ts`) runs before a record can reach memory,
  the wire or storage: absolute paths scrub to `[path]`, the stack is
  capped at 10 scrubbed frames (4 000 chars), the message at 2 000
  chars, and the context rides the M5 `redactValue` — the content-shaped
  keys (`prompt`, `answer`, `code`, `fileContent`, `markdown`, `text`,
  `source`) are DROPPED entirely. The store sanitizes AGAIN on receipt
  (defense in depth: the wire shape check plus a second sanitize pass
  keep a hostile sender from feeding the store unsanitized strings).
- **Group by signature, bounded by retention.** The signature is
  `(name, top frame, digit-normalized message shape)` — retry storms and
  dynamic ids group into one counter row (the ≥ 80% reduction acceptance
  is pinned by a session-shaped corpus; measured 97%). Retention runs at
  capture: 30 days TTL, newest-500 cap; the memory ring never exceeds
  the cap and the sealed write follows it.
- **Sealed at rest; fail closed on open.** ONE
  `vexel:error-log:v1` envelope (`{enc:{iv,ct}, updatedAt}`) sealed via
  the vault client (the M94/M116 pattern). A seal failure SKIPS the
  write (memory keeps the ring; storage never holds plaintext); an open
  failure answers an EMPTY store. The key is registered in
  `docs/privacy/inventory.yml` (the machine-checked registry).
- **Share is a reviewed, manual export.** The viewer builds the Markdown
  bundle LOCALLY from the grouped view (`buildErrorBundle` —
  environment block only plus sanitized samples), previews it in an
  editable textarea BEFORE any export, and the only exports are the
  explicit Copy / Download buttons. The user submits the report to
  GitHub themselves. No fetch/XHR/beacon primitive exists anywhere on
  the capture path — the PRIV-04 source guard scans every
  `src/features/` module and fails CI otherwise.

## Consequences

- The canary acceptance is structural: a record CANNOT carry prompt or
  file content into a bundle because the fields were dropped before the
  store ever saw them; the unit suite plants canaries and pins their
  absence across the store, the viewer render, the clipboard write and
  the download.
- The store rides the existing sealed-envelope plumbing with no new
  storage machinery; the retention and cap keep the realistic store at
  a few hundred kilobytes sealed.
- Diagnostics quality improves without telemetry: grouping turns a
  retry storm into one row with a counter, and the manual bundle keeps
  the user in control of what leaves the device.
