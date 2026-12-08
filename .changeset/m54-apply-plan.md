---
'@vexel/core': minor
'@vexel/extension': minor
---

M54 — Save and Apply v2: `@vexel/core` `apply-plan.ts` turns the save
drawer into an Apply surface — ranked path inference (`inferApplyPaths`:
explicit header, nearby text, workspace symbol/stem match, language
default; top-1 ≥ 85% on the labeled corpus), disk comparison
(`classifyDiskState`), the three-way merge (`merge3` with verbatim
conflict blocks, base = the session's last Vexel-written version),
patch-in-place symbol splicing over M44 outlines (`planApply`), and the
batch queue (`planBatch`/`advanceBatch`/`batchProgress`). Every plan still
rides the M17 verdict engine. The drawer gains the ranked suggestion, the
Merge action on diverged overwrites, and the symbol patch-in-place mode;
`extForLanguage`/`languageDefaultName` move to core as the single source.
