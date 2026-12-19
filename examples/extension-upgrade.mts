/**
 * M12 example — the extension-storage upgrade matrix without a browser.
 *
 * Drives the M12 harness the release cut consumes: the historical v0.3.x
 * fixture profiles (v0.3.0 as released, v0.3.2 after the M0.2 hardening,
 * plus the corrupt-profile contract), the real `createVexelStores` wiring
 * every extension context boots through, and the typed verdict per
 * (profile, domain) — including the two documented losses (the M20
 * plaintext-cache discard and the SEC-10 page-origin recents).
 *
 * Run: node examples/extension-upgrade.mts
 */
import {
  EXTENSION_UPGRADE_DOMAINS,
  EXTENSION_UPGRADE_PROFILES,
  runExtensionUpgradeMatrix,
  type UpgradeVerdict,
} from '../packages/testkit/src/extension-upgrade/upgrade-matrix.ts'

// ---------------------------------------------------------------------------
// 1. The fixtures — one profile per released v0.3.x era.
// ---------------------------------------------------------------------------

console.log('== the released eras (M12 fixture profiles) ==')
for (const profile of EXTENSION_UPGRADE_PROFILES) {
  console.log(`  ${profile.id.padEnd(15)} ${profile.label}`)
}

// ---------------------------------------------------------------------------
// 2. The matrix — every profile through the real storage wiring.
// ---------------------------------------------------------------------------

console.log('\n== the upgrade matrix (verdicts) ==')
const report = await runExtensionUpgradeMatrix()
const kindOf = (verdict: UpgradeVerdict): string => {
  switch (verdict.kind) {
    case 'ok':
      return `ok (${JSON.stringify(verdict.value).slice(0, 42)})`
    case 'discarded-by-policy':
      return `discarded-by-policy (${String(verdict.droppedEntries)} plaintext entries → M20 envelope)`
    case 'page-origin-unreachable':
      return `page-origin-unreachable (${verdict.keys.join(', ')})`
    case 'schema-mismatch':
      return 'schema-mismatch (typed refusal)'
    case 'error':
      return `error: ${verdict.message}`
  }
}

for (const profile of EXTENSION_UPGRADE_PROFILES) {
  console.log(`\n  ${profile.id}:`)
  for (const domain of EXTENSION_UPGRADE_DOMAINS) {
    const row = report.rows.find((r) => r.profile === profile.id && r.domain === domain)
    if (!row) throw new Error(`matrix row missing: ${profile.id}/${domain}`)
    console.log(`    ${domain.padEnd(24)} ${kindOf(row.verdict)}`)
  }
}

// ---------------------------------------------------------------------------
// 3. The two documented losses, quoted — never silent data loss.
// ---------------------------------------------------------------------------

const cacheRow = report.rows.find((r) => r.profile === 'v0.3.2' && r.domain === 'cache.threadCache')
const recentsRow = report.rows.find(
  (r) => r.profile === 'v0.3.0' && r.domain === 'recents.recentFiles'
)
if (
  cacheRow?.verdict.kind !== 'discarded-by-policy' ||
  recentsRow?.verdict.kind !== 'page-origin-unreachable'
) {
  throw new Error('the documented-loss verdicts regressed — the matrix must stay honest')
}
console.log('\n== the documented losses ==')
console.log('  cache     : ' + cacheRow.verdict.policy)
console.log('  recents   : ' + recentsRow.verdict.policy)

console.log(
  `\n  rows: ${String(report.rows.length)}, crashed: ${String(report.failed)} — ` +
    '"Upgrade tests green for all supported prior versions."'
)
