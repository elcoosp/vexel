# ADR 0023 — Smart paste: detection-first naming with an honest .txt fallback (M40)

- Status: accepted (M40, milestones/M40.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M40 window); recorded in the repo at the M40/M41 milestone PR

## Context

M39 shipped the paste pipeline v2 with `paste-<sha256 short id>.txt` naming
and an explicit extension-inference hook left open "for M40". M40 (Smart
paste: content-type detection, naming, preview, undo) closes that seam:
every intercepted paste now runs a content detector before the attach, and
the attachment should carry a truthful kind and file extension so the
model and downstream tools treat the content correctly. Three decisions in
the milestone are expensive to reverse once users' stored exports and
muscle memory form around them:

1. the filename grammar,
2. what happens when detection is wrong,
3. where the confidence threshold lives.

## Decision

1. **Filename grammar: `paste-<kind>[-<language>]-<shortid>.<ext>`.** The
   kind slug comes from the detector (`code`, `json`, `stack-trace`,
   `diff`, `log`, `url-list`, `table`, `prose`); the language rides only
   on `code` (where the extension preserves the language for rendering);
   the short id stays the M39 sha256 short id, so re-pasting identical
   content stays idempotent and same-second pastes never collide.
   `stack-trace` keeps the `.log` extension (the runtime is evident from
   the content).
2. **Wrong detection must never lie.** Below the confidence threshold (and
   for prose) the M39 `paste-<8hex>.txt` name WINS — the M40.md risk
   mitigation "low-confidence falls back to `.txt`" is implemented as a
   naming decision, not a hint. At threshold 0 the whole feature is off.
   The detector itself is pure and capped: fenceless bare-code scoring
   stops at 64 kB (beyond that the honest `.txt` fallback applies), and
   per-line probes reject on cheap full-content tests before any per-line
   pass (the M40 bench gates a 200 kB worst case at 10 ms).
3. **The threshold is a setting, not a constant.**
   `input.smartPasteConfidence` (percent 0..100, default 65) is the single
   source of truth (`schema.ts` → docs/settings.md, generated). Kill
   switch stays `features.paste` — smart paste is a naming/UX layer over
   the same pipeline, not a second feature.
4. **Undo is a pipeline verdict, not a delete.** The attach verdict mounts
   the preview chip (`features/paste-chip.ts`) holding the undo window
   (8 s, the M33 error floor): Undo removes the attached file (M40's
   `removeAttachedFile` seam) and restores the EXACT original text;
   "Paste inline" is the same removal offered as a choice. Restore is
   unconditional even when the host owns the chip (BUG-05d invariant).

## Consequences

- The M39 test contract (`paste-<8hex>.txt` for prose) still passes
  verbatim — prose is below the default threshold by construction.
- Clipboard events carrying files/images are never intercepted (routed to
  M48 by the guard in `initPasteInterception`).
- New modules stay pure: `features/paste-detect.ts` (detector + threshold
  plan) and `features/paste-chip.ts` (view with injected actions); the
  executor (`features/file-upload.ts`) owns DOM. Corpus accuracy is
  pinned at ≥ 95% in `test/unit/paste-detect.test.ts` (45 labeled
  samples, currently 100%).
- Renaming the grammar later is a breaking change for anything that
  pattern-matches attachment names (the M39/M40 tests, bridge-side
  consumers); changes go through a new ADR.

## References

- milestones/M40.md (scope + acceptance criteria, quoted in the modules)
- ADR 0022 (the pipeline this extends), ADR 0024 (the attachment manager
  that reuses `removeAttachedFile`)
- ROADMAP.md §9 bundle/perf bars; `packages/extension/bench/paste-detect.bench.ts`
