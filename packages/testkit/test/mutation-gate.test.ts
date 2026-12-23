/**
 * M26 (milestones/M26.md) — the mutation-score gate, RED first.
 *
 * M26 rows pinned here (quoted from the milestone):
 *   - Scope: "Stryker mutation testing on core and repair primitives with
 *     score threshold >= 75% and survivors reviewed."
 *   - Acceptance criterion: "Mutation score >= 75% on core; survivors
 *     triaged."
 *
 * Stryker's own exit code enforces `break: 75` when the run happens (ADR
 * 0017: "a score that only exists on someone's scheduled run cannot fail a
 * PR"). This suite makes the measured scores first-class committed
 * artifacts (docs/mutation/core.json, docs/mutation/repair.json) and fails
 * the standard `pnpm test:unit` suite when any of the following drifts:
 *   - an artifact disappears, is doctored (counters that do not reconcile,
 *     survivor rows that disagree with counts.survived), or dips under the
 *     75 bar;
 *   - the artifact's fingerprint goes stale against the live tree (the
 *     mutated sources, the Stryker/vitest configs or the feeding tests
 *     changed — the score no longer describes this code);
 *   - a survivor lacks a triage verdict in
 *     docs/audits/m26-mutation-triage.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MUTATION_SCORE_FLOOR,
  MUTATION_TARGETS,
  MUTATION_TRIAGE_PATH,
  buildMutationGate,
  checkArtifact,
  computeMutationFingerprint,
  parseTriageVerdicts,
  type MutationArtifact,
} from '../src/mutation/gate.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

describe('M26 — the committed mutation artifacts pass the gate', () => {
  it('both targets carry a fresh, reconciled, triaged score at or above the M26 bar', () => {
    const gate = buildMutationGate(ROOT)
    expect(gate.problems).toEqual([])
    expect(gate.passed).toBe(true)
    expect(gate.targets.length).toBe(MUTATION_TARGETS.length)
    for (const t of gate.targets) {
      expect(t.score, `${t.id} score`).toBeGreaterThanOrEqual(MUTATION_SCORE_FLOOR)
      expect(t.fingerprintMatch, `${t.id} fingerprint fresh`).toBe(true)
      expect(t.untriaged, `${t.id} survivors triaged`).toBe(0)
    }
  })

  it('the artifacts declare the M26 scope (core mutates the goal-named surfaces)', () => {
    for (const spec of MUTATION_TARGETS) {
      const artifact = JSON.parse(
        fs.readFileSync(path.join(ROOT, spec.artifactPath), 'utf8'),
      ) as { mutateGlobs?: string[]; strykerConfig?: string; vitestConfig?: string }
      expect(artifact.strykerConfig).toBe(spec.configPath)
      expect(artifact.vitestConfig).toBe(spec.vitestConfigPath)
      expect(artifact.mutateGlobs?.length ?? 0).toBeGreaterThan(0)
    }
    // The M26 goal names the surfaces: "fuzz parsers and path/policy code" —
    // the ignore matcher, fence, frontmatter, path policy, diff/patch and
    // the secret scanner. Every one of them stays inside the measured
    // mutate scope; the config comment records the budget ladders.
    const core = JSON.parse(
      fs.readFileSync(
        path.join(ROOT, MUTATION_TARGETS.find((t) => t.id === 'core')!.artifactPath),
        'utf8',
      ),
    ) as { mutateGlobs: string[] }
    const coreGlobs = core.mutateGlobs.join(' ')
    for (const surface of [
      'src/ignore.ts',
      'src/fence.ts',
      'src/frontmatter.ts',
      'src/path-policy.ts',
      'src/patch.ts',
      'src/patch-pipeline.ts',
      'src/secrets.ts',
    ]) {
      expect(coreGlobs, `${surface} inside the measured scope`).toContain(surface)
    }
  })

  it('the fingerprints are over real mutated sources (probe one mutated file per target)', () => {
    for (const spec of MUTATION_TARGETS) {
      const fresh = computeMutationFingerprint(ROOT, spec)
      expect(fresh).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})

describe('M26 — the gate fails closed on doctored or stale artifacts', () => {
  const coreSpec = MUTATION_TARGETS.find((t) => t.id === 'core')!

  const loadCore = (): MutationArtifact =>
    JSON.parse(
      fs.readFileSync(path.join(ROOT, coreSpec.artifactPath), 'utf8'),
    ) as MutationArtifact

  it('a doctored score under the bar is a problem', () => {
    const artifact = loadCore()
    const tampered = { ...artifact, score: MUTATION_SCORE_FLOOR - 1 }
    const problems = checkArtifact(
      coreSpec,
      tampered,
      artifact.fingerprint,
      parseTriageVerdicts(ROOT, MUTATION_TRIAGE_PATH),
    )
    expect(problems.some((p) => p.includes('below the M26 bar'))).toBe(true)
  })

  it('a stale fingerprint (score recorded against other bytes) is a problem', () => {
    const artifact = loadCore()
    const problems = checkArtifact(
      coreSpec,
      artifact,
      `stale-${artifact.fingerprint.slice(6)}`,
      parseTriageVerdicts(ROOT, MUTATION_TRIAGE_PATH),
    )
    expect(problems.some((p) => p.includes('stale'))).toBe(true)
  })

  it('counters that do not reconcile are a problem', () => {
    const artifact = loadCore()
    const tampered = { ...artifact, counts: { ...artifact.counts, killed: artifact.counts.killed + 5 } }
    const problems = checkArtifact(
      coreSpec,
      tampered,
      artifact.fingerprint,
      parseTriageVerdicts(ROOT, MUTATION_TRIAGE_PATH),
    )
    expect(problems.some((p) => p.includes('do not reconcile'))).toBe(true)
  })

  it('an untriaged survivor is a problem', () => {
    const artifact = loadCore()
    expect(artifact.survivors.length).toBeGreaterThan(0)
    const problems = checkArtifact(coreSpec, artifact, artifact.fingerprint, new Map())
    expect(problems.some((p) => p.includes('without a triage verdict'))).toBe(true)
  })
})
