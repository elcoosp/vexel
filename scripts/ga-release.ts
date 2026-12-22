/**
 * M200 CLI — the GA release gate (`node scripts/ga-release.ts`,
 * `pnpm ga:release`).
 *
 * Executes the final row of the plan over this tree: the staged rollout
 * with volunteer monitoring over the committed M199 go record, the
 * release notes + benchmark evidence, the retrospective, the
 * next-horizon RFC validation and the roadmap archive. Exit 0 =
 * `released` (every in-repo row green); 1 = `blocked` (fail-closed, the
 * same contract as `rc:review`, `ga:gate`, `quality:sweep`). The human
 * rows (the volunteer cohort, the tag push, the store refresh) are
 * conditions, never simulated.
 *
 *   --root <dir>    review an alternative tree (the unit suite drives
 *                   fail-closed fixtures through the engine directly)
 *   --write-docs    regenerate the four artifacts this row owns:
 *                   docs/releases/v4.0.0-rollout.md,
 *                   docs/releases/v4.0.0-notes.md,
 *                   docs/releases/v4.0.0-retrospective.md,
 *                   docs/site-archives/roadmap-4.0.0.json
 *                   (byte-pinned by packages/testkit/test/
 *                   ga-release.test.ts)
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  buildRoadmapArchive,
  ROADMAP_ARCHIVE_PATH,
} from '../packages/testkit/src/ga-release/archive.ts'
import {
  GA_RECORD_PATH,
  renderGaReleaseMarkdown,
  runGaRelease,
} from '../packages/testkit/src/ga-release/ga-release.ts'
import {
  buildGaReleaseNotes,
  GA_NOTES_PATH,
} from '../packages/testkit/src/ga-release/release-notes.ts'
import {
  buildGaRetrospective,
  GA_RETRO_PATH,
} from '../packages/testkit/src/ga-release/retrospective.ts'
import { GREEN_CORPUS } from '../packages/testkit/src/ga-release/volunteer-corpus.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const rootArg = process.argv.indexOf('--root')
const root = rootArg !== -1 ? path.resolve(process.argv[rootArg + 1]!) : ROOT
const writeDocs = process.argv.includes('--write-docs')

const report = await runGaRelease({ root, reports: GREEN_CORPUS })
console.log(renderGaReleaseMarkdown(report))

if (writeDocs && root === ROOT) {
  const artifacts: ReadonlyArray<readonly [string, string]> = [
    [GA_RECORD_PATH, renderGaReleaseMarkdown(report)],
    [GA_NOTES_PATH, buildGaReleaseNotes(ROOT)],
    [GA_RETRO_PATH, buildGaRetrospective(ROOT)],
    [ROADMAP_ARCHIVE_PATH, buildRoadmapArchive(ROOT)],
  ]
  console.log('')
  for (const [rel, body] of artifacts) {
    fs.writeFileSync(path.join(ROOT, rel), body + '\n')
    console.log('wrote ' + rel)
  }
}
process.exit(report.decision === 'released' ? 0 : 1)
