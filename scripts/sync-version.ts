/**
 * M28 (milestones/M28.md) — the single version sync command.
 *
 * "Single command bumps all versions consistently." Two modes:
 *  - default (`pnpm version:sync`): propagate — the root package.json
 *    version is pulled across packages, manifest and store listing (drift
 *    repair; the CI consistency test pins the committed state).
 *  - `--adopt` (`pnpm version:sync --adopt`, used by `pnpm
 *    changeset:version`): a Changesets fixed-group bump wins — the root
 *    adopts the unanimous workspace version first, then everything follows.
 *
 * Run: pnpm version:sync [--adopt]
 */
import { applyVersionToTargets, readVersionSources } from '../packages/testkit/src/version.ts'

const root = process.cwd()
const adopt = process.argv.includes('--adopt')
applyVersionToTargets(root, adopt ? 'adopt' : 'propagate')
const after = readVersionSources(root)

console.log(
  '✓ version',
  after.root,
  'consistent across all version surfaces' + (adopt ? ' (adopted Changesets bump)' : '')
)
