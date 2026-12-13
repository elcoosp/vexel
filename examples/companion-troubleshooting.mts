/**
 * M103 example — companion docs, troubleshooting and guided demos.
 *
 * Walks the seam M103 adds, dependency-free: the troubleshooting decision
 * trees over the doctor's 12-check vocabulary, the "each Doctor failure
 * links to a doc page" contract, the localized top-locale catalogs, the
 * per-OS install/verification sheets generated from the real M67
 * registration derivations, the security-model table generated from the
 * core enforcement tables, and the guided-demo manifest the release
 * workflow re-captures.
 *
 * Run: node examples/companion-troubleshooting.mts
 */
import { DOCTOR_CHECK_IDS } from '../packages/companion/src/doctor.ts'
import {
  COMPANION_DOC_TOP_LOCALES,
  TROUBLESHOOT_TREE,
  localizedCatalogComplete,
  renderTroubleshootingMarkdown,
  troubleshootingLinkForFinding,
} from '../packages/companion/src/troubleshooting.ts'
import { verifyCommandsForOs } from '../packages/companion/src/install/os-docs.ts'
import { renderSecurityModelTable } from '../packages/companion/src/security-doc.ts'
import {
  buildDemoManifest,
  DEMO_FLOWS,
} from '../packages/testkit/src/companion-demos/companion-demos.ts'

// 1. The decision trees — one per doctor check, each with ordered steps.
console.log(
  `decision trees: ${TROUBLESHOOT_TREE.length} nodes over ${DOCTOR_CHECK_IDS.length} doctor checks`
)
for (const node of TROUBLESHOOT_TREE.slice(0, 3)) {
  console.log(`  ${node.id}: "${node.title.en}" — ${node.steps.length} step(s)`)
}

// 2. "Each Doctor failure links to a doc page." — the contract, in code.
const broken = { id: 'registration.manifest', status: 'fail', reason: 'probe', fix: 'install' }
console.log(`\na failing ${broken.id} finding links to: ${troubleshootingLinkForFinding(broken)}`)
console.log(
  `a passing finding links to: ${troubleshootingLinkForFinding({ ...broken, status: 'ok' })}`
)

// 3. Localized top-locale catalogs (symptom titles, per tree node).
for (const locale of COMPANION_DOC_TOP_LOCALES) {
  const verdict = localizedCatalogComplete(locale)
  const title = TROUBLESHOOT_TREE[0]!.title[locale]
  console.log(`  ${locale}: complete=${verdict.complete} — e.g. "${title}"`)
}

// 4. The per-OS verification sheets (copy-paste, derived from the real tables).
console.log('\nper-OS verification (first commands):')
for (const platform of ['linux', 'darwin', 'win32'] as const) {
  const first = verifyCommandsForOs(platform)[0]?.command
  console.log(`  ${platform}: $ ${first}`)
}

// 5. The security-model table — generated from the core enforcement tables.
const table = renderSecurityModelTable()
console.log(`\nsecurity-model table: ${table.length - 2} enforced methods, e.g.`)
console.log('  ' + table[1])

// 6. The guided-demo manifest the release workflow regenerates.
const manifest = buildDemoManifest({ now: Date.UTC(2029, 0, 1, 12, 0, 0) })
console.log(`\ndemos: ${manifest.version} — ${DEMO_FLOWS.length} flows`)
for (const flow of manifest.flows) {
  console.log(`  ${flow.id} → docs/companion/${flow.video}`)
}

// 7. The generated doc — byte-identical to docs/companion/troubleshooting.md.
const doc = renderTroubleshootingMarkdown('en')
console.log(`\nrendered doc: ${doc.split('\n').length} lines (pinned docs-match-code)`)
