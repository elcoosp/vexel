/**
 * M12 (milestones/M12.md) — the store submission CLI (the publish half).
 *
 * extship 0.1.2 is Chrome-Web-Store-only and exposes SUBCOMMANDS
 * (`chrome publish …`); the pre-release `--target chrome|edge|firefox`
 * shapes fail on release day with unknown-flag errors — the drift the
 * release.yml store-dry-run job reports in its comment. This CLI is the
 * honest replacement:
 * - `chrome` — the real extship publish leg, argv assembled by
 *   `extshipPublishArgs` (pinned, unit-tested), credentials required
 *   (fail closed, E_STORE_CREDENTIALS).
 * - `edge` / `firefox` — no official submission CLI exists (Edge Partner
 *   Center and AMO are manual/console paths), so these legs FAIL CLOSED
 *   with the exact manual steps instead of pretending to submit.
 * - `all` — chrome, then the two manual rows.
 *
 * Run: pnpm store:sync[:chrome|:edge|:firefox]  (after pnpm zip:store)
 * The dry-run twin: pnpm store:dry-run (scripts/store-dry-run.ts).
 */
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  CREDENTIAL_ENV_VARS,
  extshipPublishArgs,
  STORE_ZIP_CHROME,
  STORE_ZIP_FIREFOX,
} from '../packages/testkit/src/supply-chain/store-dry-run.ts'

const ROOT = process.cwd()
const TARGET = process.argv[2] ?? 'all'

const missing = CREDENTIAL_ENV_VARS.filter((name) => !process.env[name])

if (TARGET !== 'chrome' && TARGET !== 'edge' && TARGET !== 'firefox' && TARGET !== 'all') {
  console.error(`store-sync: unknown target "${TARGET}" — use chrome | edge | firefox | all`)
  process.exit(1)
}

let failures = 0

const publishChrome = async (): Promise<void> => {
  if (missing.length > 0) {
    console.error(
      `✗ chrome publish: E_STORE_CREDENTIALS — set ${missing.join(', ')} (extship reads the token from the environment only)`
    )
    failures += 1
    return
  }
  const argv = extshipPublishArgs({
    publisherId: process.env.EXTSHIP_CHROME_PUBLISHER_ID ?? '',
    itemId: process.env.EXTSHIP_CHROME_ITEM_ID ?? '',
    zipPath: path.join('release', STORE_ZIP_CHROME),
    publishType: process.argv.includes('--staged') ? 'staged' : 'default',
  })
  console.log(`→ extship ${argv.join(' ')}`)
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'extship', 'dist', 'bin.mjs'), ...argv],
    {
      cwd: ROOT,
      env: process.env,
      stdio: 'inherit',
    }
  )
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
  if (code !== 0) {
    console.error(`✗ chrome publish: extship exited ${String(code)}`)
    failures += 1
  } else {
    console.log('✓ chrome publish accepted by the Chrome Web Store API')
  }
}

const manualPath = (store: 'edge' | 'firefox'): void => {
  failures += 1
  if (store === 'edge') {
    console.error(
      '✗ edge: no official submission CLI — upload release/' +
        STORE_ZIP_CHROME +
        ' plus docs/assets/store-icon-300x300.png at Edge Partner Center ' +
        '(https://partner.microsoft.com/dashboard/microsoftedge); see docs/releases/v0.4.0-release-checks.md §3'
    )
  } else {
    console.error(
      '✗ firefox: no official submission CLI pinned — validate with pnpm store:validate, then upload release/' +
        STORE_ZIP_FIREFOX +
        ' at addons.mozilla.org (the AMO API path needs AMO JWT credentials: ROADMAP §4.1.7); ' +
        'see docs/releases/v0.4.0-release-checks.md §3'
    )
  }
}

if (TARGET === 'chrome' || TARGET === 'all') await publishChrome()
if (TARGET === 'edge' || TARGET === 'all') manualPath('edge')
if (TARGET === 'firefox' || TARGET === 'all') manualPath('firefox')

process.exit(failures === 0 ? 0 : 1)
