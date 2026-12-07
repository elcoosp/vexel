# ADR 0022 — Paste pipeline v2: adapter-targeted, verified, never-lose (M39)

- Status: accepted (M39, milestones/M39.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M39 window); recorded in the repo at the M39 milestone PR

## Context

The M0.3 pipeline fixed the original BUG-05/06 defects (Lens-input
targeting, attachment replacement, unverified drop success, lost pastes,
same-second name collisions) but kept two structural weaknesses that M40
(Smart paste), M41 (Attachment manager) and M48 (Rich intake) all build on:

1. **"Let the paste through" was the failure path.** On a failed attach the
   pipeline declined to `preventDefault`, so the host received the paste —
   but Google's composer handlers can still truncate or mangle an 8000+
   char paste, and the drop fallback's "success" was an unverified
   `defaultPrevented` signal.
2. **Targeting bypassed the adapter.** The composer and its upload input
   were found by generic DOM walking (`closest('form')`), while the rest of
   the page surface (turns, health, affordances) resolves through the M7
   adapter — the paste pipeline was the last feature that could not
   degrade with adapter confidence.

M39 requires: adapter-resolved composer/input targeting with form
membership verified, merge-not-replace preserved, attachment verification
(chip/count change within 1.5 s) with caret restore on failure, the
fallback chain "file input → synthetic drop → chunked text insert (with
warning) → copy to clipboard and notify", content-hash naming with an
extension-inference hook for M40, and `isContentEditable` +
shadow-aware `composedPath()` targeting.

## Decision

1. **The plan is pure; the executor is DOM.** `features/paste-plan.ts`
   owns the chain order (`planPasteChain`), the hash naming
   (`buildPasteFileName` over `@vexel/core` sha256), the M40 extension
   hook (`inferPasteExtension`) and the chunk plan (`planChunkInsert`) —
   unit-tested headless and benched. `features/file-upload.ts` executes the
   plan with injectable ports (verify window, clipboard, insert) so every
   fault-injection scenario runs on linkedom.
2. **The pipeline OWNS the text from preventDefault on.** The paste
   handler preventDefaults once the M18 scan decision allows interception;
   every route then ends in a verified attachment, a caret restore or a
   clipboard copy. The M0.3 "kept" path survives only for the secrets
   block decision (checked synchronously BEFORE prevention — a blocked
   paste is never intercepted). Residual loss requires BOTH a clipboard
   write refusal AND a detached composer; the executor retries the insert
   once after a clipboard refusal and notifies an error if even that
   fails.
3. **The adapter scopes, the form verifies.** With a registered adapter,
   the pipeline targets editables contained in the adapter's composer
   plate or its form and scopes the upload-input search to the plate's
   form; a page-level Lens input is unreachable by construction. Without
   an adapter the M0.3 generic matching stays (paste/virtualization are
   generic features per the M6/M7 registry contract).
4. **Verification is evidence, not optimism.** The file-input route
   verifies by `files.length` growth after `files = dt.files` (merged via
   DataTransfer — BUG-05b preserved). The drop route verifies by an
   attachment-chip MutationObserver (`attachmentsList` anchor) within the
   1.5 s window (injectable); an unverified drop degrades to the caret
   restore with a warning — breakage becomes graceful fallback, exactly
   the M39 risk mitigation for a Google attachment-UI change.
5. **Naming is content-addressed.** `paste-<8 hex of sha256><ext>`
   replaces the timestamp+counter scheme: same-second pastes cannot
   collide (BUG-05e class), identical bodies dedupe naturally, and the
   extension comes from the fenced-language hook M40 will extend.
6. **The M0.3 attach seam keeps its identity.** `uploadAsTextFile` remains
   the palette/code-save attach primitive (file input → verified-prevented
   drop, now hash-named and adapter-scoped); the never-lose semantics live
   in `runPastePipeline`/`interceptLargePaste` on top of it.

## Consequences

- Behavior change, plan-mandated: a large paste is always prevented and
  re-delivered by the pipeline (attachment, caret text or clipboard) — the
  composer no longer receives intercepted pastes directly. The threshold
  stays `input.pasteThreshold` (M4 setting, default 8000).
- The 1.5 s verification window adds a bounded worst-case delay to the
  drop route only (the file-input route verifies synchronously); the
  window is injectable and benched budgets keep the plan overhead ≤ 0.5 ms
  p95 at realistic paste sizes.
- `chrome.runtime`-free: the pipeline stays content-side; no new protocol
  messages, no storage keys (PRIV-01 inventory unchanged).
- M40/M41/M48 extend `paste-plan.ts` (inference map, attachment registry,
  intake types) instead of the DOM executor — the plan is the seam.

## References

- milestones/M39.md (scope, acceptance criteria, test plan)
- test/unit/paste-plan.test.ts, test/dom/file-upload.test.ts (pinned lines)
- packages/extension/bench/paste-plan.bench.ts (budgets)
- examples/paste-pipeline.mts (headless walkthrough)
