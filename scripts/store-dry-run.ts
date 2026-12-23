/**
 * M12 (milestones/M12.md) — the store submission dry-run CLI.
 *
 * M12.md scope line pinned (quoted verbatim):
 *   "Store submission dry-run (`pnpm store:dry-run`) on Chrome, Edge, Firefox."
 *
 * Thin wrapper over `@vexel/testkit`'s runStoreDryRun (the legs are unit
 * tested there, including the REAL pinned extship and addons-linter
 * binaries). This CLI prints one verdict row per leg and exits:
 * - 0 — every leg passed (a blocked-credential row under
 *   `--allow-missing-credentials` still exits 0, mirroring the CI notice);
 * - 1 — a leg failed, or the credential set is incomplete on the default
 *   fail-closed release-day path (E_STORE_CREDENTIALS).
 *
 * Flags:
 * - `--skip-zip` — validate the existing release/ archives (store:validate);
 * - `--allow-missing-credentials` — CI mode: report the Chrome extship leg
 *   as blocked-credential instead of failing closed (the
 *   store:dry-run:ci script; release.yml wires the secrets when set).
 *
 * Run: pnpm store:dry-run | pnpm store:dry-run:ci | pnpm store:validate
 */
import path from 'node:path'
import {
  runStoreDryRun,
  StoreCredentialError,
  type StoreDryRunReport,
} from '../packages/testkit/src/supply-chain/store-dry-run.ts'

const ROOT = process.cwd()
const SKIP_ZIP = process.argv.includes('--skip-zip')
const ALLOW_MISSING_CREDENTIALS = process.argv.includes('--allow-missing-credentials')

if (SKIP_ZIP) {
  console.log(
    'store:dry-run: validating the existing release/ archives (no rebuild — the store:validate shape)'
  )
}

const printReport = (report: StoreDryRunReport): void => {
  for (const verdict of report.verdicts) {
    const mark =
      verdict.status === 'pass' ? '✓' : verdict.status === 'blocked-credential' ? '⊘' : '✗'
    console.log(
      `${mark} ${verdict.store.padEnd(8)} ${verdict.leg.padEnd(24)} ${verdict.status}: ${verdict.detail}`
    )
  }
  if (report.blockedCredentials) {
    console.log(
      '::notice::store dry-run skipped the Chrome submission leg — extship credentials not configured ' +
        '(set CHROME_WEB_STORE_ACCESS_TOKEN, EXTSHIP_CHROME_PUBLISHER_ID, EXTSHIP_CHROME_ITEM_ID)'
    )
  }
}

try {
  const report = await runStoreDryRun({
    root: ROOT,
    releaseDir: path.join(ROOT, 'release'),
    allowMissingCredentials: ALLOW_MISSING_CREDENTIALS,
  })
  printReport(report)
  process.exit(report.ok ? 0 : 1)
} catch (err: unknown) {
  if (err instanceof StoreCredentialError) {
    for (const verdict of err.verdicts) {
      const mark =
        verdict.status === 'pass' ? '✓' : verdict.status === 'blocked-credential' ? '⊘' : '✗'
      console.log(
        `${mark} ${verdict.store.padEnd(8)} ${verdict.leg.padEnd(24)} ${verdict.status}: ${verdict.detail}`
      )
    }
    console.error(err.message)
    process.exit(1)
  }
  throw err
}
