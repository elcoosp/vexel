/**
 * browser-family — the M153 chromium-family install channels.
 *
 * ROADMAP.md §14 pins the milestone: "[M153] Chromium family QA: Edge,
 * Brave, Arc, Opera, Vivaldi — QA, M, Depends on M151."
 *
 * milestones/M153.md scope pinned here (quoted verbatim):
 *   - "Test matrix with each browser's latest and managed configurations."
 *   - "Parity checks automated where possible."
 * milestones/M153.md acceptance criterion pinned here (quoted verbatim):
 *   - "Install docs per browser."
 *
 * The agent-automatable core is the install-channel seam: which shipped
 * package each family browser consumes and from which store. The five
 * family browsers are all Chromium — they run the MV3 package verbatim
 * (same service worker, same manifest), so the derivation vocabulary is
 * NOT widened per family; instead every family browser maps to one of the
 * shipped artifacts (`vexel-extension-store.zip` for the Chromium
 * package, `vexel-extension-firefox.zip` for AMO). Edge Add-ons and Opera
 * Add-ons are the two family stores with their own submission flow;
 * Brave, Arc and Vivaldi install from the Chrome Web Store.
 *
 * Fail-closed discipline (the buildParityMatrix pattern): a family
 * browser missing from the table, a duplicate row, or a channel naming an
 * unknown artifact throws — a new Chromium fork must be added explicitly,
 * never silently covered. The rendered table is pinned line-wise against
 * docs/chromium-family.md (docs-match-code). The per-browser QA matrix
 * rows and the store submissions stay maintainer actions (the M153
 * protocol's stop-and-ask list: store-listing text).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  CHROMIUM_FAMILY_STORE_TARGETS,
  FAMILY_INSTALL_CHANNELS,
  SHIPPED_PACKAGES,
  buildFamilyInstallChannels,
  renderFamilyInstallChannels,
  type FamilyInstallChannel,
} from '../src/browser-family.ts'
import { BROWSER_TARGETS } from '../src/browser-parity.ts'

describe('M153 — the family store-target vocabulary', () => {
  it('names exactly the five browsers the milestone lists', () => {
    // ROADMAP §14: "Chromium family QA: Edge, Brave, Arc, Opera, Vivaldi".
    expect([...CHROMIUM_FAMILY_STORE_TARGETS]).toEqual(['edge', 'opera', 'brave', 'arc', 'vivaldi'])
  })

  it('carries the two shipped package artifacts', () => {
    expect([...SHIPPED_PACKAGES]).toEqual([
      'vexel-extension-store.zip',
      'vexel-extension-firefox.zip',
    ])
  })

  it('keeps the package-less family browsers out of the derivation vocabulary', () => {
    // Family browsers consume the shipped packages verbatim. Edge is the
    // one family browser that is ALSO a store package target (Edge
    // Add-ons, verbatim derivation); opera/brave/arc/vivaldi get no
    // derivation target — the fail-closed refusal covers them.
    for (const family of ['opera', 'brave', 'arc', 'vivaldi'] as const) {
      expect((BROWSER_TARGETS as readonly string[]).includes(family), family).toBe(false)
    }
    expect(BROWSER_TARGETS.includes('edge')).toBe(true)
  })
})

describe('M153 — buildFamilyInstallChannels (fail-closed coverage)', () => {
  it('validates the shipped table: every family browser exactly once', () => {
    const rows = buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)
    const browsers = rows.map((r) => r.browser)
    expect([...new Set(browsers)].sort()).toEqual([...CHROMIUM_FAMILY_STORE_TARGETS].sort())
    for (const row of rows) {
      expect(row.notes.length, row.browser).toBeGreaterThan(0)
    }
  })

  it('maps Edge and Opera to their own stores and the rest to the Chrome Web Store', () => {
    const byBrowser = new Map(
      buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS).map((r) => [r.browser, r])
    )
    expect(byBrowser.get('edge')?.store).toBe('Microsoft Edge Add-ons')
    expect(byBrowser.get('opera')?.store).toBe('Opera Add-ons')
    for (const cws of ['brave', 'arc', 'vivaldi'] as const) {
      expect(byBrowser.get(cws)?.store, cws).toBe('Chrome Web Store')
    }
  })

  it('routes every family browser to a shipped package artifact', () => {
    for (const row of buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)) {
      expect(SHIPPED_PACKAGES).toContain(row.packageArtifact)
    }
  })

  it('refuses a channel naming an unknown artifact (fail-closed)', () => {
    const broken = [
      {
        browser: 'edge',
        store: 'Microsoft Edge Add-ons',
        packageArtifact: 'vexel-extension-edge.zip',
        notes: 'not an artifact the build emits',
      },
    ] as unknown as FamilyInstallChannel[]
    expect(() => buildFamilyInstallChannels(broken)).toThrow(/vexel-extension-edge\.zip/)
  })

  it('refuses a table that drops a family browser (a fork must be added explicitly)', () => {
    const missingVivaldi = FAMILY_INSTALL_CHANNELS.filter((c) => c.browser !== 'vivaldi')
    expect(() => buildFamilyInstallChannels(missingVivaldi)).toThrow(/vivaldi/)
  })

  it('refuses a duplicate row for the same browser', () => {
    const duplicated: FamilyInstallChannel[] = [
      ...FAMILY_INSTALL_CHANNELS,
      { ...FAMILY_INSTALL_CHANNELS[0] },
    ]
    expect(() => buildFamilyInstallChannels(duplicated)).toThrow(/edge/)
  })

  it('refuses an unknown browser name (not in the family vocabulary)', () => {
    const stranger: FamilyInstallChannel[] = [
      ...FAMILY_INSTALL_CHANNELS,
      {
        browser: 'newchromiumfork' as never,
        store: 'somewhere',
        packageArtifact: 'vexel-extension-store.zip',
        notes: 'must join the vocabulary first',
      },
    ]
    expect(() => buildFamilyInstallChannels(stranger)).toThrow(/newchromiumfork/)
  })
})

describe('M153 — renderFamilyInstallChannels (docs-match-code)', () => {
  it('renders the markdown table docs/chromium-family.md pins line-wise', () => {
    const rows = buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)
    const md = renderFamilyInstallChannels(rows)
    expect(md.split('\n')[0]).toBe('| Browser | Install channel | Package | Notes |')
    for (const row of rows) {
      expect(md).toContain(row.browser)
      expect(md).toContain(row.store)
      expect(md).toContain(row.packageArtifact)
    }
    // M26: repo-root artifact, absent in the package-scoped Stryker sandbox.
    if (process.cwd().includes('.stryker-tmp')) return
    const docsPath = resolve(import.meta.dirname, '../../../docs/chromium-family.md')
    const docs = readFileSync(docsPath, 'utf8')
    for (const line of md.split('\n')) {
      expect(docs).toContain(line)
    }
  })
})
