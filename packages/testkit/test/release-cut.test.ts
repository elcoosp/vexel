/**
 * M12 (milestones/M12.md) — docs-match for the release-cut documents.
 *
 * ROADMAP §4.1 rule 5: "Update the docs in the same PR as code: docs are
 * checked against code by tests (docs-match-code)." The two committed
 * release-cut pages are pinned against the LIVE builders here:
 * - docs/releases/v0.4.0-notes.md — re-rendered byte-for-byte from the
 *   changeset tree + the M0 ledger ("Generate release notes from
 *   changesets and the M0 ledger");
 * - docs/architecture.md — re-rendered from the live package manifests,
 *   the M2 catalog, the M6 feature registry, the adapter roster and the
 *   M3 storage namespaces ("Publish the first public architecture
 *   overview").
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildReleaseNotes, parseLedger, parsePhases } from '../src/release-cut/release-notes.ts'
import { buildArchitectureDoc } from '../src/release-cut/architecture-doc.ts'
import { CATALOG } from '../../protocol/src/catalog.ts'
import { VEXEL_FEATURES } from '../../extension/src/features/registry.ts'

const ROOT = new URL('../../..', import.meta.url).pathname

const committed = (rel: string): string => readFileSync(ROOT + rel, 'utf8')

describe('M12 docs-match: the release-cut documents render byte-for-byte', () => {
  it('release notes match the changeset tree + M0 ledger render', () => {
    expect(committed('docs/releases/v0.4.0-notes.md')).toBe(buildReleaseNotes())
  })

  it('architecture overview matches the live-module render', () => {
    expect(committed('docs/architecture.md')).toBe(buildArchitectureDoc())
  })

  it("the ledger stats the notes cite are the ledger's own numbers", () => {
    const ledger = parseLedger(committed('docs/audits/m0-ledger.md'))
    // ROADMAP §2: the audit found 75 defects — the ledger holds every row.
    expect(ledger.total).toBe(75)
    expect(ledger.fixed).toBeGreaterThan(ledger.total / 2)
    // M198 closed every stale partial (the M0.5/M0.6 rows carry their
    // citations); the remaining deferrals are the out-of-scope S3 rows.
    expect(ledger.partial).toBe(0)
    expect(ledger.deferred).toBeGreaterThan(0)
    expect(ledger.open).toBe(0)
    // The four S0 criticals are all fixed (M0 exit criterion).
    expect(ledger.bySeverity.S0).toBe(4)
  })

  it('the phase map covers every ROADMAP phase span', () => {
    const spans = parsePhases(committed('ROADMAP.md'))
    expect(spans.map((s) => s.phase)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6'])
    // P1 starts at M1; P6 ends at M200 (the ROADMAP §5 headers).
    expect(spans[0]).toMatchObject({ from: 1, to: 28 })
    expect(spans.at(-1)).toMatchObject({ from: 177, to: 200 })
  })

  it('the architecture numbers are the live registry/catalog numbers', () => {
    const doc = committed('docs/architecture.md')
    expect(doc).toContain(`${String(Object.keys(CATALOG).length)} catalog`)
    expect(doc).toContain(`${String(VEXEL_FEATURES.length)} registered`)
  })
})
