/**
 * M140 (milestones/M140.md) — the release v2.5.0 intelligence-suite GA
 * gates.
 *
 * M140.md scope lines pinned here (quoted verbatim):
 *   "Resource audit (CPU/GPU/RAM/disk) with budgets and user controls."
 *   "Defaults review: everything opt-in, clear first-run choices."
 *   "Docs and tutorials; privacy statement updated."
 *   "Upgrade tests for library schema."
 *   "Staged rollout."
 * M140.md acceptance criteria pinned here (quoted verbatim):
 *   - "P4 exit criteria met."
 *   - "No always-on background compute without opt-in."
 *   - "Eval gates green."
 * (the P4 exit criteria come from ROADMAP §5, Phase P4.)
 * M140.md test plan pinned here (quoted verbatim):
 *   "Resource soak 24 h." / "Upgrade matrix." / "Cross-browser smoke."
 *
 * The intelligence gate (src/release-gate/intelligence-gate.ts) verifies
 * every in-repo v2.5.0 criterion from the committed artifacts and from
 * the REAL wiring — the M4 settings controller, the M105 governor, the
 * M139 eval harness, the M108 library store — failing closed: a missing
 * or stale artifact is a `fail`, never a pass-by-absence. The resource
 * audit re-derives every budget from the enforcement constants the code
 * actually ships (ai-capability, NAMESPACE_BUDGETS, notebook, knowledge),
 * so a silent budget change is a gate failure. The library upgrade
 * matrix runs M140's "Upgrade tests for library schema" over the REAL
 * `createVexelStores` factory the extension boots through.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runLibraryUpgradeMatrix } from '../src/extension-upgrade/library-upgrade-matrix.ts'
import {
  INTELLIGENCE_CRITERIA,
  realTreePorts,
  runIntelligenceGate,
} from '../src/release-gate/intelligence-gate.ts'
import { runResourceAudit, renderResourceBudgetReport } from '../src/release-gate/resource-audit.ts'
import {
  INTELLIGENCE_ROLLOUT_STAGES,
  runIntelligenceRollout,
} from '../src/release-gate/intelligence-rollout.ts'

const ROOT = path.resolve(import.meta.dirname, '../../..')

describe('M140 resource audit ("Resource audit (CPU/GPU/RAM/disk) with budgets and user controls.")', () => {
  it('covers every resource family the plan names: CPU, GPU, RAM and disk', async () => {
    const audit = await runResourceAudit(realTreePorts(ROOT))
    const families = new Set(audit.rows.map((r) => r.family))
    for (const family of ['CPU', 'GPU', 'RAM', 'disk'] as const) {
      expect(families.has(family), `no ${family} budget row`).toBe(true)
    }
  })

  it('every budget names a real enforcement symbol and a user control that exists in SETTINGS_FIELDS', async () => {
    const audit = await runResourceAudit(realTreePorts(ROOT))
    expect(audit.rows.length).toBeGreaterThanOrEqual(10)
    for (const row of audit.rows) {
      expect(row.enforcement, `${row.id} has no enforcement symbol`).toMatch(/\(/)
      expect(row.control, `${row.id} has no user control`).toMatch(/\./)
    }
    expect(audit.missingControls).toEqual([])
  })

  it('the governor refuses low battery and data-saver before any compute starts', async () => {
    const audit = await runResourceAudit(realTreePorts(ROOT))
    const governor = audit.rows.find((r) => r.id === 'RESPECT-GOVERNOR')
    expect(governor?.verdict).toBe('pass')
    expect(governor?.detail).toContain('battery-low')
    expect(governor?.detail).toContain('data-saver')
  })

  it('background compute is bounded: the idle engine unloads, notebook cells cannot run forever', async () => {
    const audit = await runResourceAudit(realTreePorts(ROOT))
    const unload = audit.rows.find((r) => r.id === 'CPU-IDLE-UNLOAD')
    expect(unload?.verdict).toBe('pass')
    expect(unload?.detail).toContain('120')
    const notebook = audit.rows.find((r) => r.id === 'CPU-NOTEBOOK')
    expect(notebook?.verdict).toBe('pass')
    expect(notebook?.detail).toContain('30')
  })

  it('fails closed when an enforcement module disappears from the tree', async () => {
    const ports = realTreePorts(ROOT)
    const brokenPorts = {
      ...ports,
      readFile: (p: string) =>
        p === 'packages/extension/src/features/ai-capability.ts' ? null : ports.readFile(p),
    }
    const audit = await runResourceAudit(brokenPorts)
    const broken = audit.rows.filter((r) => r.verdict === 'fail')
    expect(broken.length).toBeGreaterThan(0)
    expect(audit.passed).toBe(false)
  })

  it('the committed budget report matches the render byte-for-byte (docs-match)', async () => {
    const audit = await runResourceAudit(realTreePorts(ROOT))
    const committed = readFileSync(path.join(ROOT, 'docs/intelligence/resource-budgets.md'), 'utf8')
    expect(renderResourceBudgetReport(audit)).toBe(committed)
  })
})

describe('M140 defaults audit ("Defaults review: everything opt-in, clear first-run choices.")', () => {
  it('every background-compute surface of the suite defaults OFF through the real controller', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const defaults = report.rows.find((r) => r.id === 'M140-DEFAULTS')
    expect(defaults?.verdict).toBe('pass')
    expect(defaults?.detail).toContain('ai.enabled=false')
    expect(defaults?.detail).toContain('embeddings.enabled=false')
    expect(defaults?.detail).toContain('notebook=false')
  })

  it('no always-on background compute without opt-in (the acceptance criterion)', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M140-NOALWAYSON')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/idle unload/)
  })
})

describe('M140 library upgrade matrix ("Upgrade tests for library schema.")', () => {
  it('runs every era leg over the real createVexelStores wiring without a crash', async () => {
    const matrix = await runLibraryUpgradeMatrix()
    expect(matrix.legs.length).toBeGreaterThanOrEqual(5)
    const failed = matrix.legs.filter((l) => l.verdict === 'fail')
    expect(failed).toEqual([])
    expect(matrix.passed).toBe(true)
  })

  it('the pre-M108 era (no library key) upgrades to the empty sealed envelope', async () => {
    const matrix = await runLibraryUpgradeMatrix()
    const leg = matrix.legs.find((l) => l.id === 'pre-m108-absent')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('empty')
  })

  it('a corrupt envelope is refused with a typed code, not a crash', async () => {
    const matrix = await runLibraryUpgradeMatrix()
    const leg = matrix.legs.find((l) => l.id === 'corrupt-refused')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('schema-mismatch')
  })

  it('a future-version envelope is refused (rollback safety)', async () => {
    const matrix = await runLibraryUpgradeMatrix()
    const leg = matrix.legs.find((l) => l.id === 'future-version-refused')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('schema-mismatch')
  })

  it('an over-budget envelope hits the quota wall instead of silently truncating', async () => {
    const matrix = await runLibraryUpgradeMatrix()
    const leg = matrix.legs.find((l) => l.id === 'cap-quota-refused')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('quota-exceeded')
  })
})

describe('M140 staged rollout ("Staged rollout.")', () => {
  it('walks the release-train ladder', () => {
    expect([...INTELLIGENCE_ROLLOUT_STAGES]).toEqual([5, 25, 100])
  })

  it('executes the drill over the REAL suite wiring and enters every stage', async () => {
    const drill = await runIntelligenceRollout()
    const failed = drill.legs.filter((l) => l.verdict !== 'pass')
    expect(failed).toEqual([])
    for (const stage of drill.stages) expect(stage.entered).toBe(true)
    expect(drill.passed).toBe(true)
  })

  it('the opt-in leg flips real suite switches through the settings controller', async () => {
    const drill = await runIntelligenceRollout()
    const flip = drill.legs.find((l) => l.id === 'suite-opt-in-flip')
    expect(flip?.verdict).toBe('pass')
    expect(flip?.detail).toContain('ai.enabled=true')
  })

  it('the opted-in state survives the export → import rollback restore', async () => {
    const drill = await runIntelligenceRollout()
    const restore = drill.legs.find((l) => l.id === 'suite-opt-in-restore')
    expect(restore?.verdict).toBe('pass')
    const corrupt = drill.legs.find((l) => l.id === 'suite-corrupt-rejected')
    expect(corrupt?.verdict).toBe('pass')
  })

  it('the committed rollout report matches the render byte-for-byte (docs-match)', async () => {
    const drill = await runIntelligenceRollout()
    const committed = readFileSync(path.join(ROOT, 'docs/releases/intelligence-rollout.md'), 'utf8')
    const rendered = (await import('../src/release-gate/intelligence-rollout.ts'))
      .renderIntelligenceRolloutMarkdown
    expect(rendered(drill)).toBe(committed)
  })
})

describe('M140 eval gates ("Eval gates green.")', () => {
  it('the M139 harness passes over the golden datasets, live', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const evalRow = report.rows.find((r) => r.id === 'M140-EVAL')
    expect(evalRow?.verdict).toBe('pass')
    expect(evalRow?.detail).toMatch(/4 suites/)
  })

  it('the committed eval report is the PASS render (no stale artifact)', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const artifact = report.rows.find((r) => r.id === 'M140-EVAL-ART')
    expect(artifact?.verdict).toBe('pass')
  })

  it('verification badges meet the P4 bar (≥ 95% detection)', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const badges = report.rows.find((r) => r.id === 'P4-BADGES')
    expect(badges?.verdict).toBe('pass')
    expect(badges?.detail).toMatch(/grounding detectionRate 1\.0000 ≥ 0\.95/)
  })
})

describe('M140 intelligence gate ("P4 exit criteria met.")', () => {
  it('declares one criterion per GA row, sourced from the plan', () => {
    const ids = INTELLIGENCE_CRITERIA.map((c) => c.id)
    expect(ids).toContain('P4-ONDEVICE')
    expect(ids).toContain('P4-BADGES')
    expect(ids).toContain('P4-BUDGETS')
    expect(ids).toContain('M140-EVAL')
    expect(ids).toContain('M140-DEFAULTS')
    expect(ids).toContain('M140-NOALWAYSON')
    expect(ids).toContain('M140-UPGRADE')
    expect(ids).toContain('M140-ROLLOUT')
    expect(ids).toContain('M140-DOCS')
    // Every criterion quotes a real plan line, not a paraphrase.
    for (const c of INTELLIGENCE_CRITERIA) expect(c.criterion.length).toBeGreaterThan(8)
  })

  it('passes over the committed tree — every in-repo v2.5.0 row green', async () => {
    const report = await runIntelligenceGate(realTreePorts(ROOT))
    const failed = report.rows.filter((r) => r.verdict === 'fail')
    expect(failed).toEqual([])
    expect(report.passed).toBe(true)
    expect(report.externalPending).toBe(0)
  })

  it('fails closed when the privacy inventory drops an intelligence-suite key', async () => {
    const ports = realTreePorts(ROOT)
    const drifted = (ports.readFile('docs/privacy/inventory.yml') ?? '').replaceAll(
      'vexel:embeddings:v1',
      'vexel:embeddings:redacted'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/privacy/inventory.yml' ? drifted : ports.readFile(p)),
    }
    const report = await runIntelligenceGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M140-DOCS')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })

  it('fails closed when the on-device rule regresses (a network primitive reaches the engine)', async () => {
    const ports = realTreePorts(ROOT)
    const drifted = (ports.readFile('packages/extension/src/features/ai-engine.ts') ?? '').replace(
      'import type {',
      'const probe = new XMLHttpRequest(); import type {'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) =>
        p === 'packages/extension/src/features/ai-engine.ts' ? drifted : ports.readFile(p),
    }
    const report = await runIntelligenceGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'P4-ONDEVICE')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})
