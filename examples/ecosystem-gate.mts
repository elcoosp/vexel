/**
 * M176 example — the ecosystem-GA gate, the staged-rollout drill, the
 * health report and the release-notes render without a release.
 *
 * Drives the M176 machinery the way release day does, minus the tag: the
 * conformance sweep runs the full M155 rule set over the five site
 * adapters and their pinned fixtures, the drill walks the ecosystem
 * wiring (the M163 editor bridge attach commands, the editor target
 * families, the M166/M167 GitHub and forge routers over their real page
 * shapes, the M168/M169 provider plugins planning real requests by
 * keychain reference, the M170 redaction, the M144 store trust chain
 * over the first-party reference plugins, the M173/M151/M152 locale and
 * parity lock), the health report and the v3.5.0 notes re-render from
 * the live catalogs and the changeset tree, and the gate answers one
 * question: is v3.5.0 earned on this tree?
 *
 * Run: node examples/ecosystem-gate.mts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildEcosystemHealthReport } from '../packages/testkit/src/release-gate/ecosystem-health.ts'
import {
  ECOSYSTEM_CRITERIA,
  realTreePorts,
  renderEcosystemGateReport,
  runEcosystemGate,
} from '../packages/testkit/src/release-gate/ecosystem-gate.ts'
import {
  renderEcosystemRolloutMarkdown,
  runEcosystemRollout,
} from '../packages/testkit/src/release-gate/ecosystem-rollout.ts'
import { buildEcosystemReleaseNotes } from '../packages/testkit/src/release-cut/ecosystem-release-notes.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// 1. The criteria table — every v3.5.0 row quotes its plan line.
// ---------------------------------------------------------------------------

console.log('== the ecosystem-GA criteria (M176 / ROADMAP §5 P5) ==')
for (const row of ECOSYSTEM_CRITERIA) {
  console.log(`  ${row.id.padEnd(16)} [${row.kind}] ${row.criterion}`)
}

// ---------------------------------------------------------------------------
// 2. The staged-rollout drill — the ecosystem legs over the real wiring.
// ---------------------------------------------------------------------------

console.log('\n== the ecosystem drill (M176: "Staged rollout.") ==')
const drill = await runEcosystemRollout()
for (const leg of drill.legs) {
  console.log(`  ${leg.id.padEnd(26)} ${leg.verdict} — ${leg.detail}`)
}
console.log(
  `  ladder: ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')}`
)

// ---------------------------------------------------------------------------
// 3. The generated artifacts — re-rendered from the live catalogs.
// ---------------------------------------------------------------------------

console.log(
  '\n== the generated artifacts (M176: "Ecosystem health report (plugins, adapters, integrations)." / "Release notes and demos.") =='
)
const health = await buildEcosystemHealthReport()
const notes = buildEcosystemReleaseNotes()
console.log(
  `  docs/ecosystem-health.md — ${health.split('\n').length} lines: plugins (live store constants), adapters (measured by the sweep), integrations (live provider tables)`
)
console.log(
  `  docs/releases/v3.5.0-notes.md — ${notes.split('\n').length} lines, rendered from the changeset tree over the v3.0.0 → v3.5.0 delta`
)

// ---------------------------------------------------------------------------
// 4. The gate — one question over the committed tree.
// ---------------------------------------------------------------------------

console.log('\n== the ecosystem-GA gate ==')
const report = await runEcosystemGate(realTreePorts(ROOT))
console.log(renderEcosystemGateReport(report))
console.log(
  '\nthe deterministic drill report (docs/releases/ecosystem-rollout.md) is the render below:'
)
console.log(renderEcosystemRolloutMarkdown(drill).split('\n').slice(0, 8).join('\n') + '\n  …')
process.exit(report.passed ? 0 : 1)
