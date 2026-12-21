/**
 * M190 (milestones/M190.md) — the independent privacy review harness
 * (RED first).
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Public data-flow diagrams and inventory verification."
 *   - "Permission justification review and minimization."
 *   - "Policy diff review for all stores."
 *   - "Fix findings."
 *   - "Publish summary."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "No unjustified permission remains." → the permissions leg runs
 *     against the REAL shipped manifest
 *     (packages/extension/public/manifest.json — the file the stores
 *     review) and fails closed on any permission token without a
 *     justification entry, any stale entry, any evidence path that does
 *     not exist in the repo, any build-time host permission beyond
 *     loopback, and any manifest drift since the recorded review.
 *   - "Review summary published." → docs/audits/privacy-review-report.md
 *     is byte-identical to the deterministic renderer output.
 *   - "Store listings compliant." → the checklist leg computes every
 *     store-policy row from the other legs' measured results (never a
 *     hardcoded PASS).
 *
 * The harness reuses the REAL M20 seams: the inventory renderer
 * (scripts/generate-privacy-docs.mjs — the same module the M20
 * docs-match tests pin) and the M0.2 egress scan discipline
 * (comment-stripped source scan; content scripts never touch the
 * network). Fixture legs run against synthetic repo trees (mkdtemp) to
 * prove fail-closed behavior in both drift directions.
 *
 * Test plan (milestone): "Inventory tests. Egress tests. Checklist." —
 * this file, plus packages/extension/test/unit/privacy-inventory.test.ts
 * (unchanged, still green).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stringify as yamlStringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  loadRegistry,
  reviewPermissions,
  sha256,
  type PermissionJustification,
} from '../src/privacy-review/permissions.ts'
import {
  EXTENSION_EGRESS_CHANNELS,
  LOCAL_HOST_EGRESS_CHANNELS,
  renderPrivacyReviewMarkdown,
  reviewEgress,
  runPrivacyReview,
  verifyInventoryDocs,
  type EgressChannel,
} from '../src/privacy-review/review.ts'
import {
  loadInventory,
  renderPrivacyMd,
  renderStorePrivacy,
} from '../../../scripts/generate-privacy-docs.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const MANIFEST_PATH = 'packages/extension/public/manifest.json'
const REGISTRY_PATH = 'docs/privacy/permission-justifications.yml'
const REPORT_PATH = 'docs/audits/privacy-review-report.md'

// ---------------------------------------------------------------------------
// Fixture tree builder — a synthetic repo root exercising the engine.
// ---------------------------------------------------------------------------

interface FixtureManifest {
  permissions: string[]
  hostPermissions: string[]
  optionalHostPermissions: string[]
  externalIds: string[]
  version: string
  description: string
}

interface FixtureOptions {
  manifest?: Partial<FixtureManifest>
  /** Registry rows; defaults to covering the manifest exactly. */
  registry?: PermissionJustification[]
  /** Egress channel ledger override (defaults to the shipped one). */
  channels?: EgressChannel[]
  /** Extra .ts files under packages/extension/src (relative paths). */
  src?: Record<string, string>
  /** Hand-edit the rendered PRIVACY.md region (drift probe). */
  tamperPrivacyDoc?: boolean
  /** Omit an inventory egress row carrying this token (drift probe). */
  dropEgressToken?: string
}

const FIXTURE_MANIFEST: FixtureManifest = {
  permissions: ['storage', 'alarms'],
  hostPermissions: ['http://127.0.0.1:49152/*'],
  optionalHostPermissions: ['https://example.org/*'],
  externalIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
  version: '1.2.3',
  description: 'Fixture single purpose',
}

const FIXTURE_EGRESS_ROWS = [
  { target: '127.0.0.1:49152', when: 'the optional local bridge you started' },
  {
    target: 'The https metrics endpoint you configure (opt-in, M172)',
    when: 'only after consent and a user-triggered send',
  },
]

function justificationsFor(manifest: FixtureManifest): PermissionJustification[] {
  const rows: PermissionJustification[] = []
  for (const permission of manifest.permissions) {
    rows.push({
      permission,
      kind: 'api',
      grantedAtBuildTime: true,
      justification: permission + ' is required for the fixture single purpose.',
      evidence: 'packages/extension/src/storage/store.ts',
    })
  }
  for (const pattern of manifest.hostPermissions) {
    rows.push({
      permission: pattern,
      kind: 'host',
      grantedAtBuildTime: true,
      justification: 'Loopback-only host permission for the optional bridge.',
      evidence: 'packages/extension/src/bridge/auth.ts',
    })
  }
  for (const pattern of manifest.optionalHostPermissions) {
    rows.push({
      permission: pattern,
      kind: 'optional-host',
      grantedAtBuildTime: false,
      justification: 'Requested on demand, on the user click gesture only.',
      evidence: 'packages/extension/src/background.ts',
    })
  }
  for (const id of manifest.externalIds) {
    rows.push({
      permission: id,
      kind: 'external-id',
      grantedAtBuildTime: true,
      justification:
        'The build-time externally-connectable fence; the inner gate re-checks allowlist and consent.',
      evidence: 'packages/extension/src/background/external-api.ts',
    })
  }
  return rows
}

function buildFixture(options: FixtureOptions = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m190-review-'))
  const manifest: FixtureManifest = { ...FIXTURE_MANIFEST, ...options.manifest }
  const manifestJson = {
    manifest_version: 3,
    name: 'Fixture',
    version: manifest.version,
    description: manifest.description,
    permissions: manifest.permissions,
    host_permissions: manifest.hostPermissions,
    optional_host_permissions: manifest.optionalHostPermissions,
    externally_connectable: { ids: manifest.externalIds },
  }
  const manifestText = JSON.stringify(manifestJson, null, 2) + '\n'
  fs.mkdirSync(path.join(root, 'packages/extension/public'), { recursive: true })
  fs.writeFileSync(path.join(root, MANIFEST_PATH), manifestText)

  const rows = options.registry ?? justificationsFor(manifest)
  // The registry pins the DEFAULT manifest bytes: a fixture that mutates
  // the manifest (e.g. a version bump) drifts from the recorded review.
  const pinnedManifest = { ...FIXTURE_MANIFEST }
  const pinnedManifestText =
    JSON.stringify(
      {
        manifest_version: 3,
        name: 'Fixture',
        version: pinnedManifest.version,
        description: pinnedManifest.description,
        permissions: pinnedManifest.permissions,
        host_permissions: pinnedManifest.hostPermissions,
        optional_host_permissions: pinnedManifest.optionalHostPermissions,
        externally_connectable: { ids: pinnedManifest.externalIds },
      },
      null,
      2
    ) + '\n'
  const registry = {
    format: 'vexel-permission-justifications@1',
    review: {
      reviewedAt: '2026-12-21',
      milestone: 'M190',
      manifestSha256: sha256(pinnedManifestText),
      reference: 'docs/audits/privacy-review-report.md',
    },
    permissions: rows,
  }
  fs.mkdirSync(path.join(root, 'docs/privacy'), { recursive: true })
  fs.writeFileSync(path.join(root, REGISTRY_PATH), yamlStringify(registry))

  const egressRows = FIXTURE_EGRESS_ROWS.filter(
    (row) => options.dropEgressToken === undefined || !row.target.includes(options.dropEgressToken)
  )
  const inventory = {
    format: 'vexel-privacy-inventory@1',
    chromeStorage: { local: [], session: [] },
    indexedDb: [],
    inMemoryOnly: [],
    egress: egressRows,
    forgetEverything: {
      control: 'fixture control',
      wipes: 'fixture wipes',
      guarantee: 'fixture guarantee',
    },
  }
  const inventoryText = yamlStringify(inventory)
  fs.writeFileSync(path.join(root, 'docs/privacy/inventory.yml'), inventoryText)

  // Evidence files the fixture justifications cite.
  for (const evidence of [
    'packages/extension/src/storage/store.ts',
    'packages/extension/src/bridge/auth.ts',
    'packages/extension/src/background.ts',
    'packages/extension/src/background/external-api.ts',
  ]) {
    fs.mkdirSync(path.join(root, path.dirname(evidence)), { recursive: true })
    fs.writeFileSync(path.join(root, evidence), 'export const fixture = 1\n')
  }
  for (const [file, text] of Object.entries(options.src ?? {})) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }

  const parsedInventory = loadInventory(inventoryText)
  const privacyGenerated = renderPrivacyMd(parsedInventory)
  const privacyBody = options.tamperPrivacyDoc
    ? privacyGenerated.replace('Data flow', 'Data Flows')
    : privacyGenerated
  fs.writeFileSync(
    path.join(root, 'PRIVACY.md'),
    '# Fixture privacy\n\n<!-- BEGIN GENERATED: privacy-inventory -->' +
      privacyBody +
      '<!-- END GENERATED: privacy-inventory -->\n'
  )
  const storeGenerated = renderStorePrivacy(parsedInventory)
  fs.writeFileSync(
    path.join(root, 'store-listing.yml'),
    'schemaVersion: 1.0.0\n' +
      'manifestSync:\n' +
      '  manifestPath: ' +
      MANIFEST_PATH +
      '\n' +
      '  name: Fixture\n' +
      '  shortDescription: ' +
      JSON.stringify(manifest.description) +
      '\n' +
      '  version: ' +
      manifest.version +
      '\n' +
      'storeListing:\n' +
      '  category: Developer Tools\n' +
      '  defaultLocale: en\n' +
      '  locales:\n' +
      '    en:\n' +
      '      title: Fixture\n' +
      '      summary: Fixture summary\n' +
      '      detailedDescription: >\n' +
      '        # BEGIN GENERATED: privacy-inventory' +
      storeGenerated +
      '        # END GENERATED: privacy-inventory\n'
  )
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ version: manifest.version }) + '\n'
  )
  return root
}

const LOOPBACK_FETCH = [
  "const parts = ['http://', '127.0.0.1', ':49152/v1/health']",
  'void fetch(parts.join(""))',
].join('\n')

const FIXTURE_CHANNELS: EgressChannel[] = [
  { file: 'background.ts', token: '127.0.0.1:49152', surface: 'extension' },
]

function cleanup(root: string): void {
  fs.rmSync(root, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// The permissions leg — the REAL shipped manifest.
// ---------------------------------------------------------------------------

describe('M190 — permission justification review (the real shipped manifest)', () => {
  it('the registry exists and covers every permission token the manifest declares', () => {
    const leg = reviewPermissions(REPO_ROOT)
    expect(leg.manifestVersion).toBeTypeOf('string')
    expect(leg.findings).toEqual([])
    expect(leg.passed).toBe(true)
    const registry = loadRegistry(REPO_ROOT)
    expect(registry.format).toBe('vexel-permission-justifications@1')
    expect(registry.review.milestone).toBe('M190')
    // 7 api permissions + 2 loopback host patterns + 2 optional host
    // patterns + 1 externally-connectable id = the whole manifest fence.
    expect(leg.covered).toHaveLength(12)
  })

  it('the recorded review hash still matches the shipped manifest bytes', () => {
    const leg = reviewPermissions(REPO_ROOT)
    const drift = leg.findings.filter((f) => f.code === 'manifest-drift')
    expect(drift).toEqual([])
    expect(leg.manifestSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('no build-time host permission exists beyond loopback (minimization)', () => {
    const leg = reviewPermissions(REPO_ROOT)
    expect(leg.findings.filter((f) => f.code === 'broad-host-permission')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The permissions leg — fail-closed fixtures, both drift directions.
// ---------------------------------------------------------------------------

describe('M190 — permission leg fails closed (fixtures)', () => {
  it('a manifest permission without a registry entry is an unjustified permission', () => {
    const root = buildFixture({
      registry: justificationsFor(FIXTURE_MANIFEST).filter((r) => r.permission !== 'alarms'),
    })
    try {
      const leg = reviewPermissions(root)
      expect(leg.passed).toBe(false)
      expect(leg.findings).toContainEqual(
        expect.objectContaining({ code: 'unjustified-permission' })
      )
    } finally {
      cleanup(root)
    }
  })

  it('a registry row the manifest no longer declares is stale', () => {
    const root = buildFixture({
      registry: [
        ...justificationsFor(FIXTURE_MANIFEST),
        {
          permission: 'tts',
          kind: 'api',
          grantedAtBuildTime: true,
          justification: 'Removed upstream — this row is deliberately stale to prove detection.',
          evidence: 'packages/extension/src/storage/store.ts',
        },
      ],
    })
    try {
      const leg = reviewPermissions(root)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'stale-justification' }))
    } finally {
      cleanup(root)
    }
  })

  it('a build-time host permission beyond loopback is a minimization finding', () => {
    const root = buildFixture({
      manifest: { hostPermissions: ['https://telemetry.example.com/*'] },
    })
    try {
      const leg = reviewPermissions(root)
      expect(leg.findings).toContainEqual(
        expect.objectContaining({ code: 'broad-host-permission' })
      )
    } finally {
      cleanup(root)
    }
  })

  it('an optional host permission cannot be recorded as granted at build time', () => {
    const rows = justificationsFor(FIXTURE_MANIFEST).map((row) =>
      row.kind === 'optional-host' ? { ...row, grantedAtBuildTime: true } : row
    )
    const root = buildFixture({ registry: rows })
    try {
      const leg = reviewPermissions(root)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'on-demand-mismatch' }))
    } finally {
      cleanup(root)
    }
  })

  it('a justification whose evidence file does not exist fails', () => {
    const rows = justificationsFor(FIXTURE_MANIFEST).map((row) =>
      row.permission === 'storage' ? { ...row, evidence: 'packages/extension/src/deleted.ts' } : row
    )
    const root = buildFixture({ registry: rows })
    try {
      const leg = reviewPermissions(root)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'missing-evidence' }))
    } finally {
      cleanup(root)
    }
  })

  it('manifest drift since the recorded review flips the leg', () => {
    const root = buildFixture({ manifest: { version: '9.9.9' } })
    try {
      const leg = reviewPermissions(root)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'manifest-drift' }))
    } finally {
      cleanup(root)
    }
  })
})

// ---------------------------------------------------------------------------
// The egress leg — the real scan discipline + fail-closed fixtures.
// ---------------------------------------------------------------------------

describe('M190 — egress review (real tree + fixtures)', () => {
  it('every real fetching module maps to an inventoried channel', () => {
    const leg = reviewEgress(REPO_ROOT)
    expect(leg.findings).toEqual([])
    expect(leg.passed).toBe(true)
    // The extension bundle's fetching modules are all background-side.
    expect(leg.extensionFetched).toContain('background.ts')
    expect(leg.extensionFetched).toContain('background/metrics-net.ts')
    expect(leg.extensionFetched).toContain('background/drift-net.ts')
    expect(leg.extensionFetched).toContain('background/citations-net.ts')
    // Content scripts never touch the network (the M0.2 rule, re-measured).
    expect(
      leg.extensionFetched.filter((f) => f.startsWith('features/') || f === 'content.ts')
    ).toEqual([])
  })

  it('a fetching content script is a content-egress finding', () => {
    const root = buildFixture({
      src: { 'packages/extension/src/features/content.ts': 'void fetch("x")\n' },
    })
    try {
      const leg = reviewEgress(root, FIXTURE_CHANNELS)
      expect(leg.findings).toContainEqual(
        expect.objectContaining({ code: 'content-script-egress' })
      )
    } finally {
      cleanup(root)
    }
  })

  it('a fetching module outside the channel ledger is unmapped (fail-closed drift)', () => {
    const root = buildFixture({
      src: {
        'packages/extension/src/background.ts': LOOPBACK_FETCH,
        'packages/extension/src/options.ts': LOOPBACK_FETCH,
      },
    })
    try {
      const leg = reviewEgress(root, FIXTURE_CHANNELS)
      expect(leg.findings).toContainEqual(
        expect.objectContaining({ code: 'unmapped-egress-module' })
      )
    } finally {
      cleanup(root)
    }
  })

  it('a ledger entry whose module no longer fetches is stale', () => {
    const root = buildFixture({
      src: { 'packages/extension/src/background.ts': 'export const quiet = true\n' },
    })
    try {
      const leg = reviewEgress(root, FIXTURE_CHANNELS)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'stale-ledger-entry' }))
    } finally {
      cleanup(root)
    }
  })

  it('a channel without an inventory egress row is uninventoried', () => {
    const root = buildFixture({
      src: {
        'packages/extension/src/background.ts': LOOPBACK_FETCH,
        'packages/extension/src/background/metrics-net.ts': LOOPBACK_FETCH,
      },
      channels: [
        { file: 'background.ts', token: '127.0.0.1:49152', surface: 'extension' },
        { file: 'background/metrics-net.ts', token: 'metrics endpoint', surface: 'extension' },
      ],
      dropEgressToken: 'metrics endpoint',
    })
    try {
      const leg = reviewEgress(root)
      expect(leg.findings).toContainEqual(
        expect.objectContaining({ code: 'uninventoried-channel' })
      )
    } finally {
      cleanup(root)
    }
  })

  it('the shipped ledgers cover exactly the real fetching modules, extension and local-host', () => {
    expect(EXTENSION_EGRESS_CHANNELS.length).toBeGreaterThanOrEqual(8)
    expect(LOCAL_HOST_EGRESS_CHANNELS.length).toBeGreaterThanOrEqual(4)
    const leg = reviewEgress(REPO_ROOT)
    for (const channel of EXTENSION_EGRESS_CHANNELS) {
      expect(leg.extensionFetched).toContain(channel.file)
    }
    for (const channel of LOCAL_HOST_EGRESS_CHANNELS) {
      expect(leg.localHostFetched).toContain(channel.file)
    }
  })
})

// ---------------------------------------------------------------------------
// The inventory leg — the REAL M20 seams re-measured.
// ---------------------------------------------------------------------------

describe('M190 — inventory verification (real docs + tamper fixture)', () => {
  it('PRIVACY.md and store-listing.yml generated regions are byte-identical to the renderer', () => {
    const leg = verifyInventoryDocs(REPO_ROOT)
    expect(leg.findings).toEqual([])
    expect(leg.passed).toBe(true)
    expect(leg.privacyDocMatch).toBe(true)
    expect(leg.storeListingMatch).toBe(true)
    expect(leg.egressRowCount).toBeGreaterThanOrEqual(8)
  })

  it('the public data-flow diagram names the opt-in channels', () => {
    const leg = verifyInventoryDocs(REPO_ROOT)
    expect(leg.dataFlowDiagram).toBe(true)
  })

  it('a hand-edited generated region is a docs-stale finding', () => {
    const root = buildFixture({ tamperPrivacyDoc: true })
    try {
      const leg = verifyInventoryDocs(root)
      expect(leg.findings).toContainEqual(expect.objectContaining({ code: 'docs-stale' }))
    } finally {
      cleanup(root)
    }
  })
})

// ---------------------------------------------------------------------------
// The checklist leg + the published summary — the real tree, end to end.
// ---------------------------------------------------------------------------

describe('M190 — store compliance checklist and the published summary', () => {
  it('every store-policy row computes green on the real tree (store listings compliant)', () => {
    const report = runPrivacyReview({ root: REPO_ROOT })
    expect(report.passed).toBe(true)
    expect(report.checklist.length).toBeGreaterThanOrEqual(7)
    for (const row of report.checklist) {
      expect(row.verdict, row.id).toBe('pass')
      expect(row.stores).toContain('Chrome Web Store')
    }
    expect(report.stores).toContain('Edge Add-ons')
    expect(report.stores).toContain('Firefox Add-ons (AMO)')
  })

  it('the listing copy and the manifest agree (single purpose, version)', () => {
    const report = runPrivacyReview({ root: REPO_ROOT })
    const row = report.checklist.find((r) => r.id === 'single-purpose-description')
    expect(row?.verdict).toBe('pass')
    const version = report.checklist.find((r) => r.id === 'version-consistency')
    expect(version?.verdict).toBe('pass')
  })

  it('the review summary is published and byte-identical to the renderer output', () => {
    const report = runPrivacyReview({ root: REPO_ROOT })
    const committed = fs.readFileSync(path.join(REPO_ROOT, REPORT_PATH), 'utf8')
    expect(committed).toBe(renderPrivacyReviewMarkdown(report))
    expect(committed).toContain('Independent privacy review')
    expect(committed).toContain('Not run')
  })

  it('a failing fixture renders a failing report (fail-closed, not narrated)', () => {
    const root = buildFixture({
      registry: justificationsFor(FIXTURE_MANIFEST).filter((r) => r.permission !== 'alarms'),
    })
    try {
      const report = runPrivacyReview({ root, channels: FIXTURE_CHANNELS })
      expect(report.passed).toBe(false)
      const rendered = renderPrivacyReviewMarkdown(report)
      expect(rendered).toContain('unjustified-permission')
    } finally {
      cleanup(root)
    }
  })

  it('the review CLI exits 1 when a leg fails and 0 when green', () => {
    const cli = path.join(REPO_ROOT, 'scripts/privacy-review.ts')
    const green = spawnSync('node', [cli], { cwd: REPO_ROOT, encoding: 'utf8' })
    expect(green.status).toBe(0)
    // The CLI is fail-closed by contract (the same contract as ga:gate):
    // a broken registry tree must exit non-zero. The CLI takes --root so
    // it can review a fixture tree without copying its imports.
    const root = buildFixture({
      registry: justificationsFor(FIXTURE_MANIFEST).filter((r) => r.permission !== 'alarms'),
    })
    try {
      const red = spawnSync('node', [cli, '--root', root], { cwd: REPO_ROOT, encoding: 'utf8' })
      expect(red.status).toBe(1)
    } finally {
      cleanup(root)
    }
  })
})
