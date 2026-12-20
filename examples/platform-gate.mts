/**
 * M162 example — the platform-GA gate, the staged-rollout drill and the
 * release-channel resolver without a release.
 *
 * Drives the M162 machinery the way release day does, minus the tag: the
 * conformance sweep runs the full M155 rule set over the five v3.0.0
 * site adapters and their pinned fixtures, the drill walks the M141
 * plugin lifecycle and capability broker, the M144 store review over the
 * hostile samples, the M142 compat table, the M149 managed-policy parse
 * and the M4 settings restore path, the channel resolver maps the pinned
 * train tags, the compat and stability docs re-render from the live
 * constants, and the gate answers one question: is v3.0.0 earned on this
 * tree?
 *
 * Run: node examples/platform-gate.mts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildApiStabilityDoc,
  buildCompatibilityDoc,
  compatSurfaceRows,
} from '../packages/testkit/src/compat-doc.ts'
import {
  RELEASE_TRAIN_TAGS,
  renderChannelTable,
  resolveReleaseChannel,
} from '../packages/testkit/src/release-cut/channel.ts'
import {
  PLATFORM_CRITERIA,
  realTreePorts,
  renderPlatformGateReport,
  runPlatformGate,
} from '../packages/testkit/src/release-gate/platform-gate.ts'
import {
  renderPlatformRolloutMarkdown,
  runAdapterConformanceSweep,
  runPlatformRollout,
} from '../packages/testkit/src/release-gate/platform-rollout.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// 1. The criteria table — every v3.0.0 row quotes its plan line.
// ---------------------------------------------------------------------------

console.log('== the platform-GA criteria (M162 / ROADMAP §5 P5) ==')
for (const row of PLATFORM_CRITERIA) {
  console.log(`  ${row.id.padEnd(16)} [${row.kind}] ${row.criterion}`)
}

// ---------------------------------------------------------------------------
// 2. The channel resolver — one tag → channel decision.
// ---------------------------------------------------------------------------

console.log('\n== the release-channel resolver (M162: "Release candidates and beta channel.") ==')
console.log(renderChannelTable())
for (const entry of RELEASE_TRAIN_TAGS) {
  const resolved = resolveReleaseChannel(entry.tag)
  if (resolved.ok) {
    console.log(
      `  ${resolved.tag} → channel ${resolved.channel}, prerelease ${resolved.githubPrerelease ? 'yes' : 'no'} (${entry.train})`
    )
  }
}

// ---------------------------------------------------------------------------
// 3. The conformance sweep — the P5 exit criterion, executed.
// ---------------------------------------------------------------------------

console.log('\n== the conformance sweep (P5: "5 site adapters pass the conformance suite") ==')
const sweep = await runAdapterConformanceSweep(realTreePorts(ROOT))
for (const adapter of sweep.adapters) {
  console.log(`  ${adapter.id.padEnd(16)} ${adapter.verdict} — ${adapter.detail}`)
}
console.log(`  sweep: ${sweep.passed ? 'PASSED' : 'FAILED'}`)

// ---------------------------------------------------------------------------
// 4. The staged-rollout drill — the platform legs over the real wiring.
// ---------------------------------------------------------------------------

console.log('\n== the platform drill (M162: "Staged rollout.") ==')
const drill = await runPlatformRollout()
for (const leg of drill.legs) {
  console.log(`  ${leg.id.padEnd(26)} ${leg.verdict} — ${leg.detail}`)
}
console.log(
  `  ladder: ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')}`
)

// ---------------------------------------------------------------------------
// 5. The generated guarantee docs — re-rendered from the live constants.
// ---------------------------------------------------------------------------

console.log(
  '\n== the generated docs (M162: "Migration and compatibility guarantee documentation." / "API stability policy published.") =='
)
const compat = buildCompatibilityDoc()
const stability = buildApiStabilityDoc()
console.log(
  `  docs/compatibility-v3.md — ${compat.split('\n').length} lines, ${compatSurfaceRows().length} surface rows`
)
console.log(
  `  docs/api-stability.md — ${stability.split('\n').length} lines, rendered from the live PLUGIN_API_DEPRECATIONS table`
)

// ---------------------------------------------------------------------------
// 6. The gate — one question over the committed tree.
// ---------------------------------------------------------------------------

console.log('\n== the platform-GA gate ==')
const report = await runPlatformGate(realTreePorts(ROOT))
console.log(renderPlatformGateReport(report))
console.log(
  '\nthe deterministic drill report (docs/releases/platform-rollout.md) is the render below:'
)
console.log(renderPlatformRolloutMarkdown(drill).split('\n').slice(0, 8).join('\n') + '\n  …')
process.exit(report.passed ? 0 : 1)
