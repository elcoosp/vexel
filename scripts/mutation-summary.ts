/**
 * M26 (milestones/M26.md) — reduce a Stryker mutation report into the
 * committed score artifact (docs/mutation/<target>.json).
 *
 * Scope row pinned: "Stryker mutation testing on core and repair primitives
 * with score threshold >= 75% and survivors reviewed." + acceptance:
 * "Mutation score >= 75% on core; survivors triaged."
 *
 * The artifact carries the score Stryker measured, reconciled mutant
 * counters, the per-file breakdown, every survivor (id, mutator, location,
 * replacement) and the fingerprint of everything that determines the score
 * (mutated sources + both configs + the feeding test files). The gate test
 * (packages/testkit/test/mutation-gate.test.ts) recomputes the fingerprint
 * from the live tree, so a stale artifact fails `pnpm test:unit` instead of
 * silently vouching for code it never measured.
 *
 * Deterministic: no timestamps, sorted keys/lists — the committed bytes
 * only change when the measured result does.
 *
 * Run: pnpm mutation:summary           (both targets)
 *      pnpm mutation:summary core      (one target)
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  MUTATION_SCORE_FLOOR,
  MUTATION_TARGETS,
  computeMutationFingerprint,
  summarizeStrykerReport,
  type MutationTargetSpec,
} from '../packages/testkit/src/mutation/gate.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

function summarizeTarget(spec: MutationTargetSpec): { score: number; total: number; survivors: number } {
  const absReport = path.join(ROOT, spec.reportPath)
  if (!fs.existsSync(absReport)) {
    throw new Error(
      `${spec.id}: no Stryker report at ${spec.reportPath} — run \`pnpm mutation\` / \`pnpm mutation:repair\` first`,
    )
  }
  const report = JSON.parse(fs.readFileSync(absReport, 'utf8')) as unknown
  const fingerprint = computeMutationFingerprint(ROOT, spec)
  const artifact = summarizeStrykerReport(ROOT, spec, fingerprint, report)
  const outAbs = path.join(ROOT, spec.artifactPath)
  fs.mkdirSync(path.dirname(outAbs), { recursive: true })
  fs.writeFileSync(outAbs, `${JSON.stringify(artifact, null, 2)}\n`)
  return { score: artifact.score, total: artifact.counts.total, survivors: artifact.counts.survived }
}

const arg = process.argv[2] ?? 'all'
const specs = arg === 'all' ? MUTATION_TARGETS : MUTATION_TARGETS.filter((t) => t.id === arg)
if (specs.length === 0) {
  console.error(`unknown target ${arg} (expected all | core | repair)`)
  process.exit(2)
}
let failed = false
for (const spec of specs) {
  const { score, total, survivors } = summarizeTarget(spec)
  const underBar = score < MUTATION_SCORE_FLOOR
  if (underBar) failed = true
  console.log(
    `${spec.id}: score ${score}% over ${total} mutants, ${survivors} survivors` +
      (underBar ? ` — BELOW the M26 bar (${MUTATION_SCORE_FLOOR}); triage + killer tests required` : ' — at or above the M26 bar'),
  )
}
process.exit(failed ? 1 : 0)
