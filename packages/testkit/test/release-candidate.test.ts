/**
 * M199 (milestones/M199.md) — the v4.0 release candidate review, fail-closed.
 *
 * Scope pinned (quoted verbatim):
 * - "72 h soak with diagnostics review."
 * - "Dogfood by maintainers and volunteers."
 * - "Staged rollout simulation (1% → 100%)."
 * - "Rollback and kill-switch drills."
 * - "Final go/no-go review."
 *
 * Acceptance criteria pinned (quoted verbatim):
 * - "No crash-loop or data-loss in soak/dogfood."
 * - "Rollback drill completes < 30 min."
 * - "Go decision recorded."
 *
 * The engine mirrors the M64 rollout-drill / M198 quality-sweep shape:
 * fail-closed verdicts over the REAL extension wiring (M4 settings
 * controller, M3 store aggregate, M186 backup mirror, M5 diagnostics
 * bundle), planted-bug controls in BOTH drift directions (a soak that
 * cannot detect a crash-loop or a data loss is not a gate — the M0 audit
 * lesson), and a deterministic report (no wall-clock in the rendered
 * markdown; the drill duration lives in the CI logs, the budget check in
 * the report).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../extension/src/settings/schema.ts'
import {
  DOGFOOD_SIGNOFF,
  SOAK_WALL_CLOCK_SIGNOFF,
  buildDogfoodKit,
  ingestDogfoodIssues,
  type DogfoodIssue,
} from '../src/release-candidate/dogfood.ts'
import { ROLLBACK_DRILL_BUDGET_MS, runRollbackDrill } from '../src/release-candidate/drills.ts'
import {
  RC_REPORT_PATH,
  RC_REPORT_SCHEMA,
  renderReleaseCandidateMarkdown,
  runGoNoGoReview,
} from '../src/release-candidate/go-no-go.ts'
import {
  ROLLOUT_SIMULATION_STAGES,
  runRolloutSimulation,
} from '../src/release-candidate/rollout.ts'
import { RC_SOAK_HOURS, runReleaseCandidateSoak } from '../src/release-candidate/soak.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

describe('M199 soak: 72 h with diagnostics review over the real wiring', () => {
  it('runs the plan-pinned 72 h window green: no crash-loop, no data-loss, every epoch reviewed', async () => {
    const report = await runReleaseCandidateSoak()
    expect(RC_SOAK_HOURS).toBe(72)
    expect(report.hours).toBe(72)
    expect(report.passed).toBe(true)
    expect(report.crashLoopDetected).toBe(false)
    expect(report.dataLossDetected).toBe(false)
    // 0,12,...,72 → 7 review epochs
    expect(report.epochs.length).toBe(7)
    expect(report.diagnosticsReviewed).toBe(7)
    for (const epoch of report.epochs) {
      // the M5 bundle invariant holds under sustained load
      expect(epoch.bridgeSectionDropped).toBe(true)
      expect(epoch.pathCanarySurvived).toBe(false)
      // every epoch's writes read back byte-identical
      expect(epoch.dataLoss).toBe(false)
    }
    // the corruption drill healed through the real M186 mirror every epoch
    expect(report.epochs.every((e) => e.healVerdicts.includes('recovered-from-backup'))).toBe(true)
  })

  it('DETECTS a planted crash-loop (the gate cannot pass vacuously)', async () => {
    const report = await runReleaseCandidateSoak({
      crashInjector: () => 'rc-crash-loop-control',
    })
    expect(report.crashLoopDetected).toBe(true)
    expect(report.passed).toBe(false)
    expect(report.failureDetail).toContain('crash-loop')
    expect(report.failureDetail).toContain('rc-crash-loop-control')
  })

  it('DETECTS planted data loss when both primary and mirror are corrupted', async () => {
    const report = await runReleaseCandidateSoak({ sabotageMirror: true })
    expect(report.dataLossDetected).toBe(true)
    expect(report.passed).toBe(false)
    expect(report.failureDetail).toContain('data-loss')
    expect(report.epochs.some((e) => e.healVerdicts.includes('fallback-active'))).toBe(true)
  })
})

describe('M199 rollback and kill-switch drills over the real wiring', () => {
  it('passes every leg and completes far inside the 30 min budget', async () => {
    const report = await runRollbackDrill()
    expect(report.legs.length).toBeGreaterThanOrEqual(5)
    expect(report.legs.every((l) => l.verdict === 'pass')).toBe(true)
    expect(report.budgetMs).toBe(ROLLBACK_DRILL_BUDGET_MS)
    expect(ROLLBACK_DRILL_BUDGET_MS).toBe(30 * 60 * 1000)
    expect(report.elapsedMs).toBeLessThan(report.budgetMs)
    expect(report.passed).toBe(true)
  })

  it('kill-switch legs drive the REAL M4 controller (the flip reads back through getEffective)', async () => {
    const report = await runRollbackDrill()
    const flip = report.legs.find((l) => l.id === 'kill-switch-flip')
    expect(flip?.verdict).toBe('pass')
    expect(flip?.detail).toContain('features.palette=false')
  })

  it('FAILS when the kill switch is sabotaged (planted-bug control)', async () => {
    const report = await runRollbackDrill({ sabotageKillSwitch: true })
    expect(report.passed).toBe(false)
    expect(report.legs.some((l) => l.verdict === 'fail')).toBe(true)
  })
})

describe('M199 staged rollout simulation (1% → 100%)', () => {
  it('promotes the full plan-pinned ladder when every gate is green', () => {
    expect(ROLLOUT_SIMULATION_STAGES).toEqual([1, 5, 25, 50, 100])
    const sim = runRolloutSimulation({
      soakPassed: true,
      drillsPassed: true,
      killSwitchArmed: true,
    })
    expect(sim.passed).toBe(true)
    expect(sim.stages.map((s) => s.percent)).toEqual([1, 5, 25, 50, 100])
    expect(sim.stages.every((s) => s.entered)).toBe(true)
    expect(sim.abortTriggered).toBe(false)
  })

  it('holds the ladder while the soak is red', () => {
    const sim = runRolloutSimulation({
      soakPassed: false,
      drillsPassed: true,
      killSwitchArmed: true,
    })
    expect(sim.passed).toBe(false)
    expect(sim.stages.every((s) => !s.entered)).toBe(true)
    expect(sim.stages[0].detail).toContain('soak')
  })

  it('ABORTS the ladder when the kill switch is not armed', () => {
    const sim = runRolloutSimulation({
      soakPassed: true,
      drillsPassed: true,
      killSwitchArmed: false,
    })
    expect(sim.passed).toBe(false)
    expect(sim.abortTriggered).toBe(true)
    expect(sim.stages.every((s) => !s.entered)).toBe(true)
    expect(sim.stages[0].detail).toContain('kill switch')
  })
})

describe('M199 dogfood kit and ingestion', () => {
  it('covers the REAL feature kill-switch registry from the settings schema', () => {
    const kit = buildDogfoodKit({ version: '4.0.0-rc' })
    expect(kit.surfaces.length).toBeGreaterThanOrEqual(10)
    for (const surface of kit.surfaces) {
      // every surface maps to a real features.* kill-switch path
      expect(Object.hasOwn(DEFAULT_SETTINGS.features, surface.featureKey)).toBe(true)
    }
    expect(kit.diagnosticsInstructions).toContain('diagnostics')
  })

  it('routes ingested issues through the REAL M193 triage seams and blocks on S0/S1', () => {
    const issues: DogfoodIssue[] = [
      {
        surface: 'palette',
        severity: 'S1',
        summary: 'palette row duplicated',
        repro: 'open, search',
      },
      { surface: 'paste', severity: 'S3', summary: 'cosmetic flicker', repro: 'paste' },
    ]
    const ingest = ingestDogfoodIssues(issues)
    expect(ingest.issues).toBe(2)
    expect(ingest.blocking).toBe(1)
    expect(ingest.clusters.length).toBe(2)

    const dupes: DogfoodIssue[] = [
      { surface: 'paste', severity: 'S2', summary: 'same flicker', repro: 'paste' },
      { surface: 'paste', severity: 'S2', summary: 'same flicker', repro: 'paste' },
    ]
    const deduped = ingestDogfoodIssues(dupes)
    expect(deduped.issues).toBe(2)
    expect(deduped.clusters.length).toBe(1)
    expect(deduped.dedupeReduction).toBeGreaterThan(0)
  })

  it('surfaces the human sign-offs as external-pending (never simulated)', () => {
    expect(DOGFOOD_SIGNOFF).toContain('dogfood')
    expect(SOAK_WALL_CLOCK_SIGNOFF).toContain('72 h')
  })
})

describe('M199 final go/no-go review over the real repo', () => {
  it('records a GO decision with every in-repo row green and conditions listed', async () => {
    const report = await runGoNoGoReview({ root: ROOT })
    expect(report.schema).toBe(RC_REPORT_SCHEMA)
    expect(report.decision).toBe('go')
    expect(report.rows.every((r) => r.verdict !== 'fail')).toBe(true)
    const external = report.rows.filter((r) => r.verdict === 'external-pending')
    expect(external.length).toBeGreaterThanOrEqual(2)
    expect(report.conditions).toContain(DOGFOOD_SIGNOFF)
    expect(report.conditions).toContain(SOAK_WALL_CLOCK_SIGNOFF)
    // the committed M198 sweep is real evidence: parsed, green, sign-off pass
    expect(report.sweep.signOff).toBe('pass')
    expect(report.sweep.gatesFail).toBe(0)
    // the M12 upgrade matrix ran over the real profiles
    expect(report.upgradeMatrix.rows).toBeGreaterThanOrEqual(15)
    expect(report.upgradeMatrix.failing).toBe(0)
    // the version comes from the real single version source (M28)
    expect(report.version.length).toBeGreaterThan(0)
  })

  it('fails closed when the M198 sweep report is missing', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-rc-'))
    try {
      const report = await runGoNoGoReview({ root: empty })
      expect(report.decision).toBe('no-go')
      expect(report.sweep.signOff).toBe('missing')
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })

  it('fails closed when a soak leg is red (the planted crash-loop control)', async () => {
    const report = await runGoNoGoReview({
      root: ROOT,
      soakOptions: { crashInjector: () => 'rc-crash-loop-control' },
    })
    expect(report.decision).toBe('no-go')
    expect(report.rows.find((r) => r.id === 'soak-72h')?.verdict).toBe('fail')
  })

  it('fails closed when the drill budget is breached', async () => {
    const report = await runGoNoGoReview({
      root: ROOT,
      drillBudgetMsOverride: 1, // force the 30-min budget check to fail
    })
    expect(report.decision).toBe('no-go')
    expect(report.rows.find((r) => r.id === 'drill-budget')?.verdict).toBe('fail')
  })
})

describe('M199 report renderer', () => {
  it('is byte-deterministic (no wall-clock in the rendered markdown)', async () => {
    const a = renderReleaseCandidateMarkdown(await runGoNoGoReview({ root: ROOT }))
    const b = renderReleaseCandidateMarkdown(await runGoNoGoReview({ root: ROOT }))
    expect(a).toBe(b)
    expect(a).toContain(RC_REPORT_SCHEMA)
    expect(a).toContain('72 h soak')
    expect(a).toContain('1% → 100%')
    expect(a).toContain('30 min')
    expect(a).toContain('Go/no-go decision: **go**')
    // every M199 scope task is quoted in the sign-off checklist
    expect(a).toContain('72 h soak with diagnostics review.')
    expect(a).toContain('Dogfood by maintainers and volunteers.')
    expect(a).toContain('Staged rollout simulation (1% → 100%).')
    expect(a).toContain('Rollback and kill-switch drills.')
    expect(a).toContain('Final go/no-go review.')
  })

  it('the committed report matches a fresh run (docs-match)', async () => {
    const committed = fs.readFileSync(path.join(ROOT, RC_REPORT_PATH), 'utf8')
    const fresh = renderReleaseCandidateMarkdown(await runGoNoGoReview({ root: ROOT }))
    expect(fresh + '\n').toBe(committed)
  })
})
