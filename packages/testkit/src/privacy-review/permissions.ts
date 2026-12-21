/**
 * M190 (milestones/M190.md) — the permission justification review engine.
 *
 *   M190 scope tasks pinned here (quoted verbatim):
 *     "Permission justification review and minimization."
 *
 *   M190 acceptance criterion pinned here (quoted verbatim):
 *     "No unjustified permission remains." → fail-closed: every token the
 *     REAL shipped manifest declares
 *     (packages/extension/public/manifest.json — the file Chrome Web
 *     Store, Edge Add-ons and Firefox Add-ons review) must carry exactly
 *     one justification row in docs/privacy/permission-justifications.yml
 *     whose evidence path exists in the repo; every build-time host
 *     permission must be loopback (the M65/M15 discipline — nothing
 *     network-wide at rest); every runtime-grantable pattern must be
 *     recorded as on-demand (the M121/M155 gesture rule); and the
 *     manifest bytes must still hash to the value the recorded review
 *     pinned (drift since the review flips the leg).
 *
 * The registry is DATA (YAML), the engine is PURE over it: no clock, no
 * network, no RNG — the same tree in, the same leg out (pinned by
 * packages/testkit/test/privacy-review.test.ts and rendered into the
 * committed summary docs/audits/privacy-review-report.md).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

/** Where the shipped manifest lives, relative to the repo root. */
export const MANIFEST_REL_PATH = 'packages/extension/public/manifest.json'

/** Where the justification registry lives, relative to the repo root. */
export const REGISTRY_REL_PATH = 'docs/privacy/permission-justifications.yml'

/** The manifest permission vocabularies the review covers. */
export type PermissionKind = 'api' | 'host' | 'optional-host' | 'external-id'

/**
 * One justification row. `evidence` is a repo-relative file that proves
 * the permission's use (the engine checks existence — prose without a
 * seam behind it does not count). `grantedAtBuildTime` records the
 * minimization posture: build-time grant (api/host/external-id) vs the
 * on-demand runtime request (optional-host, the M121/M155 rule).
 */
export interface PermissionJustification {
  permission: string
  kind: PermissionKind
  grantedAtBuildTime: boolean
  justification: string
  evidence: string
}

/** The registry document (docs/privacy/permission-justifications.yml). */
export interface PermissionRegistry {
  format: string
  review: {
    reviewedAt: string
    milestone: string
    manifestSha256: string
    reference: string
  }
  permissions: PermissionJustification[]
}

export interface ManifestShape {
  manifestVersion: number
  name: string
  version: string
  description: string
  permissions: string[]
  host_permissions: string[]
  optional_host_permissions: string[]
  externally_connectable?: { ids?: string[] }
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function loadManifest(root: string): {
  manifest: ManifestShape
  text: string
  manifestSha256: string
} {
  const file = path.join(root, MANIFEST_REL_PATH)
  const text = fs.readFileSync(file, 'utf8')
  const json = JSON.parse(text) as ManifestShape
  if (typeof json.version !== 'string' || typeof json.description !== 'string') {
    throw new Error('manifest.json: missing version or description')
  }
  return {
    manifest: {
      manifestVersion: json.manifestVersion,
      name: json.name ?? '',
      version: json.version,
      description: json.description,
      permissions: json.permissions ?? [],
      host_permissions: json.host_permissions ?? [],
      optional_host_permissions: json.optional_host_permissions ?? [],
      externally_connectable: json.externally_connectable,
    },
    text,
    manifestSha256: sha256(text),
  }
}

const KINDS: ReadonlySet<string> = new Set(['api', 'host', 'optional-host', 'external-id'])

export function loadRegistry(root: string): PermissionRegistry {
  const file = path.join(root, REGISTRY_REL_PATH)
  const doc = parse(fs.readFileSync(file, 'utf8')) as PermissionRegistry
  if (!doc || doc.format !== 'vexel-permission-justifications@1') {
    throw new Error(
      'permission-justifications.yml: expected format vexel-permission-justifications@1'
    )
  }
  for (const field of ['reviewedAt', 'milestone', 'manifestSha256', 'reference'] as const) {
    if (!doc.review || typeof doc.review[field] !== 'string' || doc.review[field] === '') {
      throw new Error('permission-justifications.yml: review.' + field + ' missing')
    }
  }
  for (const row of doc.permissions ?? []) {
    if (typeof row.permission !== 'string' || row.permission === '') {
      throw new Error('permission-justifications.yml: a row is missing its permission token')
    }
    if (!KINDS.has(row.kind)) {
      throw new Error('permission-justifications.yml: ' + row.permission + ' has an unknown kind')
    }
    if (typeof row.grantedAtBuildTime !== 'boolean') {
      throw new Error(
        'permission-justifications.yml: ' + row.permission + ' needs a boolean grantedAtBuildTime'
      )
    }
    if (typeof row.justification !== 'string' || row.justification.trim().length < 20) {
      throw new Error(
        'permission-justifications.yml: ' + row.permission + ' needs a real justification'
      )
    }
    if (typeof row.evidence !== 'string' || row.evidence === '') {
      throw new Error(
        'permission-justifications.yml: ' + row.permission + ' needs an evidence path'
      )
    }
  }
  return doc
}

export type PermissionFindingCode =
  | 'unjustified-permission'
  | 'stale-justification'
  | 'duplicate-justification'
  | 'missing-evidence'
  | 'broad-host-permission'
  | 'on-demand-mismatch'
  | 'manifest-drift'

export interface PermissionFinding {
  code: PermissionFindingCode
  detail: string
}

export interface PermissionLegResult {
  passed: boolean
  findings: PermissionFinding[]
  /** Every covered token, as `kind:permission` — the minimization surface. */
  covered: string[]
  manifestVersion: string
  manifestSha256: string
  registryReviewedAt: string
}

/**
 * The build-time host-permission minimization rule: the only hosts the
 * extension may hold at rest are the loopback bridge endpoints
 * (M15/M65). Everything network-wide must be optional and requested on
 * demand.
 */
function isLoopbackPattern(pattern: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(pattern)
}

const EXPECTED_BUILD_TIME: Readonly<Record<PermissionKind, boolean>> = {
  api: true,
  host: true,
  'external-id': true,
  'optional-host': false,
}

export function reviewPermissions(root: string): PermissionLegResult {
  const { manifest, manifestSha256 } = loadManifest(root)
  const registry = loadRegistry(root)
  const findings: PermissionFinding[] = []

  // The manifest tokens, grouped by kind — the ground truth the stores see.
  const tokens = new Map<PermissionKind, string[]>([
    ['api', manifest.permissions],
    ['host', manifest.host_permissions],
    ['optional-host', manifest.optional_host_permissions],
    ['external-id', manifest.externally_connectable?.ids ?? []],
  ])

  const covered: string[] = []
  const rows = registry.permissions ?? []
  for (const [kind, list] of tokens) {
    for (const permission of list) {
      const matches = rows.filter((row) => row.kind === kind && row.permission === permission)
      if (matches.length === 0) {
        findings.push({
          code: 'unjustified-permission',
          detail: kind + ' permission ' + permission + ' has no justification entry',
        })
        continue
      }
      if (matches.length > 1) {
        findings.push({
          code: 'duplicate-justification',
          detail:
            kind +
            ' permission ' +
            permission +
            ' has ' +
            matches.length +
            ' justification entries',
        })
      }
      covered.push(kind + ':' + permission)
      const row = matches[0]!
      if (!fs.existsSync(path.join(root, row.evidence))) {
        findings.push({
          code: 'missing-evidence',
          detail: kind + ' permission ' + permission + ' cites missing evidence ' + row.evidence,
        })
      }
      if (row.grantedAtBuildTime !== EXPECTED_BUILD_TIME[kind]) {
        findings.push({
          code: 'on-demand-mismatch',
          detail:
            kind +
            ' permission ' +
            permission +
            ' records grantedAtBuildTime=' +
            String(row.grantedAtBuildTime) +
            ' but the manifest grants it ' +
            (EXPECTED_BUILD_TIME[kind] ? 'at build time' : 'only on demand'),
        })
      }
    }
  }

  // Minimization: build-time host patterns must be loopback-only.
  for (const pattern of manifest.host_permissions) {
    if (!isLoopbackPattern(pattern)) {
      findings.push({
        code: 'broad-host-permission',
        detail: 'build-time host permission ' + pattern + ' is not loopback',
      })
    }
  }

  // Stale rows: the registry may not justify tokens the manifest dropped.
  const declared = new Set<string>()
  for (const [kind, list] of tokens) {
    for (const permission of list) declared.add(kind + ':' + permission)
  }
  for (const row of rows) {
    if (!declared.has(row.kind + ':' + row.permission)) {
      findings.push({
        code: 'stale-justification',
        detail: row.kind + ' justification for ' + row.permission + ' is not in the manifest',
      })
    }
  }

  // Review freshness: the recorded hash must still be the shipped bytes.
  if (registry.review.manifestSha256 !== manifestSha256) {
    findings.push({
      code: 'manifest-drift',
      detail:
        'the manifest changed since the recorded ' +
        registry.review.reviewedAt +
        ' review (recorded ' +
        registry.review.manifestSha256.slice(0, 12) +
        ', shipped ' +
        manifestSha256.slice(0, 12) +
        ')',
    })
  }

  return {
    passed: findings.length === 0,
    findings,
    covered,
    manifestVersion: manifest.version,
    manifestSha256,
    registryReviewedAt: registry.review.reviewedAt,
  }
}
