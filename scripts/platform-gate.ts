/**
 * M162 CLI — the platform-GA gate (`pnpm platform:gate`).
 *
 * Runs every v3.0.0 criterion over the committed tree (see
 * packages/testkit/src/release-gate/platform-gate.ts) and exits non-zero
 * while any row is red — the same fail-closed contract `ga:gate` and
 * `intel:gate` brought to their releases. `--write-docs` re-renders the
 * deterministic drill report to docs/releases/platform-rollout.md (the
 * docs-match test pins it).
 *
 * Exit codes: 0 = every in-repo row green (the external-pending
 * community-catalog row is surfaced loudly, never silently);
 * 1 = at least one row failed.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  realTreePorts,
  renderPlatformGateReport,
  runPlatformGate,
} from '../packages/testkit/src/release-gate/platform-gate.ts'
import {
  renderPlatformRolloutMarkdown,
  runPlatformRollout,
} from '../packages/testkit/src/release-gate/platform-rollout.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const writeDocs = process.argv.includes('--write-docs')

const report = await runPlatformGate(realTreePorts(ROOT))
console.log(renderPlatformGateReport(report))

if (writeDocs) {
  const drill = await runPlatformRollout()
  const doc = path.join(ROOT, 'docs/releases/platform-rollout.md')
  writeFileSync(doc, renderPlatformRolloutMarkdown(drill))
  console.log(`\nwrote ${path.relative(ROOT, doc)}`)
}

process.exit(report.passed ? 0 : 1)
