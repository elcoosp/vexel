/**
 * M22 (milestones/M22.md) — the SPDX license allowlist gate.
 *
 * Scope pinned: "license allowlist check (SPDX)". The gate is a pure verdict
 * over `pnpm licenses list --prod --json` entries: every license must be an
 * explicitly allowlisted SPDX identifier, and an *unknown* license (missing,
 * empty, or `UNLICENSED`) fails the gate rather than passing silently.
 */

export interface LicenseEntry {
  name: string
  version: string
  /** SPDX identifier as reported by the package metadata; null when absent. */
  license: string | null
  repository?: string
}

export interface LicenseVerdict {
  ok: boolean
  offenders: { name: string; version: string; license: string | null; reason: string }[]
}

/**
 * Permissive licenses acceptable for code linked into the distributed
 * extension bundles (see docs/dependency-policy.md). Copyleft-strong and
 * unknown licenses require a human decision recorded in the policy doc.
 */
export const DEFAULT_LICENSE_ALLOWLIST: readonly string[] = [
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'CC-BY-4.0',
  'ISC',
  'MIT',
  'MIT-0',
  'MPL-2.0',
  'Unlicense',
]

export interface LicenseVerdictOptions {
  /** Additional SPDX ids allowed on top of the default allowlist. */
  extra?: readonly string[]
}

function normalize(license: string | null | undefined): string | null {
  if (license === null || license === undefined) return null
  const text = license.trim()
  if (!text || text.toUpperCase() === 'UNLICENSED') return null
  return text
}

/** Green only when every entry carries an allowlisted SPDX license. */
export function licenseVerdict(
  entries: readonly LicenseEntry[],
  allowlist: readonly string[] = DEFAULT_LICENSE_ALLOWLIST,
  options: LicenseVerdictOptions = {}
): LicenseVerdict {
  const allowed = new Set([...allowlist, ...(options.extra ?? [])])
  const offenders: LicenseVerdict['offenders'] = []
  for (const entry of entries) {
    const license = normalize(entry.license)
    if (!license) {
      offenders.push({
        name: entry.name,
        version: entry.version,
        license,
        reason: 'license unknown',
      })
      continue
    }
    // Parenthesized expressions ("MIT OR Apache-2.0") are accepted only when
    // every id inside the expression is allowlisted.
    const ids = license
      .replace(/[()]/g, ' ')
      .split(/\s+(?:OR|AND|WITH)\s+/i)
      .map((part) => part.trim())
      .filter(Boolean)
    if (ids.length === 0 || ids.some((id) => !allowed.has(id))) {
      offenders.push({
        name: entry.name,
        version: entry.version,
        license,
        reason: `license ${license} is not on the SPDX allowlist`,
      })
    }
  }
  return { ok: offenders.length === 0, offenders }
}
