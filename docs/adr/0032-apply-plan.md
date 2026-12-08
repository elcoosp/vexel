# ADR 0032 — Save and Apply v2: ranked inference, three-way merge, patch handling (M54, M55)

- Status: accepted (M54 + M55, milestones/M54.md and milestones/M55.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2028 Q1 (M54/M55 window); recorded in the repo at the M54/M55 milestone PR

## Context

M54 turns Save into Apply: "robust target-path inference, comparison with
the on-disk file, three-way merge when the file changed, and multi-block
application with preview". M55 adds "detect diff/patch blocks, apply them
with fuzzy hunk matching, preview and partial apply/reject per hunk". Both
milestones extend the write path, which M17 (SEC-11) made a single policy
gate: `WritePlan` + `validateWritePlan` in `@vexel/core`, shared by every
transport. The decisions below are expensive to reverse because they are
public API (`@vexel/core` exports), UI contracts (what the drawer shows),
and stored-adjacent behavior (the merge base).

## Decisions

1. **One pure engine per milestone, in core, zero new dependencies.**
   `apply-plan.ts` (M54: ranked inference, disk comparison, `merge3`,
   symbol patch-in-place over M44 outlines, batch queue) and `patch.ts`
   (M55: parsers for unified/git/`*** Begin Patch`, fuzzy hunk apply,
   review, reverse, `.rej` report, policy routing) are pure, no `node:`
   imports (the M1 boundary test keeps them browser-safe). The extension
   surfaces stay thin shells.

2. **Ranked inference is a provenance-ranked candidate list, not a single
   guess.** `inferApplyPaths(code, ctx)` returns candidates with `source`:
   `explicit-header` (score 1.0) > `nearby-text` (0.8) >
   `workspace-symbol` (0.7–0.75) > `language-default` (0.3), ties broken
   by that priority then path. The drawer takes top-1; the acceptance bar
   (top-1 ≥ 85% on the labeled corpus) is a unit test, so ranking quality
   cannot regress silently. The M0-era single-path heuristic is deleted —
   `extForLanguage`/`languageDefaultName` move to core as the single
   source (micro-debt cleanup).

3. **The three-way merge base is "the last Vexel-written version",
   tracked in-session by the writer.** The extension remembers the bytes
   it wrote through `fs.write`/`fs.writeConfirm` (in-memory
   `lastWrittenByPath`); disk content comes from `fs.read`. Nothing new is
   persisted (PRIV-02 stays: no page-origin storage, no new storage keys),
   and the bridge journal (M17) is untouched. Consequence: the Merge
   affordance exists only within a session after Vexel wrote the file —
   honest and privacy-clean; a cross-session base would need a stored
   schema change (deferred, needs a migration under §4.1 rule 7).

4. **Conflict blocks carry both sides verbatim.** `merge3` renders
   `<<<<<<< ours (incoming)` / `=======` / `>>>>>>> theirs (on disk)`
   blocks; shared prefix/suffix lines around the disagreement stay out of
   the block. The property suite pins: conflict blocks appear verbatim +
   contiguous, no foreign content, the classic reductions (one unchanged
   side wins; identical edits collapse). A conflicted merge is never
   auto-applied — the drawer shows Overwrite/Keep only.

5. **Patch parsing accepts the three styles models actually emit**
   (unified, git with `new file/deleted file/rename` extended headers,
   `*** Begin Patch`), and denies hostile headers at parse time:
   absolute paths, backslashes and traversal segments throw
   `PatchDeniedError` (the milestone's security test plan); dotfile paths
   parse but still hit the SEC-06 write-deny matrix at plan time (the
   `.git/hooks` corpus entry denies).

6. **Fuzzy matching is exact-first, then whitespace-tolerant, with a
   confidence score** (1 exact, 0.8 whitespace-tolerant), searching
   outward from the declared hunk start across the whole file. Matched
   context keeps the DISK bytes verbatim — a tolerant match never rewrites
   the user's trailing whitespace. Dry-run is the same computation flagged
   (`dryRun`), which is why "dry-run matches real apply" is byte-exact by
   construction. `reversePatch` swaps the sides; the property suite pins
   `apply(reverse(p))` restores.

7. **Hunk review is a checkbox list with confidence badges; writes still
   ride M17.** The drawer's patch panel recomputes
   `applyPatchFile(file, disk, { acceptedHunks })` from the checkboxes and
   writes `result.after` through `fs.write` → `fs.writeConfirm` (the
   review click is the explicit confirmation for exactly those bytes; the
   diff the pipeline would show is on screen by construction of the
   reviewed hunks). Failed hunks render the `.rej`-style report inline.

8. **Delete/rename are modeled, policy-checked, and NOT wired to a
   transport.** The M17 plan vocabulary has no delete/rename operation and
   the bridge exposes no wire for them, so `planPatchWrites` returns them
   as `blocked` with an explicit reason; the panel renders them
   preview-only. This is the M82 seam (patch pipeline v2), not a hidden
   capability gap.

## Consequences

- `@vexel/core` grows two public modules (semver-tracked, exported from
  the package index); the M1 zero-dependency and environment-agnostic
  bars hold (env test green).
- Benches pin the cost: inference corpus sweep ≤ 2 ms p95, `merge3` over
  three 1000-line files ≤ 10 ms p95 (patience-diff anchors keep sparse
  edits sub-ms — the naive n×n LCS measured 55 ms and was replaced),
  patch parse+apply ≤ 5 ms p95 for a 10-hunk patch over a 400-line file.
- Batch queue (`planBatch`/`advanceBatch`/`batchProgress`) ships pure in
  core; the multi-block UI lands with M56 (multi-file answers), which is
  the milestone `planBatch` was sized for.
- The extension drawer gains three affordances: ranked suggestion (top-1),
  Merge (session base + clean merge only), Apply patch (hunk review).
  All strings extracted and translated in the same PR (i18n check green).
