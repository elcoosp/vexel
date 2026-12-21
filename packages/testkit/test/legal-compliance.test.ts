/**
 * M191 (milestones/M191.md) — the legal & compliance review, fail-closed.
 *
 * Scope pinned (quoted verbatim):
 * - "Automated license inventory and notices file."
 * - "Trademark and branding policy."
 * - "ToS review documents per site with sign-off."
 * - "Contributor license/DCO policy."
 * - "Export compliance review."
 * Acceptance criteria: "No incompatible licenses present.", "Notices
 * included in every artifact.", "ToS reviews current."
 *
 * The harness mirrors the M190 privacy-review shape: pure verdicts over
 * injected data, real-tree legs over the repo the gate runs on, and
 * fail-closed synthetic fixtures in BOTH drift directions. The adapter
 * vocabulary arrives from the REAL registry (packages/extension/src/
 * adapters/types.ts — the same `ADAPTER_IDS` the runtime dispatches on),
 * so a newly registered site without a ToS review fails here before it
 * can ship.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DIST_TARGETS, planCompanionDist, type DistPlanInput } from '@vexel/core'
import { ADAPTER_IDS } from '../../extension/src/adapters/types.ts'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
  SOURCE_ROOT_FILES,
} from '../src/supply-chain/store-zips.ts'
import {
  CRYPTO_REGION_BEGIN,
  CRYPTO_REGION_END,
  inventoryVerdict,
  NOTICES_FILE_NAME,
  NOTICES_SCHEMA,
  parsePnpmLicensesJson,
  parseTosRegistryYaml,
  renderCryptoInventory,
  renderLegalComplianceMarkdown,
  renderThirdPartyNotices,
  runLegalCompliance,
  verifyDcoPolicy,
  verifyExportCompliance,
  verifyNoticesFreshness,
  verifyTosReviews,
  verifyTrademarkPolicy,
  type TosReviewRow,
} from '../src/legal/compliance.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** The six license groups the real workspace resolves to (all on the M22 allowlist). */
const REAL_GROUP_LICENSES = ['Apache-2.0', 'BSD-3-Clause', 'CC-BY-4.0', 'ISC', 'MIT', 'Unlicense']

function entriesFixture(): { name: string; version: string; license: string }[] {
  return [
    { name: 'alpha', version: '1.0.0', license: 'MIT' },
    { name: 'beta', version: '2.3.4', license: 'Apache-2.0 OR MIT' },
    { name: 'gamma', version: '0.9.0', license: 'CC-BY-4.0' },
  ]
}

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-legal-'))
}

/** The M96 review-table shape the per-site docs follow (the parseable copy). */
function tosDocBody(site: string, adapterDir: string): string {
  return [
    '# ToS review — ' + site,
    '',
    '| Field | Value |',
    '|---|---|',
    '| Adapter | `packages/extension/src/adapters/' + adapterDir + '/` |',
    '| Reviewed against | the site terms as published at review time (live re-check human-gated) |',
    '| Review date | 2026-12-21 |',
    '| Reviewer | maintainer (pending counsel sign-off) |',
    '| Verdict | CLEARED WITH NOTES |',
    '',
    '## 1. What Vexel does on this site',
    '',
    '- Observation surface: the conversation surface only, through structural anchors.',
    '- Sends performed by Vexel: **none.** The user sends.',
    '',
    '## 5. Sign-off',
    '',
    '- Recorded by: maintainer (pending counsel sign-off)',
    '- Status: recorded, counsel sign-off pending',
  ].join('\n')
}

function tosRegistryYaml(rows: TosReviewRow[]): string {
  return [
    'schema: vexel-tos-reviews@1',
    'reviews:',
    ...rows.map((row) =>
      [
        '  - adapterId: ' + row.adapterId,
        '    site: ' + row.site,
        '    hosts: [' + row.hosts.join(', ') + ']',
        '    reviewDoc: ' + row.reviewDoc,
        '    reviewDate: ' + row.reviewDate,
        '    reviewer: ' + row.reviewer,
        '    verdict: ' + row.verdict,
        '    signOff:',
        '      recordedBy: ' + row.signOff.recordedBy,
        '      status: ' + row.signOff.status,
        '    nextReviewTrigger: ' + row.nextReviewTrigger,
      ].join('\n')
    ),
  ].join('\n')
}

/** A registry covering every adapter id, with a review doc written for each. */
function fullRegistry(): TosReviewRow[] {
  return ADAPTER_IDS.map((id) => ({
    site: id + ' surface',
    adapterId: id,
    hosts: [id + '.example'],
    reviewDoc: 'docs/security/tos-review-' + id + '.md',
    reviewDate: '2026-12-21',
    reviewer: 'maintainer (pending counsel sign-off)',
    verdict: 'cleared-with-notes',
    signOff: { recordedBy: 'maintainer (pending counsel sign-off)', status: 'recorded' },
    nextReviewTrigger: 'a new action class on the adapter',
  }))
}

function writeTosFixture(root: string, rows: TosReviewRow[], opts?: { dropDoc?: string }): void {
  fs.mkdirSync(path.join(root, 'docs/security'), { recursive: true })
  for (const row of rows) {
    if (row.adapterId === opts?.dropDoc) continue
    fs.mkdirSync(path.join(root, 'packages/extension/src/adapters', row.adapterId), {
      recursive: true,
    })
    fs.writeFileSync(path.join(root, row.reviewDoc), tosDocBody(row.site, row.adapterId))
  }
  fs.writeFileSync(path.join(root, 'docs/security/tos-reviews.yml'), tosRegistryYaml(rows))
}

function fixtureArtifacts(): DistPlanInput['artifacts'] {
  return DIST_TARGETS.map((t) => ({
    target: t.id,
    fileName: t.fileName,
    bytes: 64,
    sha256: 'a'.repeat(64),
  }))
}

describe('M191 inventory — "No incompatible licenses present."', () => {
  it('parses the real pnpm licenses JSON shape into entries', () => {
    const raw = JSON.stringify({
      MIT: [
        {
          name: 'alpha',
          versions: ['1.0.0', '1.0.1'],
          license: 'MIT',
          homepage: 'https://example.test/alpha',
        },
      ],
      'Apache-2.0': [{ name: 'beta', versions: ['2.0.0'], license: 'Apache-2.0' }],
    })
    const entries = parsePnpmLicensesJson(raw)
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({ name: 'alpha', version: '1.0.0', license: 'MIT' })
    expect(entries[2]).toMatchObject({ name: 'beta', version: '2.0.0', license: 'Apache-2.0' })
  })

  it('passes the six license groups the real workspace resolves to', () => {
    const entries = REAL_GROUP_LICENSES.map((license, i) => ({
      name: 'pkg-' + String(i),
      version: '1.0.0',
      license,
    }))
    const verdict = inventoryVerdict(entries)
    expect(verdict.ok).toBe(true)
    expect(verdict.offenders).toHaveLength(0)
  })

  it('fails an incompatible license, an unknown license and a missing one (fail-closed)', () => {
    const verdict = inventoryVerdict([
      { name: 'ok', version: '1.0.0', license: 'MIT' },
      { name: 'strong', version: '1.0.0', license: 'GPL-3.0-only' },
      { name: 'mystery', version: '1.0.0', license: 'UNLICENSED' },
      { name: 'blank', version: '1.0.0', license: null },
    ])
    expect(verdict.ok).toBe(false)
    expect(verdict.offenders.map((o) => o.name).sort()).toEqual(['blank', 'mystery', 'strong'])
  })
})

describe('M191 notices — "Automated license inventory and notices file."', () => {
  it('renders a deterministic, sorted, provenance-stamped notices file', () => {
    const a = renderThirdPartyNotices(entriesFixture())
    const b = renderThirdPartyNotices(entriesFixture())
    expect(a).toBe(b)
    expect(a).toContain(NOTICES_SCHEMA)
    expect(a).toContain('# Third-party notices')
    expect(a).toContain('alpha@1.0.0')
    expect(a).toContain('beta@2.3.4')
    expect(a).toContain('gamma@0.9.0')
    expect(a).toContain('Apache-2.0')
    // No wall-clock: the render is a pure function of the inventory.
    expect(a).not.toMatch(/20\d\d-\d\d-\d\dT/)
    expect(a).toContain('generated')
  })

  it('detects notices drift in both directions (stale file, missing copy)', () => {
    const root = tempRoot()
    try {
      const rendered = renderThirdPartyNotices(entriesFixture())
      fs.mkdirSync(path.join(root, 'packages/extension/public'), { recursive: true })
      fs.writeFileSync(path.join(root, NOTICES_FILE_NAME), rendered)
      fs.writeFileSync(path.join(root, 'packages/extension/public', NOTICES_FILE_NAME), rendered)
      expect(verifyNoticesFreshness(root, entriesFixture()).findings).toHaveLength(0)

      // A dependency changes version → the committed file no longer matches.
      fs.writeFileSync(
        path.join(root, NOTICES_FILE_NAME),
        rendered.replace('alpha@1.0.0', 'alpha@1.0.1')
      )
      const stale = verifyNoticesFreshness(root, entriesFixture())
      expect(stale.status).toBe('fail')
      expect(stale.findings.some((f) => f.code === 'notices-stale')).toBe(true)

      // The extension artifact copy went missing.
      fs.writeFileSync(path.join(root, NOTICES_FILE_NAME), rendered)
      fs.rmSync(path.join(root, 'packages/extension/public', NOTICES_FILE_NAME))
      const missingCopy = verifyNoticesFreshness(root, entriesFixture())
      expect(missingCopy.status).toBe('fail')
      expect(missingCopy.findings.some((f) => f.code === 'notices-copy-missing')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('ships the notices in every artifact seam (extension zips, AMO source zip)', () => {
    // SOURCE_ROOT_FILES is the real M22 source-zip manifest: the root notices ride it.
    expect(SOURCE_ROOT_FILES).toContain(NOTICES_FILE_NAME)

    const dist = tempRoot()
    try {
      fs.writeFileSync(
        path.join(dist, 'manifest.json'),
        JSON.stringify({ name: 'vexel', version: '0.3.0', manifest_version: 3 })
      )
      fs.writeFileSync(
        path.join(dist, NOTICES_FILE_NAME),
        renderThirdPartyNotices(entriesFixture())
      )
      for (const zip of [buildChromeZipFromDist(dist), buildFirefoxZipFromDist(dist)]) {
        const decoded = Buffer.from(zip).toString('latin1')
        expect(decoded).toContain(NOTICES_FILE_NAME)
      }
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }

    const repo = tempRoot()
    try {
      for (const name of ['package.json', 'pnpm-lock.yaml', NOTICES_FILE_NAME]) {
        fs.writeFileSync(path.join(repo, name), 'x\n')
      }
      fs.mkdirSync(path.join(repo, 'packages/extension'), { recursive: true })
      fs.writeFileSync(path.join(repo, 'packages/extension/index.js'), 'x\n')
      const sourceZip = buildSourceZipFromRepo(repo)
      const listing = Buffer.from(sourceZip).toString('latin1')
      expect(listing).toContain(NOTICES_FILE_NAME)
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it('carries the notices into the companion dist plan (release tree + npm shim)', () => {
    const withNotices = planCompanionDist({
      version: '0.4.0',
      mode: 'dev',
      artifacts: fixtureArtifacts(),
      notices: renderThirdPartyNotices(entriesFixture()),
    })
    // The plan itself carries the notices bytes (the CLI writes them verbatim).
    expect(withNotices.notices).toContain('alpha@1.0.0')
    // The npm shim package.json publishes the file — the shim's only license surface.
    expect(withNotices.npmShim.files['package.json']).toContain('THIRD-PARTY-NOTICES.md')

    const withoutNotices = planCompanionDist({
      version: '0.4.0',
      mode: 'dev',
      artifacts: fixtureArtifacts(),
    })
    expect(withoutNotices.notices).toBeNull()
    expect(withoutNotices.npmShim.files['package.json']).not.toContain('THIRD-PARTY-NOTICES.md')
  })
})

describe('M191 ToS reviews — "ToS review documents per site with sign-off."', () => {
  it('parses the registry and detects drift in both directions', () => {
    const rows = fullRegistry()
    const parsed = parseTosRegistryYaml(tosRegistryYaml(rows))
    expect(parsed).toHaveLength(ADAPTER_IDS.length)

    const root = tempRoot()
    try {
      writeTosFixture(root, rows)
      expect(verifyTosReviews(root, ADAPTER_IDS).findings).toHaveLength(0)

      // A newly registered adapter without a review row fails (the ratchet direction).
      const added = [...ADAPTER_IDS, 'future-site'] as typeof ADAPTER_IDS
      const missing = verifyTosReviews(root, added)
      expect(missing.status).toBe('fail')
      expect(missing.findings.some((f) => f.code === 'site-without-review')).toBe(true)

      // A registry row citing an adapter that no longer exists fails (the stale direction).
      const dropped = ADAPTER_IDS.filter((id) => id !== 'chatgpt')
      const stale = verifyTosReviews(root, dropped)
      expect(stale.status).toBe('fail')
      expect(stale.findings.some((f) => f.code === 'stale-review-entry')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails a missing review doc, a blocked verdict and keeps counsel sign-off external-pending', () => {
    const rows = fullRegistry()
    const root = tempRoot()
    try {
      writeTosFixture(root, rows, { dropDoc: 'grok' })
      const missingDoc = verifyTosReviews(root, ADAPTER_IDS)
      expect(missingDoc.status).toBe('fail')
      expect(missingDoc.findings.some((f) => f.code === 'review-doc-missing')).toBe(true)

      const blockedRows = rows.map((row) =>
        row.adapterId === 'claude' ? { ...row, verdict: 'blocked' as const } : row
      )
      fs.writeFileSync(
        path.join(root, 'docs/security/tos-reviews.yml'),
        tosRegistryYaml(blockedRows)
      )
      const blocked = verifyTosReviews(root, ADAPTER_IDS)
      expect(blocked.status).toBe('fail')
      expect(blocked.findings.some((f) => f.code === 'tos-blocked')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }

    // Counsel sign-off is human-gated: recorded-but-pending never fails the
    // gate — it is REPORTED as external-pending and never silently passes.
    const clean = tempRoot()
    try {
      writeTosFixture(clean, fullRegistry())
      const verdict = verifyTosReviews(clean, ADAPTER_IDS)
      expect(verdict.status).toBe('pass')
      expect(verdict.externalPending.join(' ')).toMatch(/counsel/)
    } finally {
      fs.rmSync(clean, { recursive: true, force: true })
    }
  })

  it('runs the ToS leg GREEN over the real tree against the REAL adapter registry', () => {
    const leg = runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
    expect(leg.legs.tos.findings).toEqual([])
    expect(leg.legs.tos.status).toBe('pass')
  })
})

describe('M191 trademark, DCO and export legs', () => {
  it('verifies the trademark policy over the real tree (assets, names, external-pending sign-off)', () => {
    const leg = verifyTrademarkPolicy(ROOT)
    expect(leg.findings).toEqual([])
    expect(leg.status).toBe('pass')
    expect(leg.externalPending.join(' ')).toMatch(/maintainer|registration/)
  })

  it('fails the trademark leg on a missing asset or a name mismatch (fixture)', () => {
    const root = tempRoot()
    try {
      fs.mkdirSync(path.join(root, 'docs/legal'), { recursive: true })
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
      fs.writeFileSync(path.join(root, 'docs/logo.png'), 'png')
      fs.mkdirSync(path.join(root, 'packages/extension/public/icons'), { recursive: true })
      for (const size of [16, 32, 48, 128]) {
        fs.writeFileSync(
          path.join(root, 'packages/extension/public/icons/icon-' + size + '.png'),
          'png'
        )
      }
      fs.writeFileSync(
        path.join(root, 'packages/extension/public/manifest.json'),
        JSON.stringify({ name: 'Vexel' })
      )
      fs.writeFileSync(
        path.join(root, 'store-listing.yml'),
        'manifestSync:\n  name: Vexel\nstoreListing:\n  homepageUrl: https://github.com/elcoosp/vexel\n'
      )
      const policy = [
        '# Vexel trademark and branding policy',
        '',
        'Canonical name: Vexel',
        'Registration status: pending-maintainer-signoff',
        '',
        '## Allowed use',
        '',
        '## Prohibited use',
        '',
        '## Attribution and notices',
        '',
        '## Registration status',
        '',
        '## Contact',
      ].join('\n')
      fs.writeFileSync(path.join(root, 'docs/legal/trademark-policy.md'), policy)
      expect(verifyTrademarkPolicy(root).findings).toHaveLength(0)

      // The listing disagrees with the manifest → the brand surface drifted.
      fs.writeFileSync(
        path.join(root, 'store-listing.yml'),
        'manifestSync:\n  name: VexelAI\nstoreListing:\n  homepageUrl: https://github.com/elcoosp/vexel\n'
      )
      const mismatch = verifyTrademarkPolicy(root)
      expect(mismatch.status).toBe('fail')
      expect(mismatch.findings.some((f) => f.code === 'name-mismatch')).toBe(true)

      // The logo asset disappeared.
      fs.writeFileSync(
        path.join(root, 'store-listing.yml'),
        'manifestSync:\n  name: Vexel\nstoreListing:\n  homepageUrl: https://github.com/elcoosp/vexel\n'
      )
      fs.rmSync(path.join(root, 'docs/logo.png'))
      const missingAsset = verifyTrademarkPolicy(root)
      expect(missingAsset.status).toBe('fail')
      expect(missingAsset.findings.some((f) => f.code === 'asset-missing')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('verifies the DCO policy over the real tree and fails on a missing convention (fixture)', () => {
    expect(verifyDcoPolicy(ROOT).status).toBe('pass')

    const root = tempRoot()
    try {
      fs.mkdirSync(path.join(root, 'docs/legal'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'docs/legal/dco.md'),
        '# DCO\n\nSign off with `git commit -s` (Signed-off-by trailer). DCO 1.1 at https://developercertificate.org. No CLA.\n'
      )
      // The governance cross-link is missing → the policy is an island.
      fs.mkdirSync(path.join(root, 'docs/governance'), { recursive: true })
      fs.writeFileSync(path.join(root, 'docs/governance/contribution-ladder.md'), '# Ladder\n')
      const island = verifyDcoPolicy(root)
      expect(island.status).toBe('fail')
      expect(island.findings.some((f) => f.code === 'governance-link-missing')).toBe(true)

      fs.writeFileSync(
        path.join(root, 'docs/governance/contribution-ladder.md'),
        '# Ladder\n\nSign your patches per the [DCO policy](../legal/dco.md).\n'
      )
      expect(verifyDcoPolicy(root).status).toBe('pass')

      // The convention vanished from the policy → fail-closed again.
      fs.writeFileSync(path.join(root, 'docs/legal/dco.md'), '# DCO\n\nJust be nice.\n')
      const noConvention = verifyDcoPolicy(root)
      expect(noConvention.status).toBe('fail')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('measures the crypto inventory and fails when the export doc region drifts (fixture)', () => {
    const root = tempRoot()
    try {
      fs.mkdirSync(path.join(root, 'packages/core/src'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'packages/core/src/vault.ts'),
        "const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt'])\n"
      )
      fs.mkdirSync(path.join(root, 'docs/legal'), { recursive: true })
      const measured = renderCryptoInventory([
        { file: 'packages/core/src/vault.ts', algorithms: ['AES-GCM'] },
      ])
      const doc = [
        '# Export compliance review',
        '',
        'sign-off-status: pending-counsel',
        '',
        CRYPTO_REGION_BEGIN,
        measured,
        CRYPTO_REGION_END,
        '',
        '## Classification',
        '',
        'ECCN assessment recorded; counsel sign-off pending.',
      ].join('\n')
      fs.writeFileSync(path.join(root, 'docs/legal/export-compliance.md'), doc)
      const leg = verifyExportCompliance(root)
      expect(leg.findings).toEqual([])
      expect(leg.status).toBe('pass')
      expect(leg.externalPending.join(' ')).toMatch(/counsel/)

      // New crypto usage without a reviewed row → the region drifts, fail-closed.
      fs.writeFileSync(
        path.join(root, 'packages/core/src/mac.ts'),
        "const mac = await crypto.subtle.sign('HMAC', key, data)\n"
      )
      const drifted = verifyExportCompliance(root)
      expect(drifted.status).toBe('fail')
      expect(drifted.findings.some((f) => f.code === 'crypto-region-stale')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('runs the export and trademark legs GREEN over the real tree', () => {
    expect(verifyExportCompliance(ROOT).status).toBe('pass')
    expect(verifyTrademarkPolicy(ROOT).status).toBe('pass')
  })
})

describe('M191 runLegalCompliance — the full review over the real tree', () => {
  it('passes every leg that runs on the repo and reports the human-gated items honestly', () => {
    const report = runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
    // No entries injected in the unit suite (no pnpm exec): the inventory
    // legs report skip-entries; every real-tree leg must be green.
    expect(report.legs.inventory.status).toBe('skip-entries')
    expect(report.legs.notices.status).toBe('skip-entries')
    for (const leg of ['artifacts', 'tos', 'trademark', 'dco', 'export'] as const) {
      expect(report.legs[leg].status).toBe('pass')
      expect(report.legs[leg].findings).toEqual([])
    }
    expect(report.passed).toBe(true)
    // The human-gated items are REPORTED, never silently passed.
    expect(report.externalPending.length).toBeGreaterThan(0)
  })

  it('renders a deterministic markdown report with the checklist rows', () => {
    const report = runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
    const a = renderLegalComplianceMarkdown(report)
    const b = renderLegalComplianceMarkdown(report)
    expect(a).toBe(b)
    expect(a).toContain('No incompatible licenses present.')
    expect(a).toContain('Notices included in every artifact.')
    expect(a).toContain('ToS reviews current.')
    expect(a).toContain('external-pending')
    expect(a).not.toMatch(/20\d\d-\d\d-\d\dT\d\d:/)
  })
})
