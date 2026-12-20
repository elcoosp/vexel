/**
 * M162 (milestones/M162.md) — the release-channel resolver, the pure half
 * of "Release candidates and beta channel."
 *
 * The release train (ROADMAP §6) ships majors through beta → rc → stable
 * ("Beta channel from v0.7; staged rollout (5% → 25% → 100%) from v1.0"),
 * and M162 cuts v3.0.0 through that discipline. The resolver is the ONE
 * decision every release consumer shares: the tag → {version, channel,
 * prerelease} mapping the release workflow publishes with (the
 * `prerelease:` input of the GitHub publish step is the resolver's
 * verdict, not an ad-hoc regex in YAML), the store-channel naming and
 * the artifact suffix. Pure logic only: a tag grammar, a closed channel
 * vocabulary and a deterministic table — the gate (platform-gate.ts)
 * re-resolves the pinned train tags and verifies the workflow wiring, so
 * a channel regression is a gate failure, not a release-day surprise.
 */

/** The closed release-channel vocabulary. */
export type ReleaseChannel = 'beta' | 'rc' | 'stable'

/** One resolution: the tag parsed into its channel facts. */
export interface ReleaseChannelResolution {
  ok: true
  /** The full tag, verbatim. */
  tag: string
  /** The semver body without the pre-release suffix. */
  version: string
  /** The resolved channel. */
  channel: ReleaseChannel
  /** True while the channel is a pre-release (beta/rc). */
  prerelease: boolean
  /** The GitHub Release `prerelease` flag (the publish step's input). */
  githubPrerelease: boolean
  /** The store/artifact channel suffix ('' for stable). */
  artifactSuffix: string
}

export interface ReleaseChannelRefusal {
  ok: false
  tag: string
  /** Why the tag is not a releasable version, naming the grammar. */
  reason: string
}

/**
 * The tag grammar: `vMAJOR.MINOR.PATCH` with an optional
 * `-beta.N` / `-rc.N` suffix. `v` is mandatory (the release workflow
 * triggers on `v*`); pre-release numbers start at 1.
 */
const TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)(?:-(beta|rc)\.(\d+))?$/

/** Resolve one release tag into its channel facts. Never throws. */
export function resolveReleaseChannel(
  tag: string
): ReleaseChannelResolution | ReleaseChannelRefusal {
  const match = TAG_PATTERN.exec(tag)
  if (match === null) {
    return {
      ok: false,
      tag,
      reason: `not a releasable tag — expected vMAJOR.MINOR.PATCH with an optional -beta.N / -rc.N suffix, got: ${tag}`,
    }
  }
  const version = `${match[1]}.${match[2]}.${match[3]}`
  const suffix = match[4]
  if (suffix === undefined) {
    return {
      ok: true,
      tag,
      version,
      channel: 'stable',
      prerelease: false,
      githubPrerelease: false,
      artifactSuffix: '',
    }
  }
  const channel: ReleaseChannel = suffix === 'rc' ? 'rc' : 'beta'
  return {
    ok: true,
    tag,
    version,
    channel,
    prerelease: true,
    githubPrerelease: true,
    artifactSuffix: `-${suffix}.${match[5]}`,
  }
}

/**
 * The pinned v3.0.0 train (M162's own cut, quoted from the ROADMAP §6
 * release train: "v2.6.0 — Plugin SDK beta + team repos", "v3.0.0 —
 * Platform GA"). The gate re-resolves every row, so a channel-mapping
 * regression fails the release gate before a tag is cut.
 */
export const RELEASE_TRAIN_TAGS: readonly { tag: string; train: string }[] = [
  { tag: 'v2.6.0-beta.1', train: 'the plugin-SDK beta train (ROADMAP §6: v2.6.0)' },
  { tag: 'v3.0.0-rc.1', train: 'the v3.0.0 release candidate (M162: "Release candidates")' },
  { tag: 'v3.0.0', train: 'the v3.0.0 platform GA (M162)' },
]

/** Deterministic markdown table of the pinned train (tests pin the render). */
export function renderChannelTable(): string {
  const out: string[] = []
  out.push('| Tag | Version | Channel | GitHub prerelease |')
  out.push('|---|---|---|---|')
  for (const entry of RELEASE_TRAIN_TAGS) {
    const resolved = resolveReleaseChannel(entry.tag)
    if (!resolved.ok) throw new Error(`the pinned train tag ${entry.tag} does not resolve`)
    out.push(
      `| ${resolved.tag} | ${resolved.version} | ${resolved.channel} | ${resolved.githubPrerelease ? 'yes' : 'no'} |`
    )
  }
  return out.join('\n')
}
