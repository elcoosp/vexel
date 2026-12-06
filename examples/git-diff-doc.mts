/**
 * M19 example — the context-safe git diff document builder.
 *
 * The bridge runs the hardened runner (fsmonitor/textconv/protocol flags,
 * env, timeouts) and feeds stdout into the pure `@vexel/core` builder; this
 * example feeds SYNTHETIC git output so it runs anywhere, and walks the
 * M19 contracts: `-z` parsing with CJK renames verbatim, deny-path
 * filtering, per-file caps, the total cap with its truncation marker and
 * the collision-safe fence with branch/HEAD/dirty summary.
 *
 * Run: node examples/git-diff-doc.mts
 */
import {
  buildGitDiffDocument,
  countStatusEntries,
  parseGitStatusZ,
  parseNameStatusZ,
} from '../packages/core/src/git-diff.ts'

// What `git status -z -- . ':(!).*'` returns on a dirty tree (new path
// first, the original as the next NUL field for renames).
const statusZ = [
  ' M src/app.ts',
  '?? src/leak.ts',
  'R  new/\u65e5\u672c\u8a9e.txt',
  'old/na\u00efve.txt',
  ' M .env',
  '',
].join('\0')

// What `git diff HEAD --name-status -z --find-renames` returns (OLD first).
const nameStatusZ = 'M\0src/app.ts\0R100\0old/na\u00efve.txt\0new/\u65e5\u672c\u8a9e.txt\0'

const diffText = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '+const tuned = true',
  'diff --git a/.env b/.env',
  '--- a/.env',
  '+++ b/.env',
  ['+AWS_ACC', ['ESS_KEY_', 'ID=AKIAQZXD4PLNK7ZJBOC2'].join('')].join(''),
].join('\n')

const status = parseGitStatusZ(statusZ)
const changed = parseNameStatusZ(nameStatusZ)
console.log('status -z entries:', countStatusEntries(status))

const doc = buildGitDiffDocument(
  { relDir: 'project', branch: 'main', head: '6e22410', status, changed, diffText },
  { deniedPaths: ['.env'] }
)
console.log('changed files (deny-filtered):', doc.changedFiles)
console.log('dirty summary:', doc.dirtySummary, '| truncated:', doc.truncated)
console.log('--- document head ---')
console.log(doc.content.split('\n').slice(0, 10).join('\n'))
