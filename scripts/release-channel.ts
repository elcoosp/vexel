/**
 * M162 CLI — the release-channel resolver (`pnpm release:channel`).
 *
 * The ONE place a release tag becomes its channel facts. The release
 * workflow calls it with `--tag "$GITHUB_REF_NAME" --github-output` to
 * emit `prerelease=<bool>` into $GITHUB_OUTPUT (the GitHub publish step
 * takes `prerelease: ${{ steps.channel.outputs.prerelease }}`), and
 * without arguments it prints the pinned train table and exits — a
 * readable release-day check that the channel mapping is intact.
 *
 * Exit codes: 0 = the tag resolved (or, with no --tag, the pinned train
 * resolves); 1 = the tag is not a releasable version.
 */
import {
  RELEASE_TRAIN_TAGS,
  renderChannelTable,
  resolveReleaseChannel,
} from '../packages/testkit/src/release-cut/channel.ts'

const argv = process.argv.slice(2)
const tagIndex = argv.indexOf('--tag')
const githubOutput = argv.includes('--github-output')

if (tagIndex === -1) {
  console.log('release channels (M162: "Release candidates and beta channel.")')
  console.log('')
  console.log(renderChannelTable())
  console.log('')
  console.log('usage: pnpm release:channel -- --tag vX.Y.Z[-rc.N|-beta.N] [--github-output]')
  for (const entry of RELEASE_TRAIN_TAGS) {
    const resolved = resolveReleaseChannel(entry.tag)
    if (!resolved.ok) {
      console.error(`the pinned train tag does not resolve: ${entry.tag}: ${resolved.reason}`)
      process.exit(1)
    }
  }
  process.exit(0)
}

const tag = argv[tagIndex + 1]
if (tag === undefined || tag === '') {
  console.error('--tag needs a value')
  process.exit(1)
}

const resolved = resolveReleaseChannel(tag)
if (!resolved.ok) {
  console.error(resolved.reason)
  process.exit(1)
}

if (githubOutput) {
  // The release workflow consumes this line through $GITHUB_OUTPUT.
  console.log(`prerelease=${resolved.githubPrerelease}`)
} else {
  console.log(
    `tag ${resolved.tag}: version ${resolved.version}, channel ${resolved.channel}, prerelease ${resolved.githubPrerelease ? 'yes' : 'no'}, artifact suffix '${resolved.artifactSuffix}'`
  )
}
process.exit(0)
