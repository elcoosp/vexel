/**
 * M176 CLI — the ecosystem-GA gate (`pnpm ecosystem:gate`).
 *
 * Runs every v3.5.0 criterion over the committed tree (see
 * packages/testkit/src/release-gate/ecosystem-gate.ts) and exits non-zero
 * while any row is red — the same fail-closed contract `ga:gate`,
 * `intel:gate` and `platform:gate` brought to their releases.
 * `--write-docs` re-renders the three deterministic artifacts —
 * docs/releases/ecosystem-rollout.md (the drill report),
 * docs/ecosystem-health.md (the health report) and
 * docs/releases/v3.5.0-notes.md (the release notes) — all three pinned
 * docs-match by the gate test.
 *
 * Exit codes: 0 = every in-repo row green (the external-pending
 * community-catalog rows are surfaced loudly, never silently);
 * 1 = at least one row failed.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  realTreePorts,
  renderEcosystemGateReport,
  runEcosystemGate,
} from '../packages/testkit/src/release-gate/ecosystem-gate.ts'
import {
  renderEcosystemRolloutMarkdown,
  runEcosystemRollout,
} from '../packages/testkit/src/release-gate/ecosystem-rollout.ts'
import { buildEcosystemHealthReport } from '../packages/testkit/src/release-gate/ecosystem-health.ts'
import { buildEcosystemReleaseNotes } from '../packages/testkit/src/release-cut/ecosystem-release-notes.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const writeDocs = process.argv.includes('--write-docs')

const report = await runEcosystemGate(realTreePorts(ROOT))
console.log(renderEcosystemGateReport(report))

if (writeDocs) {
  const drill = await runEcosystemRollout()
  const writes: Array<[string, string]> = [
    ['docs/releases/ecosystem-rollout.md', renderEcosystemRolloutMarkdown(drill)],
    ['docs/ecosystem-health.md', await buildEcosystemHealthReport()],
    ['docs/releases/v3.5.0-notes.md', buildEcosystemReleaseNotes()],
  ]
  for (const [rel, content] of writes) {
    const doc = path.join(ROOT, rel)
    writeFileSync(doc, content)
    console.log(`\nwrote ${path.relative(ROOT, doc)}`)
  }
}

process.exit(report.passed ? 0 : 1)
