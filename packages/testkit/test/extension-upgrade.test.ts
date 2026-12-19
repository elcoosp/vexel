/**
 * M12 (milestones/M12.md) — the extension-storage upgrade matrix.
 *
 * M12.md scope line pinned here (quoted verbatim):
 *   "Run the upgrade matrix: v0.3.0 and v0.3.2 profiles → v0.4.0
 *    (settings, recents, onboarding, thread cache)."
 * M12.md acceptance criterion pinned here (quoted verbatim):
 *   - "Upgrade tests green for all supported prior versions."
 *
 * The harness (src/extension-upgrade/upgrade-matrix.ts) runs the REAL
 * `createVexelStores` wiring — the same factory `boot.ts` and every
 * extension context use — over the historical v0.3.x fixture profiles and
 * reports one typed verdict per (profile, domain). Never throws; failures
 * are rows. The profiles mirror the M104 data-longevity discipline: every
 * released extension era has a fixture, and the matrix must stay green.
 *
 * Era fidelity (from the M0 ledger, `docs/audits/m0-ledger.md`, and the
 * v0.3.0 sources at the plan-import commit):
 * - v0.3.0 wrote locale/onboarding/preview-cache to `chrome.storage.local`
 *   and kept recents + a locale mirror in the PAGE's `localStorage`
 *   (SEC-10) — unreachable from any current extension context.
 * - v0.3.2 (M0.2) moved recents into `chrome.storage.local` (PRIV-02) and
 *   made the preview cache opt-in (SEC-14); its entries were still
 *   plaintext prompt/answer payloads until the M20 sealed envelope.
 * - The M20 migration deliberately DISCARDS plaintext cache payloads
 *   ("privacy at rest beats cache continuity" — namespaces.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  EXTENSION_UPGRADE_DOMAINS,
  EXTENSION_UPGRADE_PROFILES,
  runExtensionUpgradeMatrix,
} from '../src/extension-upgrade/upgrade-matrix.ts'

describe('M12 upgrade matrix ("Run the upgrade matrix: v0.3.0 and v0.3.2 profiles → v0.4.0 (settings, recents, onboarding, thread cache).")', () => {
  it('has one fixture profile per released v0.3.x era, plus the corrupt-profile contract', () => {
    expect(EXTENSION_UPGRADE_PROFILES.map((p) => p.id)).toEqual([
      'v0.3.0',
      'v0.3.2',
      'corrupt-entries',
    ])
  })

  it('covers the four M12 domains (settings, recents, onboarding, thread cache) plus the v0.3.x pairing token', () => {
    expect(EXTENSION_UPGRADE_DOMAINS).toEqual([
      'settings.locale',
      'settings.onboarded',
      'recents.recentFiles',
      'cache.threadCache',
      'secretsRef.bridgeToken',
    ])
  })

  it('preserves the v0.3.2 profile: locale, onboarding state, recents survive the real wiring', async () => {
    const report = await runExtensionUpgradeMatrix()
    const rows = (domain: string, profile: string) =>
      report.rows.filter((r) => r.domain === domain && r.profile === profile)

    // Locale and onboarding ride the legacy raw-string/raw-boolean shapes.
    expect(rows('settings.locale', 'v0.3.2')).toHaveLength(1)
    expect(rows('settings.locale', 'v0.3.2')[0]?.verdict).toEqual({
      kind: 'ok',
      value: 'fr',
    })
    expect(rows('settings.onboarded', 'v0.3.2')[0]?.verdict).toEqual({
      kind: 'ok',
      value: true,
    })

    // Recents moved into chrome.storage.local at v0.3.2 (PRIV-02) — the
    // raw entry array migrates through the real chain, entries preserved.
    const recents = rows('recents.recentFiles', 'v0.3.2')[0]?.verdict
    expect(recents?.kind).toBe('ok')
    if (recents?.kind === 'ok') {
      const entries = recents.value as Array<{ name: string; relPath: string; isDir: boolean }>
      expect(entries).toHaveLength(3)
      expect(entries[0]).toEqual({ name: 'app.ts', relPath: 'src/app.ts', isDir: false })
      expect(entries.at(-1)).toEqual({ name: 'skills', relPath: 'docs/skills', isDir: true })
    }

    // The pairing token is device-local and survives verbatim.
    expect(rows('secretsRef.bridgeToken', 'v0.3.2')[0]?.verdict).toEqual({
      kind: 'ok',
      value: 'a'.repeat(40),
    })
  })

  it('upgrades the v0.3.2 plaintext cache by the M20 policy: discarded, never carried', async () => {
    // namespaces.ts: "The upgrade deliberately DISCARDS them (opt-in cache,
    // never user data — privacy at rest beats cache continuity)".
    const report = await runExtensionUpgradeMatrix()
    const row = report.rows.find((r) => r.profile === 'v0.3.2' && r.domain === 'cache.threadCache')
    expect(row?.verdict.kind).toBe('discarded-by-policy')
    if (row?.verdict.kind === 'discarded-by-policy') {
      expect(row.verdict.droppedEntries).toBe(2)
      expect(row.verdict.value).toEqual({})
      expect(row.verdict.policy).toContain('M20')
    }
  })

  it('upgrades the v0.3.0 profile: chrome.storage state survives; page-origin recents are honestly unreachable', async () => {
    const report = await runExtensionUpgradeMatrix()

    // chrome.storage.local state survives: locale + onboarding + token.
    const locale = report.rows.find((r) => r.profile === 'v0.3.0' && r.domain === 'settings.locale')
    expect(locale?.verdict).toEqual({ kind: 'ok', value: 'de' })
    const onboarded = report.rows.find(
      (r) => r.profile === 'v0.3.0' && r.domain === 'settings.onboarded'
    )
    expect(onboarded?.verdict).toEqual({ kind: 'ok', value: false })

    // SEC-10: the v0.3.0 recents live in the page's localStorage, which no
    // current extension context can read — the honest verdict is the
    // documented unreachable row, not a silent empty.
    const recents = report.rows.find(
      (r) => r.profile === 'v0.3.0' && r.domain === 'recents.recentFiles'
    )
    expect(recents?.verdict.kind).toBe('page-origin-unreachable')
    if (recents?.verdict.kind === 'page-origin-unreachable') {
      expect(recents.verdict.keys).toEqual(['vexel:recent-files', 'vexel:locale'])
      expect(recents.verdict.policy).toContain('SEC-10')
    }

    // The v0.3.0 cache is plaintext too — discarded by the same M20 policy.
    const cache = report.rows.find(
      (r) => r.profile === 'v0.3.0' && r.domain === 'cache.threadCache'
    )
    expect(cache?.verdict.kind).toBe('discarded-by-policy')
  })

  it('keeps the corrupt profile honest: typed refusals, not crashes', async () => {
    const report = await runExtensionUpgradeMatrix()
    const corrupt = report.rows.filter((r) => r.profile === 'corrupt-entries')
    expect(corrupt).toHaveLength(EXTENSION_UPGRADE_DOMAINS.length)

    // Scalars refuse with the typed schema-mismatch (M3: never throws).
    expect(corrupt.find((r) => r.domain === 'settings.locale')?.verdict.kind).toBe(
      'schema-mismatch'
    )
    expect(corrupt.find((r) => r.domain === 'settings.onboarded')?.verdict.kind).toBe(
      'schema-mismatch'
    )
    expect(corrupt.find((r) => r.domain === 'secretsRef.bridgeToken')?.verdict.kind).toBe(
      'schema-mismatch'
    )

    // Containers sanitize to the empty state through the real chain.
    const recents = corrupt.find((r) => r.domain === 'recents.recentFiles')?.verdict
    expect(recents).toEqual({ kind: 'ok', value: [] })
    expect(corrupt.find((r) => r.domain === 'cache.threadCache')?.verdict.kind).toBe(
      'discarded-by-policy'
    )
  })

  it('never throws and reports zero crashed rows ("Upgrade tests green for all supported prior versions.")', async () => {
    const report = await runExtensionUpgradeMatrix()
    expect(report.rows).toHaveLength(
      EXTENSION_UPGRADE_PROFILES.length * EXTENSION_UPGRADE_DOMAINS.length
    )
    expect(report.failed).toBe(0)
    for (const row of report.rows) {
      expect(row.verdict.kind, `${row.profile}:${row.domain}`).not.toBe('error')
    }
  })
})
