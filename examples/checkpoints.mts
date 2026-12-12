/**
 * M81 example — checkpoints: shadow-git snapshots and one-click rollback.
 *
 * Walks the surface M81 introduces (milestones/M81.md) over a real temp
 * workspace and a REAL shadow repo in a temp state dir (the same git
 * plumbing the companion daemon mounts — `git init --bare` +
 * `core.worktree`, never touching any user `.git`):
 *
 *   snapshot               -> the include plan (size caps, .git/.vexel
 *                             exclusions) and the manifest record
 *   automatic checkpoints  -> the auto flag the pre-run/pre-apply hooks set
 *   timeline               -> the manifest, newest first, with counts
 *   restore (full)         -> the exact prior bytes for every included
 *                             file; newer files stay left in place
 *   restore (per-file)     -> one path back to its snapshot bytes
 *   retention prune        -> the core budget (count + age) with pinned
 *                             entries surviving
 *
 * Run: node examples/checkpoints.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../packages/companion/src/checkpoints.ts'
import type { WorkspaceRecord } from '../packages/core/src/workspace.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ck-example-ws-'))
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ck-example-state-'))
const record: WorkspaceRecord = { id: 'example-ws', name: 'example', path: root }

// A small workspace with a nested file and one oversized binary.
fs.writeFileSync(path.join(root, 'app.ts'), 'export const version = 1\n')
fs.mkdirSync(path.join(root, 'src'))
fs.writeFileSync(path.join(root, 'src', 'util.ts'), 'export const help = () => 41\n')
fs.writeFileSync(path.join(root, 'assets.bin'), 'B'.repeat(4 * 1024 * 1024))

const store = new CheckpointStore({ stateDir, maxFileBytes: 1024 * 1024 })

// -- snapshot: the plan classifies, the tree holds exactly the plan --------

const first = await store.snapshot(record, { label: 'before refactor' })
console.log('— manual snapshot —')
console.log(
  '  id ' +
    first.id.slice(0, 12) +
    '… files ' +
    String(first.files) +
    ' bytes ' +
    String(first.bytes)
)
console.log(
  '  droppedFiles ' + String(first.droppedFiles) + ' (the 4 MiB binary rides the size cap)'
)

// -- automatic checkpoints: what commands.run / fs.writeConfirm call -------

fs.writeFileSync(path.join(root, 'app.ts'), 'export const version = 2\n')
const auto = await store.snapshot(record, { auto: true, label: 'pre-run pnpm test' })
console.log('\n— automatic pre-run checkpoint —')
console.log('  auto=' + String(auto.auto === true) + ' label=' + (auto.label ?? ''))

// -- the timeline -----------------------------------------------------------

const timeline = await store.list(record)
console.log('\n— timeline (newest first) —')
for (const entry of timeline) {
  console.log(
    '  ' +
      new Date(entry.ts).toISOString() +
      '  ' +
      (entry.auto === true ? '[auto] ' : '       ') +
      (entry.label ?? '') +
      '  ' +
      String(entry.files) +
      ' files'
  )
}

// -- restore (full): exact prior bytes, newer files stay in place ----------

fs.writeFileSync(path.join(root, 'src', 'util.ts'), 'export const help = () => 99\n')
fs.writeFileSync(path.join(root, 'created-later.txt'), 'made after the first snapshot\n')
const restore = await store.restore(record, first.id)
console.log('\n— full restore of the first snapshot —')
console.log('  mode ' + restore.plan.mode + ' · restored ' + String(restore.restored) + ' files')
console.log('  app.ts now: ' + fs.readFileSync(path.join(root, 'app.ts'), 'utf8').trim())
console.log(
  '  src/util.ts now: ' + fs.readFileSync(path.join(root, 'src', 'util.ts'), 'utf8').trim()
)
console.log('  leftInPlace: ' + restore.leftInPlace.join(', '))

// -- per-file restore --------------------------------------------------------

const second = timeline[0]
if (second !== undefined) {
  const perFile = await store.restore(record, second.id, { paths: ['app.ts'] })
  console.log('\n— per-file restore from the auto checkpoint —')
  console.log('  mode ' + perFile.plan.mode + ' · restored ' + String(perFile.restored))
  console.log('  app.ts now: ' + fs.readFileSync(path.join(root, 'app.ts'), 'utf8').trim())
}

// -- retention prune ---------------------------------------------------------

const prune = await store.prune(record, { maxCount: 1, maxAgeDays: 30, pin: [first.id] })
console.log('\n— prune (maxCount 1, the first snapshot pinned) —')
console.log(
  '  kept ' +
    prune.keep
      .map((e) => (e.auto === true ? 'auto' : 'manual') + ':' + e.id.slice(0, 8))
      .join(', ') +
    ' · dropped ' +
    String(prune.dropped.length)
)

// -- interop: the shadow repo lives OUTSIDE the workspace --------------------

console.log('\n— workspace never grew a git dir —')
console.log('  .git exists: ' + String(fs.existsSync(path.join(root, '.git'))))
console.log('  shadow repo: ' + store.repoDir(record.id))

fs.rmSync(root, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
