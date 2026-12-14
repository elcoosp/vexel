/**
 * plugin-api/version — the M142 versioning policy and deprecation process.
 *
 *   M142 (milestones/M142.md): "Versioning policy and deprecation
 *   process." / acceptance: "API contract tests green across host versions
 *   N and N-1."
 *
 * Policy: the plugin API is semver'd. A plugin declares the minimum host
 * API it needs (`minHostVersion` in the M141 manifest); a host runs a
 * plugin when the MAJOR matches and the host's minor.patch is at least
 * the declared one. A major bump is a hard break — every removal goes
 * through {@link PLUGIN_API_DEPRECATIONS} first (deprecate in N, remove
 * in N+1) so plugins always get a version to migrate in.
 */

export const PLUGIN_API_VERSION = '1.0.0'

export interface ApiDeprecation {
  /** The deprecated surface, e.g. 'commands.register'. */
  id: string
  /** The version that deprecated it. */
  since: string
  /** The version that will remove it. */
  removeIn: string
  /** The documented replacement. */
  note: string
}

/** Empty at v1 — every future deprecation lands here with since/removeIn. */
export const PLUGIN_API_DEPRECATIONS: readonly ApiDeprecation[] = []

function parseSemver(v: string): { major: number; minor: number; patch: number } | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v)
  if (m === null) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

export type ApiCompatibility =
  | { ok: true }
  | { ok: false; reason: 'major-mismatch' | 'host-too-old' }

/** The N / N-1 matrix: same major required, host minor.patch ≥ declared. */
export function isApiCompatible(hostApi: string, minApi: string): ApiCompatibility {
  const host = parseSemver(hostApi)
  const min = parseSemver(minApi)
  if (host === null || min === null) return { ok: false, reason: 'major-mismatch' }
  if (host.major !== min.major) return { ok: false, reason: 'major-mismatch' }
  if (host.minor < min.minor || (host.minor === min.minor && host.patch < min.patch)) {
    return { ok: false, reason: 'host-too-old' }
  }
  return { ok: true }
}
