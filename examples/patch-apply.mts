/**
 * M55 example — unified diff and patch handling: parse, fuzzy apply, review.
 *
 * Walks the pure engine the save drawer runs for patch-shaped blocks
 * (milestones/M55.md): parsing the three supported styles (unified, git,
 * `*** Begin Patch`), fuzzy hunk matching with offset + whitespace
 * tolerance and a confidence score, per-hunk accept/reject, the .rej-style
 * report for failed hunks, reverse-apply, dry-run, and the M17 policy
 * routing every planned write passes through.
 *
 * Run: node examples/patch-apply.mts
 */
import {
  applyPatchFile,
  parsePatch,
  planPatchWrites,
  renderRejReport,
  reversePatch,
} from '../packages/core/src/index.ts'

// 1. A git-style patch with two hunks (one shifted off its declared line).
const disk = [
  '# Vexel demo',
  'const version = 1',
  '',
  'const retries = 3',
  'const timeout = 30',
].join('\n')
const patchText = `diff --git a/config.ts b/config.ts
--- a/config.ts
+++ b/config.ts
@@ -1,4 +1,4 @@
 # Vexel demo
-const version = 1
+const version = 2
 
 const retries = 3
@@ -5 +5 @@
-const timeout = 30
+const timeout = 45
`
const parsed = parsePatch(patchText)
const file = parsed.files[0]
console.log(
  'style:',
  parsed.style,
  '| op:',
  file?.op,
  '| path:',
  file?.newPath,
  '| hunks:',
  file?.hunks.length
)

// 2. Apply (dry-run vs real apply are byte-identical).
const dry = applyPatchFile(file, disk, { dryRun: true })
const real = applyPatchFile(file, disk)
console.log('\ndry-run === real apply:', dry.after === real.after, '| ok:', real.ok)
for (const h of real.hunks) {
  console.log(
    '  hunk #' + (h.hunkIndex + 1) + ': applied=' + h.applied,
    'offset=' + h.offset,
    'confidence=' + h.confidence
  )
}
console.log('\nresult:\n' + real.after)

// 3. Per-hunk review: reject the first hunk, apply only the second.
const reviewed = applyPatchFile(file, disk, { acceptedHunks: new Set([1]) })
console.log('reviewed (hunk #2 only):\n' + reviewed.after)

// 4. A hunk with no matching context fails with an actionable reason and
// a .rej-style report.
const broken = parsePatch(
  '--- a/config.ts\n+++ b/config.ts\n@@ -9 +9 @@\n-this line is nowhere\n+replaced\n'
)
const failed = applyPatchFile(broken.files[0], disk)
console.log('\nfailed hunk reason:', failed.hunks[0]?.reason)
console.log(renderRejReport(broken, [failed]))

// 5. Reverse-apply restores the original bytes (apply(reverse(p)) restores).
const back = applyPatchFile(reversePatch(parsed).files[0], real.after ?? '')
console.log('\nreverse-apply restores:', back.after === disk)

// 6. M17 policy routing: the create/update plan list (delete/rename are
// policy-checked but wait for the M82 transport seam).
const patchWrites = planPatchWrites(parsed, (p) => (p === 'config.ts' ? disk : null))
for (const plan of patchWrites.plans) {
  console.log(
    'plan:',
    plan.path,
    '| mode:',
    plan.plan.mode,
    '| verdict:',
    plan.verdict.verdict,
    '|',
    plan.verdict.reasons.join('; ')
  )
}

// 7. Hostile headers never become targetable paths.
try {
  parsePatch('--- a/../../etc/passwd\n+++ b/../../etc/passwd\n@@ -1 +1 @@\n-x\n+y\n')
} catch (err) {
  console.log('\ntraversal header:', err instanceof Error ? err.message : err)
}
