/**
 * M187 (milestones/M187.md) — the chaos CLI.
 *
 * Acceptance criteria pinned here (quoted verbatim): "Invariants hold
 * across 1,000 chaos runs." and "Nightly job stable."
 *
 * `pnpm chaos` runs the 240-run seeded smoke (the unit gate re-proves the
 * 1,000-run budget itself); `pnpm chaos:nightly` runs the full 1,000-run
 * budget on a rotating date-derived seed and writes violation/crash
 * artifacts under `.chaos/artifacts/` for the nightly workflow to upload.
 * Exits 1 on any violation or crash class — the ledger names the exact
 * seed + recipe to replay.
 */
import path from 'node:path'

import { listAiModeFixtures, runChaosSession } from './session.ts'

interface Args {
  runs: number
  seed: number
  fixturesDir: string
  artifactsDir: string
}

function parseArgs(argv: readonly string[]): Args {
  let runs = 1000
  let seed = 0
  let fixturesDir = path.resolve(import.meta.dirname, '..', '..', 'fixtures')
  let artifactsDir = path.resolve(import.meta.dirname, '..', '..', '..', '.chaos', 'artifacts')
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--runs') runs = Number(argv[++i])
    else if (arg === '--seed') seed = Number(argv[++i])
    else if (arg === '--fixtures-dir') fixturesDir = path.resolve(argv[++i])
    else if (arg === '--artifacts-dir') artifactsDir = path.resolve(argv[++i])
    else {
      throw new Error('chaos-cli: unknown argument ' + String(arg))
    }
  }
  if (!Number.isFinite(runs) || runs < 1) throw new Error('chaos-cli: --runs must be ≥ 1')
  if (!Number.isFinite(seed)) throw new Error('chaos-cli: --seed must be a number')
  return { runs, seed, fixturesDir, artifactsDir }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  // Nightly default: a rotating seed derived from the UTC date so every
  // night explores new recipes while staying reproducible from the log.
  const seed =
    args.seed ||
    Number(
      new Date().toISOString().slice(0, 10).replace(/-/g, '') +
        String(args.runs % 1000).padStart(3, '0')
    )
  const fixtures = listAiModeFixtures(args.fixturesDir)
  console.log(
    'chaos: runs=' + args.runs + ' seed=' + seed + ' fixtures=' + fixtures.length + ' invariants=6'
  )
  const started = Date.now()
  const summary = await runChaosSession({
    seed,
    runs: args.runs,
    fixturesDir: args.fixturesDir,
    fixtures,
    artifactsDir: args.artifactsDir,
  })
  const wallMs = Date.now() - started

  console.log(
    '  held ' +
      summary.held +
      '/' +
      summary.runs +
      '  violations ' +
      summary.violations.length +
      '  crashes ' +
      summary.crashes.length +
      '  wall ' +
      wallMs +
      ' ms'
  )
  const mutationKinds = Object.keys(summary.byMutation).sort()
  console.log('  mutation kinds explored: ' + (mutationKinds.join(', ') || 'none'))
  const transportRuns = summary.ledger.filter((r) =>
    r.faults.some((f) => f.kind === 'transport-kill')
  ).length
  console.log('  transport-kill runs: ' + transportRuns)
  for (const violation of summary.violations.slice(0, 8)) {
    console.log('  VIOLATION run=' + violation.run + ' ' + violation.name + ': ' + violation.detail)
  }
  for (const crash of summary.crashes.slice(0, 8)) {
    console.log('  CRASH run=' + crash.run + ': ' + crash.crash.split('\n')[0])
  }
  if (summary.artifacts.length > 0) {
    console.log('  artifacts: ' + summary.artifacts.length + ' under ' + args.artifactsDir)
  }

  const ok = summary.violations.length === 0 && summary.crashes.length === 0
  console.log(
    ok
      ? 'CHAOS OK: every invariant held across ' + summary.runs + ' runs'
      : 'CHAOS FAILED: findings above (replay with --seed ' + seed + ')'
  )
  return ok ? 0 : 1
}

process.exitCode = await main()
