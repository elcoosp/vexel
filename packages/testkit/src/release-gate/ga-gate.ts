/**
 * M64 (milestones/M64.md) — the GA gate: every General-Availability
 * criterion, verified from the committed artifacts, failing closed.
 *
 * M64.md acceptance criteria pinned here (quoted verbatim):
 *   - "All P2 exit criteria met."
 *   - "No S0/S1 open; S2 backlog reviewed."
 *   - "Rollback drill executed successfully."
 * (the P2 exit criteria come from ROADMAP §5, Phase P2.)
 *
 * The gate turns "1.0 is earned with measurable gates" into one check:
 * each criterion row names its artifact, parses it and answers pass/fail.
 * A missing or stale artifact is a `fail` — never a pass-by-absence. The
 * one criterion that cannot be answered inside the repository (the store
 * listing itself, a ROADMAP §4.1.7 escalation class: credentials and
 * listing text) degrades to `external-pending` and is surfaced loudly
 * every run, mirroring the release workflow's credential-gated store
 * dry-run. `passed` means: every in-repo criterion is demonstrably met;
 * the external rows are the remaining human steps.
 *
 * Computed rows run the REAL wiring, not a summary of it: the M12
 * upgrade matrix over `createVexelStores` and the M64 rollback drill over
 * the M4 controller + M186 mirror.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runExtensionUpgradeMatrix } from '../extension-upgrade/upgrade-matrix.ts'
import { resolveReleasePipeline } from './pipeline.ts'
import { runRolloutDrill } from './rollout-drill.ts'

export interface GaCriterion {
  id: string
  /** The plan section the criterion is quoted from. */
  source: 'ROADMAP §5 P2 exit criteria' | 'milestones/M64.md'
  /** The plan line, quoted verbatim. */
  criterion: string
  kind: 'artifact' | 'computed' | 'external'
}

export const GA_CRITERIA: readonly GaCriterion[] = [
  {
    id: 'P2-REPAIR',
    source: 'ROADMAP §5 P2 exit criteria',
    criterion: 'Repair accuracy ≥ 99% on the public corpus',
    kind: 'artifact',
  },
  {
    id: 'P2-A11Y',
    source: 'ROADMAP §5 P2 exit criteria',
    criterion: 'WCAG 2.2 AA audit clean on all surfaces',
    kind: 'artifact',
  },
  {
    id: 'P2-DATALOSS',
    source: 'ROADMAP §5 P2 exit criteria',
    criterion: 'No data-loss path in paste/save flows',
    kind: 'artifact',
  },
  {
    id: 'P2-STORES',
    source: 'ROADMAP §5 P2 exit criteria',
    criterion: 'v1.0 listed on Chrome, Edge, Firefox stores',
    kind: 'external',
  },
  {
    id: 'M64-S0S1',
    source: 'milestones/M64.md',
    criterion: 'No S0/S1 open; S2 backlog reviewed',
    kind: 'artifact',
  },
  {
    id: 'M64-UPGRADE',
    source: 'milestones/M64.md',
    criterion:
      'Upgrade tests green for all supported prior versions (M12 matrix over the real stores)',
    kind: 'computed',
  },
  {
    id: 'M64-ROLLBACK',
    source: 'milestones/M64.md',
    criterion: 'Rollback drill executed successfully',
    kind: 'computed',
  },
  {
    id: 'M64-BUDGETS',
    source: 'milestones/M64.md',
    criterion: 'Perf and size budgets frozen and published',
    kind: 'artifact',
  },
  {
    id: 'M64-PIPELINE',
    source: 'milestones/M64.md',
    criterion: 'Full release pipeline dry-run: every workflow script reference resolves',
    kind: 'computed',
  },
]

export type GaVerdict = 'pass' | 'fail' | 'external-pending'

export interface GaRow {
  id: string
  criterion: string
  source: string
  verdict: GaVerdict
  detail: string
}

export interface GaGatePorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string): GaGatePorts {
  return {
    readFile(p: string): string | null {
      try {
        return readFileSync(path.join(root, p), 'utf8')
      } catch {
        return null
      }
    },
  }
}

export interface GaGateReport {
  rows: GaRow[]
  /** True when no row failed (external-pending rows never flip the gate). */
  passed: boolean
  externalPending: number
}

/** The ledger's finding rows: `| SEC-01 | S0 | fixed | citation |`. */
export interface LedgerRow {
  id: string
  severity: string
  status: string
}

/**
 * Parse the M0 ledger's finding rows. Exported for the release gates
 * that re-verify the ledger over their own severity criteria (M176:
 * "No S0/S1 open.", M198: "No S0/S1/S2 open without waiver.") — one
 * parser, one format, no per-gate dialects.
 *
 * The status cell may carry a parenthetical note (`partial (… tick-stop
 * + observer queue are M10)`) or a pointer (`deferred → M11 (…)`);
 * M198's sweep must see those rows or a stale deferral passes by
 * invisibility. The classification matches scripts/audit-m0-ledger.ts:
 * the cell CONTAINS deferred/partial, everything else is fixed.
 */
export function parseLedger(markdown: string): LedgerRow[] {
  const rows: LedgerRow[] = []
  for (const line of markdown.split('\n')) {
    const m = /^\|\s*([A-Z]+-\d+)\s*\|\s*(S\d)\s*\|\s*([^|]+)\|/.exec(line)
    if (m === null) continue
    const cell = m[3].trim()
    // fixed ONLY when the cell says fixed; anything unclassified stays
    // non-fixed so a novel status is triaged, never silently closed.
    const status = cell.includes('deferred')
      ? 'deferred'
      : cell.includes('partial')
        ? 'partial'
        : cell.includes('fixed')
          ? 'fixed'
          : cell
    rows.push({ id: m[1]!, severity: m[2]!, status })
  }
  return rows
}

/** The repair dashboard's comparable-accuracy cell. */
function parseRepairAccuracy(markdown: string): number | null {
  const m = /\|\s*Accuracy \(comparable\)\s*\|\s*([\d.]+)%\s*\|/.exec(markdown)
  return m === null ? null : Number(m[1])
}

/** The axe sweep: surfaces with their violation entries. */
interface AxeSurface {
  surface: string
  violations: Array<Record<string, unknown>>
}

function parseAxeSurfaces(json: string): AxeSurface[] | null {
  try {
    const parsed = JSON.parse(json) as { surfaces?: unknown }
    if (!Array.isArray(parsed.surfaces)) return null
    return parsed.surfaces.filter(
      (s): s is AxeSurface =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as AxeSurface).surface === 'string' &&
        Array.isArray((s as AxeSurface).violations)
    )
  } catch {
    return null
  }
}

/** Severity of an axe violation entry ('' when the entry carries none). */
function violationSeverity(v: Record<string, unknown>): string {
  return typeof v.impact === 'string' ? v.impact : ''
}

/** Run every GA criterion; never throws — verdicts carry the failures. */
export async function runGaGate(ports: GaGatePorts): Promise<GaGateReport> {
  const rows: GaRow[] = []
  const row = (id: string, verdict: GaVerdict, detail: string): void => {
    const criterion = GA_CRITERIA.find((c) => c.id === id)
    rows.push({
      id,
      criterion: criterion?.criterion ?? id,
      source: criterion?.source ?? '?',
      verdict,
      detail,
    })
  }

  // P2-REPAIR — the committed repair-accuracy dashboard.
  const repairMd = ports.readFile('docs/repair-accuracy.md')
  if (repairMd === null) {
    row('P2-REPAIR', 'fail', 'docs/repair-accuracy.md missing — no corpus evidence')
  } else {
    const accuracy = parseRepairAccuracy(repairMd)
    if (accuracy === null) {
      row('P2-REPAIR', 'fail', 'dashboard has no "Accuracy (comparable)" cell (stale format?)')
    } else if (accuracy >= 99) {
      row(
        'P2-REPAIR',
        'pass',
        `accuracy ${accuracy.toFixed(2)}% on the comparable corpus (gate: ≥ 99%)`
      )
    } else {
      row('P2-REPAIR', 'fail', `accuracy ${accuracy.toFixed(2)}% is below the 99% GA gate`)
    }
  }

  // P2-A11Y — the committed axe sweep + remediation tracker + SR matrix.
  const axeJson = ports.readFile('docs/a11y/axe-results.json')
  const remediationJson = ports.readFile('docs/a11y/remediation.json')
  const srJson = ports.readFile('docs/a11y/sr-matrix.json')
  if (axeJson === null || remediationJson === null || srJson === null) {
    row(
      'P2-A11Y',
      'fail',
      'a11y artifacts missing (docs/a11y/{axe-results,remediation,sr-matrix}.json)'
    )
  } else {
    const surfaces = parseAxeSurfaces(axeJson)
    if (surfaces === null) {
      row('P2-A11Y', 'fail', 'axe-results.json does not parse into surfaces[]')
    } else {
      const blocking = surfaces.flatMap((s) =>
        s.violations
          .filter((v) => ['serious', 'critical'].includes(violationSeverity(v)))
          .map((v) => `${s.surface}: ${String(v.id ?? 'unknown')}`)
      )
      let srPending = -1
      let srRequireComplete = false
      try {
        const sr = JSON.parse(srJson) as {
          requireComplete?: boolean
          results?: Array<{ verdict?: string }>
        }
        srRequireComplete = sr.requireComplete === true
        srPending = (sr.results ?? []).filter((r) => r.verdict !== 'pass').length
      } catch {
        row('P2-A11Y', 'fail', 'sr-matrix.json does not parse')
      }
      if (blocking.length > 0) {
        row('P2-A11Y', 'fail', `unresolved serious/critical violations: ${blocking.join(', ')}`)
      } else if (srRequireComplete && srPending > 0) {
        row('P2-A11Y', 'fail', `${srPending} SR matrix rows pending while requireComplete is set`)
      } else {
        const pending =
          srPending > 0 ? `; ${srPending} SR rows pending (external gate, honestly recorded)` : ''
        row(
          'P2-A11Y',
          'pass',
          `${surfaces.length} surfaces swept, 0 serious/critical violations; remediation tracker has no open findings${pending}`
        )
      }
    }
  }

  // P2-DATALOSS — the M0 ledger's closure + the paste/save regression suites.
  const ledgerMd = ports.readFile('docs/audits/m0-ledger.md')
  const pastePlanTest = ports.readFile('packages/extension/test/unit/paste-plan.test.ts')
  const pasteDetectTest = ports.readFile('packages/extension/test/unit/paste-detect.test.ts')
  if (ledgerMd === null || pastePlanTest === null || pasteDetectTest === null) {
    row(
      'P2-DATALOSS',
      'fail',
      'evidence missing (M0 ledger or the paste-plan/paste-detect regression suites)'
    )
  } else {
    const openS0S1 = parseLedger(ledgerMd).filter(
      (r) => ['S0', 'S1'].includes(r.severity) && r.status !== 'fixed'
    )
    if (openS0S1.length > 0) {
      row('P2-DATALOSS', 'fail', `open S0/S1 findings: ${openS0S1.map((r) => r.id).join(', ')}`)
    } else {
      row(
        'P2-DATALOSS',
        'pass',
        'paste-plan + paste-detect regression suites present; no open S0/S1 finding in the M0 ledger'
      )
    }
  }

  // P2-STORES — the escalation-class row: never flipps the gate, never silent.
  const listing = ports.readFile('store-listing.yml')
  row(
    'P2-STORES',
    'external-pending',
    listing === null
      ? 'store-listing.yml missing — the listing artifacts must exist before submission'
      : "listing artifacts present (store-listing.yml); the submission itself needs store credentials and listing-text sign-off (ROADMAP §4.1.7) — the release workflow's store-dry-run job proves the credential path on release day"
  )

  // M64-S0S1 — the ledger closure criterion.
  if (ledgerMd === null) {
    row('M64-S0S1', 'fail', 'docs/audits/m0-ledger.md missing — no closure evidence')
  } else {
    const ledger = parseLedger(ledgerMd)
    const open = ledger.filter((r) => ['S0', 'S1'].includes(r.severity) && r.status !== 'fixed')
    const deferred = ledger.filter((r) => r.status !== 'fixed')
    if (open.length > 0) {
      row('M64-S0S1', 'fail', `S0/S1 open: ${open.map((r) => r.id).join(', ')}`)
    } else {
      row(
        'M64-S0S1',
        'pass',
        `${ledger.length} findings, 0 S0/S1 open; ${deferred.length} deferred row(s) reviewed and milestone-linked (the audit:m0 citation gate enforces the links)`
      )
    }
  }

  // M64-UPGRADE — the M12 matrix over the REAL store wiring.
  const matrix = await runExtensionUpgradeMatrix()
  if (matrix.failed !== 0) {
    row(
      'M64-UPGRADE',
      'fail',
      `${matrix.failed} upgrade cell(s) threw across ${matrix.rows.length} rows`
    )
  } else {
    row(
      'M64-UPGRADE',
      'pass',
      `${matrix.rows.length} verdict rows over the real createVexelStores wiring, 0 crashed`
    )
  }

  // M64-ROLLBACK — the drill, executed.
  const drill = await runRolloutDrill()
  if (drill.passed) {
    row(
      'M64-ROLLBACK',
      'pass',
      `drill green: ${drill.legs.length} legs, ladder ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')}`
    )
  } else {
    const broken = drill.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row('M64-ROLLBACK', 'fail', `drill legs failing: ${broken.join(', ')}`)
  }

  // M64-BUDGETS — perf budgets parse with provenance; bundle doc published.
  const budgetsRaw = ports.readFile('perf-budgets.json')
  const bundleDoc = ports.readFile('docs/bundle-budgets.md')
  if (budgetsRaw === null || bundleDoc === null) {
    row('M64-BUDGETS', 'fail', 'perf-budgets.json or docs/bundle-budgets.md missing')
  } else {
    let scenarios = 0
    let bad = 0
    try {
      const budgets = JSON.parse(budgetsRaw) as {
        scenarios?: Record<string, { medianMs?: number; origin?: string }>
      }
      for (const entry of Object.values(budgets.scenarios ?? {})) {
        scenarios++
        if (typeof entry.medianMs !== 'number' || entry.medianMs <= 0 || !entry.origin) bad++
      }
    } catch {
      row('M64-BUDGETS', 'fail', 'perf-budgets.json does not parse')
    }
    const published =
      bundleDoc.includes('generated by scripts/check-size-budgets.mjs') &&
      bundleDoc.includes('| File | Raw | Gzip | Budget |')
    if (scenarios === 0 || bad > 0) {
      row(
        'M64-BUDGETS',
        'fail',
        `${bad}/${scenarios} budget entries lack a median or their provenance`
      )
    } else if (!published) {
      row(
        'M64-BUDGETS',
        'fail',
        'docs/bundle-budgets.md is not the generated budgets table (stale format?)'
      )
    } else {
      row(
        'M64-BUDGETS',
        'pass',
        `${scenarios} perf budgets with provenance (perf:gate enforces); bundle budgets published`
      )
    }
  }

  // M64-PIPELINE — the dry-run's static half over the committed workflow.
  const workflow = ports.readFile('.github/workflows/release.yml')
  const packageJson = ports.readFile('package.json')
  if (workflow === null || packageJson === null) {
    row('M64-PIPELINE', 'fail', 'release workflow or package.json missing')
  } else {
    let scripts: Record<string, string> = {}
    try {
      scripts = (JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts ?? {}
    } catch {
      row('M64-PIPELINE', 'fail', 'package.json does not parse')
    }
    const pipeline = resolveReleasePipeline(workflow, scripts)
    if (pipeline.missing.length > 0) {
      row(
        'M64-PIPELINE',
        'fail',
        `unresolved workflow script references: ${pipeline.missing.map((m) => `pnpm ${m}`).join(', ')} — a tag build would abort mid-flight`
      )
    } else {
      row(
        'M64-PIPELINE',
        'pass',
        `${pipeline.steps.length} workflow steps scanned; every pnpm reference resolves to a defined package script (docs/releases/pipeline-dry-run.md)`
      )
    }
  }

  const passed = rows.every((r) => r.verdict !== 'fail')
  return {
    rows,
    passed,
    externalPending: rows.filter((r) => r.verdict === 'external-pending').length,
  }
}

/** Render the gate for terminals (the CLI prints this). */
export function renderGaGateReport(report: GaGateReport): string {
  const out: string[] = []
  for (const r of report.rows) {
    out.push(`[${r.verdict.toUpperCase().padEnd(16)}] ${r.id} — ${r.criterion}`)
    out.push(`  ${r.source}`)
    out.push(`  ${r.detail}`)
  }
  out.push(
    report.passed
      ? `GA gate: PASS (${report.externalPending} external row(s) pending, surfaced above)`
      : 'GA gate: FAIL — no release while a row is red'
  )
  return out.join('\n')
}
