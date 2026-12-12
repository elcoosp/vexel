/**
 * M83 example — review changes: hunks, accept/reject, commit message.
 *
 * Walks the pure M83 surface (milestones/M83.md, ADR 0074) over a
 * checkpoint-style diff WITHOUT spawning git — the change-set build, the
 * exact hunk revert against a drifted and an exact workspace, the
 * hunk-limited partial-stage patch and the conventional commit
 * suggestion:
 *
 *   change set   -> the per-file hunk rows the panel renders
 *   hunk revert  -> the exact expected file; a drifted workspace refuses
 *   partial stage-> the accepted-subset patch for `git apply --cached`
 *   suggestion   -> type inferred from paths, conventional, ≤ 72 chars
 *
 * The companion service (packages/companion/src/services/index.ts)
 * executes exactly this plan against the real checkpoint store; see
 * packages/companion/test/review-changes.unit.test.ts for the live
 * behavior.
 *
 * Run: node examples/review-changes.mts
 */
import {
  buildReviewChangeSet,
  planHunkRevert,
  planPartialStage,
  suggestCommitMessage,
} from '../packages/core/src/index.ts'

const diffText = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,3 @@',
  ' export const version = 1',
  '-export const mode = "draft"',
  '+export const mode = "review"',
  ' export const ready = false',
  '@@ -9 +9 @@',
  '-export const tag = 1',
  '+export const tag = 2',
].join('\n')

const disk = [
  'export const version = 1\n',
  'export const mode = "review"\n',
  'export const ready = false\n',
  'export const spare = true\n',
  'export const filler = 1\n',
  'export const filler2 = 2\n',
  'export const filler3 = 3\n',
  'export const filler4 = 4\n',
  'export const tag = 2\n',
].join('\n')

// -- change set: the rows the panel renders ----------------------------------

const cs = buildReviewChangeSet(diffText)
console.log('— change set —')
for (const file of cs.files) {
  console.log('  ' + file.path + ' (' + file.op + '): ' + file.hunks.length + ' hunk(s)')
  for (const h of file.hunks) {
    console.log('    ' + h.header + '  +' + String(h.added) + ' -' + String(h.removed))
  }
}

// -- hunk revert: exact expected file; drift refuses --------------------------

const revert0 = planHunkRevert(cs, disk, 'src/app.ts', 0)
console.log('\n— hunk revert (hunk 0) —')
console.log('  ok: ' + String(revert0.ok))
if (revert0.ok) {
  const firstLines = (revert0.after ?? '').split('\n').slice(0, 3).join(' | ')
  console.log('  after (first 3 lines): ' + firstLines)
}
const drifted = disk.replace('"review"', '"review!!"')
const revertDrift = planHunkRevert(cs, drifted, 'src/app.ts', 0)
console.log('  drifted workspace refused: ' + String(!revertDrift.ok))

// -- partial stage: the accepted-subset patch --------------------------------

const stage = planPartialStage(cs, new Map([['src/app.ts', new Set([1])]]))
console.log('\n— partial stage (hunk 1 only) —')
console.log(stage.patchText.trimEnd())

// -- commit suggestion: conventional, bounded --------------------------------

console.log('— commit suggestion —')
console.log('  template : ' + suggestCommitMessage(cs).message)
console.log(
  '  summary  : ' + suggestCommitMessage(cs, { summary: 'switch the mode flag to review' }).message
)
