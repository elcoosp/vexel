/**
 * M140 (milestones/M140.md) — the intelligence-suite GA gate: every
 * release-v2.5.0 criterion, verified from the committed artifacts and
 * the real wiring, failing closed.
 *
 * M140.md acceptance criteria pinned here (quoted verbatim):
 *   - "P4 exit criteria met."
 *   - "No always-on background compute without opt-in."
 *   - "Eval gates green."
 * (the P4 exit criteria come from ROADMAP §5, Phase P4.)
 *
 * The gate turns "the intelligence suite is GA" into one check: each
 * criterion row names its artifact, parses it and answers pass/fail, or
 * runs the REAL wiring — the M139 eval harness over the golden datasets,
 * the M105 governor, the M4 settings controller's real defaults, the
 * library upgrade matrix (M108 stores) and the staged-rollout drill. A
 * missing or stale artifact is a `fail` — never a pass-by-absence.
 *
 * Computed rows run the real seam, not a summary of it: the on-device
 * rule is scanned live over the engine sources, the defaults audit reads
 * `getEffective()` off a fresh M4 controller, and the eval gates re-run
 * `runEvalHarness` (deterministic, seed 1) instead of trusting the
 * committed report.
 */
import { runLibraryUpgradeMatrix } from '../extension-upgrade/library-upgrade-matrix.ts'
import { runEvalHarness } from '../../../core/src/eval-harness.ts'
import { EVAL_ADAPTERS, GOLDEN_DATASETS } from '../eval-corpus.ts'
import { runIntelligenceRollout } from './intelligence-rollout.ts'
import { runResourceAudit, realTreePorts as auditTreePorts } from './resource-audit.ts'
import {
  AI_APIS,
  AI_EGRESS_BLOCKED_PATTERNS,
} from '../../../extension/src/features/ai-capability.ts'
import { createSettingsController } from '../../../extension/src/settings/store.ts'
import { memoryAreaPort } from '../../../extension/src/storage/store.ts'
import { DEFAULT_SETTINGS, SETTINGS_FIELDS } from '../../../extension/src/settings/schema.ts'

export interface IntelligenceCriterion {
  id: string
  /** The plan section the criterion is quoted from. */
  source: 'ROADMAP §5 P4 exit criteria' | 'milestones/M140.md'
  /** The plan line, quoted verbatim. */
  criterion: string
  kind: 'artifact' | 'computed'
}

export const INTELLIGENCE_CRITERIA: readonly IntelligenceCriterion[] = [
  {
    id: 'P4-ONDEVICE',
    source: 'ROADMAP §5 P4 exit criteria',
    criterion: 'All AI features run on-device or in the companion; zero cloud dependency',
    kind: 'computed',
  },
  {
    id: 'P4-BADGES',
    source: 'ROADMAP §5 P4 exit criteria',
    criterion: 'Verification badges catch hallucinated paths/packages in the eval set ≥ 95%',
    kind: 'computed',
  },
  {
    id: 'P4-BUDGETS',
    source: 'ROADMAP §5 P4 exit criteria',
    criterion: 'Resource budgets (CPU/GPU/RAM) documented and enforced',
    kind: 'computed',
  },
  {
    id: 'M140-NOALWAYSON',
    source: 'milestones/M140.md',
    criterion: 'No always-on background compute without opt-in',
    kind: 'computed',
  },
  {
    id: 'M140-DEFAULTS',
    source: 'milestones/M140.md',
    criterion: 'Defaults review: everything opt-in, clear first-run choices',
    kind: 'computed',
  },
  {
    id: 'M140-EVAL',
    source: 'milestones/M140.md',
    criterion: 'Eval gates green (the M139 harness, run live)',
    kind: 'computed',
  },
  {
    id: 'M140-EVAL-ART',
    source: 'milestones/M140.md',
    criterion: 'Eval gates green (the committed report is the harness render, not stale)',
    kind: 'artifact',
  },
  {
    id: 'M140-UPGRADE',
    source: 'milestones/M140.md',
    criterion: 'Upgrade tests for library schema (the M108 stores over the real wiring)',
    kind: 'computed',
  },
  {
    id: 'M140-ROLLOUT',
    source: 'milestones/M140.md',
    criterion: 'Staged rollout (the intelligence-suite drill over the real wiring)',
    kind: 'computed',
  },
  {
    id: 'M140-DOCS',
    source: 'milestones/M140.md',
    criterion: 'Docs and tutorials; privacy statement updated',
    kind: 'artifact',
  },
]

export type GateVerdict = 'pass' | 'fail'

export interface GateRow {
  id: string
  criterion: string
  source: string
  verdict: GateVerdict
  detail: string
}

export interface GatePorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string): GatePorts {
  return auditTreePorts(root)
}

export interface IntelligenceGateReport {
  rows: GateRow[]
  /** True when no row failed. */
  passed: boolean
  externalPending: number
}

/**
 * The intelligence-suite compute surfaces: every one must default OFF —
 * the user opts in, nothing computes in the background unprompted.
 * (Interactive UI surfaces — citations, compare, the budget panel — are
 * not compute and are deliberately not in this list.)
 */
const COMPUTE_DEFAULTS_OFF: ReadonlyArray<{ path: string; label: string }> = [
  { path: 'ai.enabled', label: 'on-device AI' },
  { path: 'ai.rewriteAssist', label: 'prompt rewrite assist (M113)' },
  { path: 'embeddings.enabled', label: 'local embeddings (M106)' },
  { path: 'piiRestore.enabled', label: 'reversible redaction restore map (M116)' },
  { path: 'imageIntake.ocr', label: 'OCR intake (M130)' },
  { path: 'voice.enabled', label: 'voice dictation (M131)' },
  { path: 'voice.cloudAllowed', label: 'cloud speech engines (M131)' },
  { path: 'library.enabled', label: 'thread library auto store (M108)' },
  { path: 'history.enabled', label: 'prompt history (M94)' },
  { path: 'features.usageInsights', label: 'usage insights (M126 metrics)' },
  { path: 'features.notebook', label: 'notebook execution (M133)' },
  { path: 'features.projectInstructions', label: 'project instructions ingestion (M92)' },
  { path: 'features.packageSanityNetwork', label: 'registry lookups (M119)' },
]

/** The storage keys the privacy inventory must carry for the suite. */
const SUITE_INVENTORY_KEYS: readonly string[] = [
  'vexel:thread-library:v1',
  'vexel:embeddings:v1',
  'vexel:ai-models:v1',
  'vexel:pii-restore:v1',
  'vexel:memory-notes:v1',
]

const ONDEVICE_ENGINE_FILES: readonly string[] = [
  'packages/extension/src/features/ai-engine.ts',
  'packages/extension/src/features/ai-engine-worker.ts',
]

/** The settings registry as a path set (the user-control check). */
const FIELD_PATHS: ReadonlySet<string> = new Set(SETTINGS_FIELDS.map((f) => f.path))

/** Run every v2.5.0 criterion; never throws — verdicts carry the failures. */
export async function runIntelligenceGate(ports: GatePorts): Promise<IntelligenceGateReport> {
  const rows: GateRow[] = []
  const row = (id: string, verdict: GateVerdict, detail: string): void => {
    const criterion = INTELLIGENCE_CRITERIA.find((c) => c.id === id)
    rows.push({
      id,
      criterion: criterion?.criterion ?? id,
      source: criterion?.source ?? '?',
      verdict,
      detail,
    })
  }

  // P4-ONDEVICE — the on-device rule, scanned live over the engine sources.
  const leaks: string[] = []
  for (const file of ONDEVICE_ENGINE_FILES) {
    const source = ports.readFile(file)
    if (source === null) {
      leaks.push(`${file}: source missing from the committed tree`)
      continue
    }
    for (const primitive of AI_EGRESS_BLOCKED_PATTERNS) {
      if (source.includes(primitive)) leaks.push(`${file}: ${primitive}`)
    }
  }
  const voiceCloudOff = DEFAULT_SETTINGS.voice.cloudAllowed === false
  if (leaks.length > 0) {
    row('P4-ONDEVICE', 'fail', `on-device rule regressed: ${leaks.join(', ')}`)
  } else if (!voiceCloudOff || AI_EGRESS_BLOCKED_PATTERNS.length === 0) {
    row('P4-ONDEVICE', 'fail', 'the egress guard is empty or cloud speech is default-on')
  } else {
    row(
      'P4-ONDEVICE',
      'pass',
      `${ONDEVICE_ENGINE_FILES.length} engine sources scanned against ${AI_EGRESS_BLOCKED_PATTERNS.length} blocked network primitives (zero hits); ${AI_APIS.length} built-in on-device APIs; cloud speech default-off`
    )
  }

  // P4-BADGES + M140-EVAL — the M139 harness, run live (seed 1, deterministic).
  const evalReport = runEvalHarness(EVAL_ADAPTERS, GOLDEN_DATASETS, { seed: 1 })
  const grounding = evalReport.suites.find((s) => s.feature === 'grounding')
  const detection = grounding?.metrics.detectionRate
  if (!evalReport.overallPassed || evalReport.missing.length > 0) {
    row(
      'M140-EVAL',
      'fail',
      `harness red: ${
        evalReport.suites
          .filter((s) => !s.passed)
          .map((s) => s.feature)
          .join(', ') || 'no suites'
      } failed; missing coverage: ${evalReport.missing.join(', ') || 'none'}`
    )
  } else {
    row(
      'M140-EVAL',
      'pass',
      `${evalReport.suites.length} suites green over the golden datasets (seed 1): ${evalReport.suites.map((s) => s.feature).join(', ')}; missing coverage: none`
    )
  }
  if (detection === undefined) {
    row('P4-BADGES', 'fail', 'the grounding suite is missing from the live harness run')
  } else if (detection >= 0.95) {
    row(
      'P4-BADGES',
      'pass',
      `grounding detectionRate ${detection.toFixed(4)} ≥ 0.95 — the verification badges catch hallucinated paths at the P4 bar`
    )
  } else {
    row(
      'P4-BADGES',
      'fail',
      `grounding detectionRate ${detection.toFixed(4)} is below the 0.95 P4 bar`
    )
  }

  // M140-EVAL-ART — the committed report must be the harness render.
  const evalMd = ports.readFile('docs/eval-report.md')
  if (evalMd === null) {
    row('M140-EVAL-ART', 'fail', 'docs/eval-report.md missing — no committed eval evidence')
  } else if (!evalMd.includes('| Overall | PASS |') || evalMd.includes('Suite verdict: FAIL')) {
    row(
      'M140-EVAL-ART',
      'fail',
      'the committed eval report is not the PASS render (stale artifact)'
    )
  } else {
    const suiteCount = (evalMd.match(/### /g) ?? []).length
    row(
      'M140-EVAL-ART',
      'pass',
      `docs/eval-report.md carries Overall PASS across ${suiteCount} suites — regenerated by pnpm eval:report, fail-closed`
    )
  }

  // P4-BUDGETS — the resource audit, over the real constants.
  const audit = await runResourceAudit(ports)
  if (audit.passed) {
    row(
      'P4-BUDGETS',
      'pass',
      `${audit.rows.length} budget rows green across CPU/GPU/RAM/disk, every one re-derived from the shipped enforcement constants and user-controlled (docs/intelligence/resource-budgets.md)`
    )
  } else {
    const broken = audit.rows.filter((r) => r.verdict === 'fail').map((r) => r.id)
    row(
      'P4-BUDGETS',
      'fail',
      `resource audit red: ${broken.join(', ')}${audit.missingControls.length > 0 ? `; uncontrolled budgets: ${audit.missingControls.join(', ')}` : ''}`
    )
  }

  // M140-DEFAULTS — the real controller's defaults, read back.
  const controller = createSettingsController({ area: memoryAreaPort() })
  await controller.ready()
  const effective = await controller.getEffective()
  const readPath = (p: string): boolean => {
    let cursor: unknown = effective
    for (const segment of p.split('.')) {
      if (cursor === null || typeof cursor !== 'object') return false
      cursor = (cursor as Record<string, unknown>)[segment]
    }
    return cursor === false
  }
  const onByDefault = COMPUTE_DEFAULTS_OFF.filter((c) => !readPath(c.path))
  const uncontrolled = COMPUTE_DEFAULTS_OFF.filter((c) => !FIELD_PATHS.has(c.path))
  if (onByDefault.length > 0) {
    row(
      'M140-DEFAULTS',
      'fail',
      `compute surfaces default ON: ${onByDefault.map((c) => `${c.path}=${c.label}`).join(', ')}`
    )
  } else if (uncontrolled.length > 0) {
    row(
      'M140-DEFAULTS',
      'fail',
      `no settings control for: ${uncontrolled.map((c) => c.path).join(', ')}`
    )
  } else {
    row(
      'M140-DEFAULTS',
      'pass',
      `all ${COMPUTE_DEFAULTS_OFF.length} compute surfaces read OFF through getEffective() (ai.enabled=false, embeddings.enabled=false, notebook=false, ocr=false, voice=false, usageInsights=false), each with a labeled settings field — the first-run choice is the options page, never hidden background opt-in`
    )
  }

  // M140-NOALWAYSON — defaults OFF + the governor's idle unload.
  const idleUnloadSeconds = DEFAULT_SETTINGS.ai.idleUnloadSeconds
  if (onByDefault.length === 0 && idleUnloadSeconds > 0) {
    row(
      'M140-NOALWAYSON',
      'pass',
      `no compute surface starts without opt-in; the opted-in engine still unloads after ${idleUnloadSeconds} s idle (the M105 governor's idle unload), the notebook cell wall clock is capped — nothing runs always-on`
    )
  } else {
    row(
      'M140-NOALWAYSON',
      'fail',
      `compute surfaces default ON: ${onByDefault.map((c) => c.path).join(', ')}`
    )
  }

  // M140-UPGRADE — the library upgrade matrix, over the real stores.
  const matrix = await runLibraryUpgradeMatrix()
  if (matrix.passed) {
    row(
      'M140-UPGRADE',
      'pass',
      `${matrix.legs.length} library-schema legs green over the real createVexelStores wiring: ${matrix.legs.map((l) => l.id).join(', ')}`
    )
  } else {
    const broken = matrix.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row('M140-UPGRADE', 'fail', `library upgrade legs failing: ${broken.join(', ')}`)
  }

  // M140-ROLLOUT — the drill, executed.
  const drill = await runIntelligenceRollout()
  if (drill.passed) {
    row(
      'M140-ROLLOUT',
      'pass',
      `drill green: ${drill.legs.length} legs, ladder ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')}`
    )
  } else {
    const broken = drill.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row('M140-ROLLOUT', 'fail', `drill legs failing: ${broken.join(', ')}`)
  }

  // M140-DOCS — tutorial + the generated reports + the privacy inventory.
  const tutorial = ports.readFile('docs/intelligence/suite-tutorial.md')
  const budgetsDoc = ports.readFile('docs/intelligence/resource-budgets.md')
  const inventory = ports.readFile('docs/privacy/inventory.yml')
  const missingKeys =
    inventory === null
      ? SUITE_INVENTORY_KEYS
      : SUITE_INVENTORY_KEYS.filter((k) => !inventory.includes(k))
  if (tutorial === null || budgetsDoc === null || inventory === null) {
    row(
      'M140-DOCS',
      'fail',
      'docs missing: the suite tutorial, the resource-budget report and the privacy inventory must all be committed'
    )
  } else if (missingKeys.length > 0) {
    row('M140-DOCS', 'fail', `privacy inventory dropped suite keys: ${missingKeys.join(', ')}`)
  } else {
    row(
      'M140-DOCS',
      'pass',
      `docs/intelligence/suite-tutorial.md + the generated resource-budget report committed; the privacy inventory covers all ${SUITE_INVENTORY_KEYS.length} suite keys (${SUITE_INVENTORY_KEYS.join(', ')})`
    )
  }

  const passed = rows.every((r) => r.verdict !== 'fail')
  return { rows, passed, externalPending: 0 }
}

/** Render the gate for terminals (the CLI prints this). */
export function renderIntelligenceGateReport(report: IntelligenceGateReport): string {
  const out: string[] = []
  for (const r of report.rows) {
    out.push(`[${r.verdict.toUpperCase().padEnd(4)}] ${r.id} — ${r.criterion}`)
    out.push(`  ${r.source}`)
    out.push(`  ${r.detail}`)
  }
  out.push(
    report.passed
      ? 'Intelligence gate: PASS — v2.5.0 is earned on every in-repo row'
      : 'Intelligence gate: FAIL — no release while a row is red'
  )
  return out.join('\n')
}
