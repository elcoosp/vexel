/**
 * M190 example — the independent privacy review harness without a
 * reviewer contract: permission justifications, egress channels,
 * inventory verification and the store checklist, all measured over the
 * REAL repo tree, headless.
 *
 * Walks the four seams the milestone added (NO network, NO clock — the
 * reviewed date rides the registry):
 * 1. the permissions leg — every token in the shipped manifest
 *    (packages/extension/public/manifest.json) justified, evidenced and
 *    minimization-checked against
 *    docs/privacy/permission-justifications.yml,
 * 2. the egress leg — the call-shaped scan over comment-stripped
 *    sources: content scripts never fetch, every fetching module maps
 *    to a named channel the inventory's egress section lists,
 * 3. the inventory leg — PRIVACY.md / store-listing.yml generated
 *    regions byte-identical to the REAL M20 renderer seams, the public
 *    data-flow diagram present,
 * 4. the checklist — each store-policy row (Chrome Web Store / Edge
 *    Add-ons / Firefox Add-ons) computed from the measured legs, and
 *    the deterministic summary renderer the CLI commits at
 *    docs/audits/privacy-review-report.md.
 *
 * Run: node examples/privacy-review.mts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewPermissions } from '../packages/testkit/src/privacy-review/permissions.ts'
import {
  EXTENSION_EGRESS_CHANNELS,
  LOCAL_HOST_EGRESS_CHANNELS,
  renderPrivacyReviewMarkdown,
  runPrivacyReview,
  verifyInventoryDocs,
} from '../packages/testkit/src/privacy-review/review.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 1. The permissions leg — the shipped manifest against the registry.
const permissions = reviewPermissions(ROOT)
console.log('1. Permission justifications (the shipped manifest):')
console.log(
  `   ${permissions.covered.length} tokens covered, ${permissions.findings.length} findings — ${permissions.passed ? 'no unjustified permission remains' : 'FAIL'}`
)
for (const token of permissions.covered) {
  console.log(`   · ${token}`)
}
console.log(
  `   manifest v${permissions.manifestVersion} reviewed ${permissions.registryReviewedAt} (sha256 ${permissions.manifestSha256.slice(0, 12)}…)`
)

// 2. The egress leg — the channel ledgers over the real sources.
const channels = [...EXTENSION_EGRESS_CHANNELS, ...LOCAL_HOST_EGRESS_CHANNELS]
console.log('\n2. Egress channels (every fetching module maps to one):')
for (const channel of channels) {
  console.log(`   · [${channel.surface}] ${channel.file} → "${channel.token}"`)
}

// 3. The inventory leg — the REAL M20 renderer re-measured over the docs.
const inventory = verifyInventoryDocs(ROOT)
console.log('\n3. Inventory verification (the M20 seams):')
console.log(
  `   PRIVACY.md region match: ${inventory.privacyDocMatch}; store-listing match: ${inventory.storeListingMatch}; egress rows: ${inventory.egressRowCount}; data-flow diagram: ${inventory.dataFlowDiagram}`
)

// 4. The checklist + the deterministic summary.
const report = runPrivacyReview({ root: ROOT })
console.log('\n4. Store compliance checklist:')
for (const row of report.checklist) {
  console.log(`   ${row.verdict === 'pass' ? '✓' : '✗'} ${row.id} — ${row.area}`)
}
console.log(`   stores: ${report.stores.join(' / ')}`)
console.log(
  '\n5. Summary (deterministic — node scripts/privacy-review.ts --write-docs commits it):'
)
console.log(renderPrivacyReviewMarkdown(report).split('\n')[2]!.replace('> ', ''))
if (!report.passed) {
  console.error('   the review legs FAILED on this tree')
  process.exit(1)
}
