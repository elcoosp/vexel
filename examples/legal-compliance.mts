/**
 * M191 example — the legal & compliance gate without a lawyer in the
 * room: the license inventory, the generated notices, the artifact
 * seams, the per-site ToS reviews and the measured crypto inventory,
 * all over the REAL repo tree, headless.
 *
 * Walks the seams the milestone added (NO network beyond the pnpm
 * inventory this example SKIPS — it reads the committed notices stamp
 * instead; NO clock — the review dates ride the registries):
 * 1. the inventory + notices legs — the committed THIRD-PARTY-NOTICES.md
 *    and its extension public/ copy byte-checked against the render of
 *    the inventory the file itself stamps,
 * 2. the artifact seam — SOURCE_ROOT_FILES (the AMO source archive
 *    manifest) and the vite public/ copy the store zips assemble from,
 * 3. the ToS leg — the registry (docs/security/tos-reviews.yml) ↔ the
 *    per-site docs ↔ the REAL ADAPTER_IDS runtime vocabulary, three-way
 *    fail-closed, with the counsel sign-offs reported external-pending,
 * 4. the trademark + DCO legs — the published policies, assets and the
 *    governance cross-link,
 * 5. the export leg — the crypto inventory MEASURED from the sources
 *    and byte-compared against the review doc's generated region.
 *
 * Run: node examples/legal-compliance.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ADAPTER_IDS } from '../packages/extension/src/adapters/types.ts'
import {
  NOTICES_FILE_NAME,
  runLegalCompliance,
  verifyArtifactSeams,
  verifyDcoPolicy,
  verifyExportCompliance,
  verifyTosReviews,
  verifyTrademarkPolicy,
} from '../packages/testkit/src/legal/compliance.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 1. The committed notices stamp — the offline stand-in for the pnpm
// inventory (the CLI gate always runs the real `pnpm -r licenses`).
const notices = fs.readFileSync(path.join(ROOT, NOTICES_FILE_NAME), 'utf8')
const stamp = notices.match(/- Packages inventoried: (\d+)/)?.[1]
const expressions = notices.match(/- License expressions: (\d+)/)?.[1]
console.log('1. Third-party notices (committed stamp):')
console.log(
  `   ${NOTICES_FILE_NAME}: ${String(stamp)} packages across ${String(expressions)} license expressions`
)

// 2. The artifact seams the store zips and the AMO source archive ride.
const artifacts = verifyArtifactSeams(ROOT)
console.log('\n2. Artifact seams:')
console.log(
  `   SOURCE_ROOT_FILES carries the notices + the vite public/ copy exists — ${artifacts.status}`
)

// 3. The ToS reviews: registry ↔ docs ↔ the runtime adapter vocabulary.
const tos = verifyTosReviews(ROOT, ADAPTER_IDS)
console.log('\n3. Per-site ToS reviews (the REAL adapter registry):')
console.log(`   ${ADAPTER_IDS.length} adapters reviewed — ${tos.status}`)
for (const finding of tos.findings) console.log(`   ✗ ${finding.code}: ${finding.message}`)

// 4. The trademark + DCO legs.
const trademark = verifyTrademarkPolicy(ROOT)
const dco = verifyDcoPolicy(ROOT)
console.log('\n4. Policies:')
console.log(
  `   trademark policy: ${trademark.status} (${trademark.externalPending.length} external-pending); DCO: ${dco.status}`
)

// 5. The measured crypto inventory vs the review doc.
const exportLeg = verifyExportCompliance(ROOT)
console.log('\n5. Export compliance (measured crypto inventory):')
console.log(`   ${exportLeg.measured.length} files name crypto — export leg ${exportLeg.status}`)

// The full review + the deterministic summary the CLI commits.
const report = runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
console.log('\n6. Acceptance checklist (deterministic — pnpm legal:gate --write-docs commits it):')
for (const row of report.checklist) {
  console.log(
    `   ${row.verdict === 'pass' ? '✓' : row.verdict === 'fail' ? '✗' : '·'} ${row.criterion}`
  )
}
console.log(`   external-pending (human-gated, never simulated): ${report.externalPending.length}`)
if (!report.passed) {
  console.error('   the compliance legs FAILED on this tree')
  process.exit(1)
}
