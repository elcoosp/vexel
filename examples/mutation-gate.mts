/**
 * M26 (milestones/M26.md) — the mutation gate without a CI room.
 *
 * Scope row: "Stryker mutation testing on core and repair primitives with
 * score threshold >= 75% and survivors reviewed." Acceptance: "Mutation
 * score >= 75% on core; survivors triaged."
 *
 * This walkthrough loads the committed score artifacts
 * (docs/mutation/core.json, docs/mutation/repair.json) through the same
 * gate the unit suite runs, prints the scoreboard, and drills the two
 * fail-closed paths:
 *   1. a doctored artifact whose counters no longer reconcile;
 *   2. a stale artifact whose fingerprint no longer matches the tree.
 *
 * The measured runs behind the artifacts are `pnpm mutation` (core) and
 * `pnpm mutation:repair` (the repair primitives); the reducer is
 * `pnpm mutation:summary`.
 *
 * Run: node examples/mutation-gate.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  MUTATION_TARGETS,
  MUTATION_TRIAGE_PATH,
  buildMutationGate,
  checkArtifact,
  parseTriageVerdicts,
  type MutationArtifact,
  type MutationTargetSpec,
} from '../packages/testkit/src/mutation/gate.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

const load = (spec: MutationTargetSpec): MutationArtifact =>
  JSON.parse(
    fs.readFileSync(path.join(ROOT, spec.artifactPath), 'utf8'),
  ) as MutationArtifact

// 1. The scoreboard: the same gate the unit suite enforces.
const gate = buildMutationGate(ROOT)
console.log('M26 mutation gate over the committed artifacts:')
for (const t of gate.targets) {
  console.log(
    `  ${t.id.padEnd(6)} score ${String(t.score).padStart(6)}%  ` +
      `${t.total} mutants, ${t.survivors} survivors, ` +
      `fingerprint ${t.fingerprintMatch ? 'fresh' : 'STALE'}, ` +
      `untriaged ${t.untriaged}`,
  )
}
if (!gate.passed) {
  for (const p of gate.problems) console.log(`  problem: ${p}`)
  throw new Error('the committed mutation artifacts fail the gate — see the problems above')
}

// 2. Fail-closed drill (a): doctored counters are rejected before the
//    score is even looked at.
const coreSpec = MUTATION_TARGETS.find((t) => t.id === 'core')!
const core = load(coreSpec)
const doctored: MutationArtifact = {
  ...core,
  counts: { ...core.counts, killed: core.counts.killed + 7 },
}
const verdicts = parseTriageVerdicts(ROOT, MUTATION_TRIAGE_PATH)
const doctoredProblems = checkArtifact(coreSpec, doctored, doctored.fingerprint, verdicts)
console.log(`doctored-counters drill: ${doctoredProblems.length} problem(s) surfaced`)
if (!doctoredProblems.some((p) => p.includes('do not reconcile'))) {
  throw new Error('the gate accepted artifact counters that do not reconcile')
}

// 3. Fail-closed drill (b): a stale artifact (score recorded against other
//    bytes) is a problem, never a silent pass.
const staleProblems = checkArtifact(coreSpec, core, `stale-${core.fingerprint.slice(6)}`, verdicts)
console.log(`stale-artifact drill: ${staleProblems.length} problem(s) surfaced`)
if (!staleProblems.some((p) => p.includes('stale'))) {
  throw new Error('the gate accepted an artifact whose fingerprint does not match the tree')
}

console.log(
  'OK — the measured scores stand at or above the M26 bar, every survivor is triaged, ' +
    'and both fail-closed drills surface.',
)
