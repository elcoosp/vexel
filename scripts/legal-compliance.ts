/**
 * M191 CLI — the legal & compliance gate (`node scripts/legal-compliance.ts`).
 *
 * Runs the REAL M191 harness (packages/testkit/src/legal/compliance.ts)
 * over this tree: the license inventory from the REAL `pnpm -r licenses
 * list --prod --json` output, the notices freshness byte-compare, the
 * artifact seams (extension public/ copy, AMO source manifest, companion
 * dist plan), the three-way ToS reviews against the REAL adapter
 * registry, the trademark policy leg, the DCO leg and the measured
 * crypto-inventory export leg. Exit 0 = every leg green; 1 = any leg
 * failed (fail-closed, the same contract as `ga:gate`, `platform:gate`,
 * `ecosystem:gate`). Human-gated items (counsel sign-off, trademark
 * registration) are REPORTED external-pending — never simulated passes.
 *
 *   --root <dir>      review an alternative tree (the unit suite drives
 *                     fail-closed fixtures through the engine directly)
 *   --skip-network    skip the pnpm licenses run (inventory + freshness
 *                     legs report skip-entries; the other legs still run)
 *   --write-notices   regenerate THIRD-PARTY-NOTICES.md at the root AND
 *                     the extension public/ copy the store zips assemble
 *                     from (byte-identical renders)
 *   --write-docs      regenerate docs/audits/legal-compliance-report.md
 *                     and patch the generated crypto-inventory region
 *                     inside docs/legal/export-compliance.md with the
 *                     current measurement
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  CRYPTO_REGION_BEGIN,
  CRYPTO_REGION_END,
  NOTICES_FILE_NAME,
  measureCryptoUsage,
  parsePnpmLicensesJson,
  renderCryptoInventory,
  renderLegalComplianceMarkdown,
  renderThirdPartyNotices,
  runLegalCompliance,
  type LicenseEntry,
} from '../packages/testkit/src/legal/compliance.ts'
import { ADAPTER_IDS } from '../packages/extension/src/adapters/types.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const rootArg = process.argv.indexOf('--root')
const root = rootArg !== -1 ? path.resolve(process.argv[rootArg + 1]!) : ROOT
const skipNetwork = process.argv.includes('--skip-network')
const writeDocs = process.argv.includes('--write-docs')
const writeNotices = process.argv.includes('--write-notices')

/** The REAL inventory: one pnpm run over every workspace importer. */
function collectEntries(): LicenseEntry[] {
  const raw = execFileSync('pnpm', ['-r', 'licenses', 'list', '--prod', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180000,
  })
  return parsePnpmLicensesJson(raw)
}

/** Patches the generated crypto-inventory region inside the export doc. */
function patchCryptoRegion(rootDir: string): string {
  const docPath = path.join(rootDir, 'docs/legal/export-compliance.md')
  if (!fs.existsSync(docPath)) return 'docs/legal/export-compliance.md missing — nothing patched'
  const doc = fs.readFileSync(docPath, 'utf8')
  const begin = doc.indexOf(CRYPTO_REGION_BEGIN)
  const end = doc.indexOf(CRYPTO_REGION_END)
  if (begin === -1 || end === -1 || end < begin) {
    return 'export-compliance.md lacks the generated region markers — nothing patched'
  }
  const measured = renderCryptoInventory(measureCryptoUsage(rootDir))
  const patched =
    doc.slice(0, begin + CRYPTO_REGION_BEGIN.length) + '\n' + measured + '\n' + doc.slice(end)
  fs.writeFileSync(docPath, patched)
  return 'patched docs/legal/export-compliance.md crypto-inventory region'
}

function main(): number {
  let entries
  if (skipNetwork) {
    console.log('⏭  license inventory: skipped (--skip-network)')
  } else {
    try {
      entries = collectEntries()
      console.log(`✓ license inventory: ${entries.length} prod package(s) collected`)
    } catch (err: unknown) {
      // A failed inventory run fails the gate: a scanner that cannot see
      // the dependency graph must not wave the release through.
      console.error(
        '✗ license inventory: the licenses run failed closed —',
        err instanceof Error ? err.message.split('\n')[0] : String(err)
      )
      return 1
    }
  }
  // The writes run BEFORE the report so the committed report reflects the
  // tree as it stands after regeneration (a stale report is drift too).
  if (writeNotices && root === ROOT) {
    if (entries === undefined) {
      console.error('✗ --write-notices needs the inventory (drop --skip-network)')
      return 1
    }
    const notices = renderThirdPartyNotices(entries)
    fs.writeFileSync(path.join(ROOT, NOTICES_FILE_NAME), notices)
    const publicDir = path.join(ROOT, 'packages/extension/public')
    fs.mkdirSync(publicDir, { recursive: true })
    fs.writeFileSync(path.join(publicDir, NOTICES_FILE_NAME), notices)
    console.log(`wrote ${NOTICES_FILE_NAME} (root + packages/extension/public/ copy)`)
  }
  if (writeDocs && root === ROOT) {
    console.log(patchCryptoRegion(ROOT))
  }
  const report = runLegalCompliance({
    root,
    adapterIds: ADAPTER_IDS,
    ...(entries !== undefined ? { entries } : {}),
  })
  const rendered = renderLegalComplianceMarkdown(report)
  console.log(rendered)
  if (writeDocs && root === ROOT) {
    const doc = path.join(ROOT, 'docs/audits/legal-compliance-report.md')
    fs.mkdirSync(path.dirname(doc), { recursive: true })
    fs.writeFileSync(doc, rendered)
    console.log(`\nwrote ${path.relative(ROOT, doc)}`)
  }
  return report.passed ? 0 : 1
}

process.exit(main())
