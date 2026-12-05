/**
 * M8 — canary CLI (`pnpm canary:check`).
 *
 * Modes:
 * - default: sweep the committed corpus from disk (CI contract gate).
 * - `--base-url <url>`: fetch fixtures over HTTP (the drill / staged drift).
 * - `--live` (VEXEL_CAPTURE_LIVE=1): capture the live AI Mode page first
 *   (see capture.ts), then check the captured fixture against the corpus
 *   sidecars' anchor expectations — the 6-hourly scheduled mode.
 *
 * Exit code: 0 when all contracts pass, 1 otherwise. The report is written
 * to `packages/testkit/.canary-report.json` (gitignored) for the workflow
 * to upload and turn into a single GitHub issue.
 */
import fs from 'node:fs'
import path from 'node:path'
import { runCanary, formatIssueBody } from './canary.ts'

const REPORT_PATH = path.resolve(import.meta.dirname, '..', '.canary-report.json')

function parseArgs(argv: readonly string[]): { baseUrl?: string; live: boolean } {
  let baseUrl: string | undefined
  let live = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--base-url') {
      baseUrl = argv[i + 1]
      i++
    } else if (arg === '--live') {
      live = true
    }
  }
  return { baseUrl, live }
}

async function main(): Promise<void> {
  const { baseUrl, live } = parseArgs(process.argv.slice(2))
  if (live) {
    if (process.env.VEXEL_CAPTURE_LIVE !== '1') {
      console.error('[canary] --live requires VEXEL_CAPTURE_LIVE=1 (it drives a real browser).')
      process.exit(1)
    }
    const { captureLiveFixture } = await import('./capture-live.ts')
    const captured = await captureLiveFixture()
    console.log('[canary] captured live fixture: ' + captured.fixtureName)
  }
  const report = await runCanary({ baseUrl })
  fs.writeFileSync(REPORT_PATH, formatIssueBody(report), 'utf8')
  console.log(
    '[canary] checked ' + report.fixtureCount + ' fixtures, ' + report.failures + ' failing'
  )
  for (const check of report.checks.filter((c) => !c.ok)) {
    console.log('[canary] DRIFT ' + check.fixture + ': ' + check.failures.join('; '))
  }
  if (report.failures > 0) process.exit(1)
}

main().catch((err: unknown) => {
  console.error('[canary] failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
