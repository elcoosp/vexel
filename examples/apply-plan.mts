/**
 * M54 example — Save and Apply v2: ranked paths, disk comparison, merge.
 *
 * Walks the exact decision table the save drawer runs (milestones/M54.md):
 * ranked target-path inference over a code block (explicit header, nearby
 * text, workspace symbol similarity, language default), the disk
 * comparison (new / identical / modified), the patch-in-place symbol plan
 * (M44 outlines), and the three-way merge against the last Vexel-written
 * version — every plan validated by the M17 verdict engine.
 *
 * Run: node examples/apply-plan.mts
 */
import {
  classifyDiskState,
  inferApplyPaths,
  languageDefaultName,
  planApply,
  unifiedDiff,
} from '../packages/core/src/index.ts'

// 1. Ranked path inference — the drawer offers the best candidate first.
const block = [
  'export function formatDate(d: Date): string {',
  '  return d.toUTCString()',
  '}',
].join('\n')
const ranked = inferApplyPaths(block, {
  lang: 'typescript',
  nearbyText: 'Wire this next to the helpers in `src/format.ts`.',
  recentFolders: ['scripts'],
  workspaceFiles: [{ relPath: 'src/format.ts', symbols: ['formatDate'] }],
})
console.log('ranked candidates:')
for (const c of ranked)
  console.log('  ' + c.relPath + '  (' + c.source + ', score ' + c.score + ')')

// 2. Disk comparison on a file that has other symbols too.
const disk = [
  'export function formatDate(d: Date): string {',
  '  return d.toISOString()',
  '}',
  '',
  'export function other() {',
  '  return 2',
  '}',
].join('\n')
console.log(
  '\ndisk state vs block:',
  classifyDiskState(disk, block),
  '(so a naive save would clobber other())'
)

// 3. The Apply decision: partial snippet -> patch-in-place by symbol.
const decision = planApply({
  code: block,
  relPath: 'src/format.ts',
  disk,
  lang: 'typescript',
})
console.log(
  'mode:',
  decision.mode,
  '| verdict:',
  decision.verdict.verdict,
  '| symbol:',
  decision.symbol?.symbol
)
console.log('\nafter (only the target symbol changed, other() preserved):')
console.log(decision.after)

// 4. The user edited the file after Vexel wrote it: three-way merge.
const base = disk // what Vexel wrote last time (tracked in-session)
const diskNow = disk.replace('return 2', 'return 22') // user edit on disk
const merged = planApply({
  code: block,
  relPath: 'src/format.ts',
  disk: diskNow,
  base,
  lang: 'typescript',
})
console.log('\nmerge:', merged.merge?.clean ? 'clean' : 'conflicted')
console.log(merged.merge?.merged)
console.log(
  unifiedDiff(diskNow, merged.merge?.merged ?? '', {
    fromLabel: 'a/src/format.ts',
    toLabel: 'b/merged',
  })
)

// 5. No signals at all: the language default still gives a sane target.
console.log('\nfallback default:', languageDefaultName('python'))
