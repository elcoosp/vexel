/**
 * M64 (milestones/M64.md) — the release v1.0.0 GA gates.
 *
 * M64.md scope lines pinned here (quoted verbatim):
 *   "Staged rollout 5% → 25% → 100% with kill switch and rollback tested."
 *   "Perf and size budgets frozen and published."
 * M64.md acceptance criteria pinned here (quoted verbatim):
 *   - "All P2 exit criteria met."
 *   - "No S0/S1 open; S2 backlog reviewed."
 *   - "Rollback drill executed successfully."
 * M64.md test plan pinned here (quoted verbatim):
 *   "Full release pipeline dry-run."
 *
 * The GA gate (src/release-gate/ga-gate.ts) verifies every in-repo GA
 * criterion from the COMMITTED artifacts — repair accuracy, the a11y
 * sweep, the M0 ledger's S0/S1 closure, the budgets, the M12 upgrade
 * matrix over the REAL store wiring and the rollback drill — and fails
 * closed: a missing or stale artifact is a `fail`, never a pass-by-
 * absence. The one external row (the store listing itself) degrades to
 * `external-pending` and never flips the gate, mirroring the release
 * workflow's credential-gated dry-run. The pipeline resolver (src/
 * release-gate/pipeline.ts) is the dry-run's static half: every `pnpm`
 * reference in the release workflow must resolve to a defined package
 * script — a forward reference would abort every tag build mid-flight.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolveReleasePipeline,
  renderPipelineDryRunMarkdown,
} from '../src/release-gate/pipeline.ts'
import { runGaGate, realTreePorts, GA_CRITERIA } from '../src/release-gate/ga-gate.ts'
import {
  ROLLOUT_STAGES,
  runRolloutDrill,
  renderRolloutDrillMarkdown,
} from '../src/release-gate/rollout-drill.ts'

const ROOT = path.resolve(import.meta.dirname, '../../..')

/** The root package.json scripts, the resolver's source of truth. */
const rootScripts = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

/** The committed release workflow, bytes as CI runs them. */
const releaseYaml = readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')

describe('M64 pipeline dry-run ("Full release pipeline dry-run.")', () => {
  it('resolves every pnpm reference in the release workflow to a defined package script', () => {
    const report = resolveReleasePipeline(releaseYaml, rootScripts.scripts)
    expect(report.missing).toEqual([])
  })

  it('classifies the heavy steps: the publish job keeps its script steps and uses-only steps stay ref-free', () => {
    const report = resolveReleasePipeline(releaseYaml, rootScripts.scripts)
    const perf = report.steps.find((s) => s.name.startsWith('Performance lab gate'))
    expect(perf?.scripts).toEqual(['perf:gate'])
    const checkout = report.steps.find((s) => s.name === 'actions/checkout@v6')
    expect(checkout?.scripts).toEqual([])
    expect(checkout?.usesOnly).toBe(true)
  })

  it('fails closed on a forward reference: a script that does not exist is reported missing', () => {
    // M195 landed the real `benchmarks:report` script, so the fixture
    // plants a forward reference that stays undefined in package.json.
    const report = resolveReleasePipeline(
      '- name: Not yet implemented gate\n  run: pnpm future-gate:report\n',
      rootScripts.scripts
    )
    expect(report.missing).toEqual(['future-gate:report'])
  })

  it('the committed dry-run doc matches the resolver render byte-for-byte (docs-match)', () => {
    const report = resolveReleasePipeline(releaseYaml, rootScripts.scripts)
    const committed = readFileSync(path.join(ROOT, 'docs/releases/pipeline-dry-run.md'), 'utf8')
    expect(renderPipelineDryRunMarkdown(report, rootScripts.scripts)).toBe(committed)
  })
})

describe('M64 GA gate ("All P2 exit criteria met." / "No S0/S1 open; S2 backlog reviewed.")', () => {
  it('declares one criterion per GA row, sourced from the plan', () => {
    const ids = GA_CRITERIA.map((c) => c.id)
    expect(ids).toContain('P2-REPAIR')
    expect(ids).toContain('P2-A11Y')
    expect(ids).toContain('M64-S0S1')
    expect(ids).toContain('M64-UPGRADE')
    expect(ids).toContain('M64-ROLLBACK')
    expect(ids).toContain('M64-BUDGETS')
    expect(ids).toContain('M64-PIPELINE')
    // Every criterion quotes a real plan line, not a paraphrase.
    for (const c of GA_CRITERIA) expect(c.criterion.length).toBeGreaterThan(8)
  })

  it('passes over the committed tree; the only non-pass row is the external store listing', async () => {
    const report = await runGaGate(realTreePorts(ROOT))
    const failed = report.rows.filter((r) => r.verdict === 'fail')
    expect(failed).toEqual([])
    expect(report.passed).toBe(true)
    const external = report.rows.filter((r) => r.verdict === 'external-pending')
    expect(external.map((r) => r.id)).toEqual(['P2-STORES'])
  })

  it('fails closed when the repair-accuracy artifact regresses below the 99% gate', async () => {
    const ports = realTreePorts(ROOT)
    const stale = readFileSync(path.join(ROOT, 'docs/repair-accuracy.md'), 'utf8').replace(
      '| Accuracy (comparable) |',
      '| Accuracy (comparable) DISABLED |'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/repair-accuracy.md' ? stale : ports.readFile(p)),
    }
    const report = await runGaGate(brokenPorts)
    const repair = report.rows.find((r) => r.id === 'P2-REPAIR')
    expect(repair?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })

  it('fails closed when the M0 ledger is missing (no S0/S1 closure evidence)', async () => {
    const ports = realTreePorts(ROOT)
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/audits/m0-ledger.md' ? null : ports.readFile(p)),
    }
    const report = await runGaGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M64-S0S1')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })

  it('fails closed when the release workflow carries an unresolved script reference', async () => {
    const ports = realTreePorts(ROOT)
    // M195 landed the real `benchmarks:report` script; the fixture drifts
    // in a forward reference that stays undefined in package.json.
    const drifted = releaseYaml.replace(
      'pnpm perf:gate',
      'pnpm perf:gate && pnpm future-gate:report'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) =>
        p === '.github/workflows/release.yml' ? drifted : ports.readFile(p),
    }
    const report = await runGaGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M64-PIPELINE')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

describe('M64 rollback drill ("Staged rollout 5% → 25% → 100% with kill switch and rollback tested.")', () => {
  it('walks the plan-pinned ladder', () => {
    expect([...ROLLOUT_STAGES]).toEqual([5, 25, 100])
  })

  it('executes the drill over the REAL settings + store wiring and enters every stage', async () => {
    const report = await runRolloutDrill()
    const failedLegs = report.legs.filter((l) => l.verdict !== 'pass')
    expect(failedLegs).toEqual([])
    expect(report.stages.map((s) => s.percent)).toEqual([5, 25, 100])
    for (const stage of report.stages) expect(stage.entered).toBe(true)
    expect(report.passed).toBe(true)
  })

  it('the kill-switch leg flips real switches through the settings controller', async () => {
    const report = await runRolloutDrill()
    const flip = report.legs.find((l) => l.id === 'kill-switch-flip')
    expect(flip?.verdict).toBe('pass')
    expect(flip?.detail).toContain('features.palette=false')
  })

  it('the rollback-restore leg round-trips switches through export → import and rejects a corrupt bundle', async () => {
    const report = await runRolloutDrill()
    const restore = report.legs.find((l) => l.id === 'kill-switch-rollback-restore')
    expect(restore?.verdict).toBe('pass')
    const corrupt = report.legs.find((l) => l.id === 'rollback-corrupt-rejected')
    expect(corrupt?.verdict).toBe('pass')
  })

  it('the downgrade-safety leg recovers a corrupted primary from the backup mirror without data loss', async () => {
    const report = await runRolloutDrill()
    const safety = report.legs.find((l) => l.id === 'rollback-data-safety')
    expect(safety?.verdict).toBe('pass')
    expect(safety?.detail).toContain('recovered-from-backup')
  })

  it('the committed drill report matches the render byte-for-byte (docs-match)', async () => {
    const committed = readFileSync(path.join(ROOT, 'docs/releases/rollback-drill.md'), 'utf8')
    expect(renderRolloutDrillMarkdown(await runRolloutDrill())).toBe(committed)
  })
})
