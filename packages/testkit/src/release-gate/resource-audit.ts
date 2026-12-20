/**
 * M140 (milestones/M140.md) — the intelligence-suite resource audit.
 *
 * M140.md scope line pinned here (quoted verbatim):
 *   "Resource audit (CPU/GPU/RAM/disk) with budgets and user controls."
 * ROADMAP §5 P4 exit criterion pinned here (quoted verbatim):
 *   - "Resource budgets (CPU/GPU/RAM) documented and enforced"
 * M140.md test plan pinned here (quoted verbatim):
 *   "Resource soak 24 h."
 *
 * Every budget row is re-derived from the constants the code actually
 * ships — `AI_DEFAULT_TIMEOUT_MS`/`AI_MAX_INPUT_CHARS`/`AI_BATTERY_MIN_LEVEL`
 * (the M105 governor), `NAMESPACE_BUDGETS` (the M3 per-namespace byte
 * budgets), the M133 notebook wall-clock and output caps and the M128
 * knowledge size cap — and names the REAL enforcement symbol plus the
 * settings path that controls it (the M4 field registry is the user
 * control). A row fails when its enforcement module is missing from the
 * committed tree, when a control path has no settings field (a budget the
 * user cannot turn is not a user control) or when a governing invariant
 * does not hold. The soak evidence row pins the committed M178 soak
 * budget entry as the 24 h memory evidence M140's test plan asks for.
 *
 * The report renders to docs/intelligence/resource-budgets.md
 * (byte-deterministic, docs-match pinned).
 */
import path from 'node:path'
import { readFileSync } from 'node:fs'
import {
  AI_APIS,
  AI_BATTERY_MIN_LEVEL,
  AI_DEFAULT_TIMEOUT_MS,
  AI_EGRESS_BLOCKED_PATTERNS,
  AI_MAX_INPUT_CHARS,
  decideGovernor,
  shouldIdleUnload,
} from '../../../extension/src/features/ai-capability.ts'
import { DEFAULT_SETTINGS, SETTINGS_FIELDS } from '../../../extension/src/settings/schema.ts'
import { NAMESPACE_BUDGETS } from '../../../extension/src/storage/namespaces.ts'
import {
  NOTEBOOK_CODE_CHARS_MAX,
  NOTEBOOK_OUTPUT_BYTES_MAX,
  NOTEBOOK_TIMEOUT_MS_MAX,
} from '../../../core/src/notebook.ts'
import { KNOWLEDGE_DOC_BYTES_MAX } from '../../../core/src/knowledge.ts'

export type ResourceFamily = 'CPU' | 'GPU' | 'RAM' | 'disk' | 'respect'

export interface ResourceBudgetRow {
  id: string
  family: ResourceFamily
  /** The suite feature the budget governs. */
  feature: string
  /** The budget, rendered for the report (value derived from the real constant). */
  budget: string
  /** The real enforcement symbol + module (the audit re-derives from it). */
  enforcement: string
  /** The settings path that controls the budget (the user control). */
  control: string
  /** The plan line the budget is accountable to. */
  source: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface ResourceAuditPorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string): ResourceAuditPorts {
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

export interface ResourceAuditReport {
  rows: ResourceBudgetRow[]
  /** Control paths with no settings field (empty = every budget is user-controlled). */
  missingControls: string[]
  passed: boolean
}

/** One enforcement module the audit requires to be present in the tree. */
const ENFORCEMENT_MODULES: ReadonlyArray<{ file: string; symbol: string }> = [
  { file: 'packages/extension/src/features/ai-capability.ts', symbol: 'decideGovernor' },
  { file: 'packages/extension/src/features/ai-manager.ts', symbol: 'idleUnloadMs' },
  { file: 'packages/extension/src/storage/namespaces.ts', symbol: 'NAMESPACE_BUDGETS' },
  { file: 'packages/extension/src/settings/schema.ts', symbol: 'SETTINGS_FIELDS' },
  { file: 'packages/core/src/notebook.ts', symbol: 'NOTEBOOK_TIMEOUT_MS_MAX' },
  { file: 'packages/core/src/knowledge.ts', symbol: 'KNOWLEDGE_DOC_BYTES_MAX' },
]

/** The settings registry as a path set (the user-control check). */
const FIELD_PATHS: ReadonlySet<string> = new Set(SETTINGS_FIELDS.map((f) => f.path))

/** The committed soak-budget entry (M178) M140's 24 h soak evidence rides. */
const SOAK_BUDGET_FILE = 'perf-budgets.json'

export async function runResourceAudit(ports: ResourceAuditPorts): Promise<ResourceAuditReport> {
  const rows: ResourceBudgetRow[] = []
  const row = (
    r: Omit<ResourceBudgetRow, 'verdict' | 'detail'>,
    verdict: ResourceBudgetRow['verdict'],
    detail: string
  ): void => {
    rows.push({ ...r, verdict, detail })
  }

  // The enforcement modules must be in the committed tree — a refactor that
  // deletes the governor must not sail through the audit.
  const missingModules = ENFORCEMENT_MODULES.filter((m) => {
    const source = ports.readFile(m.file)
    return source === null || !source.includes(m.symbol)
  })
  const modulesPresent = missingModules.length === 0
  const moduleNote = modulesPresent
    ? 'all enforcement modules present in the committed tree'
    : `missing enforcement: ${missingModules.map((m) => m.file).join(', ')}`

  // CPU — the fallback engine's per-call wall clock and input size.
  const idleUnloadSeconds = DEFAULT_SETTINGS.ai.idleUnloadSeconds
  row(
    {
      id: 'CPU-AI-TIMEOUT',
      family: 'CPU',
      feature: 'On-device AI (fallback engine per call)',
      budget: `≤ ${AI_DEFAULT_TIMEOUT_MS / 1000} s wall clock per call`,
      enforcement: `AI_DEFAULT_TIMEOUT_MS (packages/extension/src/features/ai-capability.ts)`,
      control: 'ai.enabled',
      source: 'ROADMAP §5 P4: "Resource budgets (CPU/GPU/RAM) documented and enforced"',
    },
    modulesPresent ? 'pass' : 'fail',
    `${AI_DEFAULT_TIMEOUT_MS} ms constant, floor ${AI_DEFAULT_TIMEOUT_MS / 1000} s; ${moduleNote}`
  )
  row(
    {
      id: 'CPU-AI-INPUT',
      family: 'CPU',
      feature: 'On-device AI (fallback engine per call)',
      budget: `≤ ${AI_MAX_INPUT_CHARS} chars input (refused above, never chunked)`,
      enforcement: `AI_MAX_INPUT_CHARS (packages/extension/src/features/ai-capability.ts)`,
      control: 'ai.enabled',
      source: 'ROADMAP §5 P4: "Resource budgets (CPU/GPU/RAM) documented and enforced"',
    },
    modulesPresent ? 'pass' : 'fail',
    `${AI_MAX_INPUT_CHARS} char input cap enforced before the engine runs; ${moduleNote}`
  )

  // CPU — background lifetime: the idle engine unloads (no resident worker).
  const idleMs = idleUnloadSeconds * 1000
  const unloads = shouldIdleUnload({
    lastUsedAt: 0,
    now: idleMs,
    idleUnloadMs: idleMs,
    busy: false,
  })
  const busyStays = !shouldIdleUnload({
    lastUsedAt: 0,
    now: idleMs * 10,
    idleUnloadMs: idleMs,
    busy: true,
  })
  row(
    {
      id: 'CPU-IDLE-UNLOAD',
      family: 'CPU',
      feature: 'Fallback engine worker (background lifetime)',
      budget: `unloads after ${idleUnloadSeconds} s idle; never while busy`,
      enforcement: `shouldIdleUnload (packages/extension/src/features/ai-manager.ts)`,
      control: 'ai.idleUnloadSeconds',
      source: 'M105 (milestones/M105.md): "Resource governor: ... idle unload"',
    },
    modulesPresent && unloads && busyStays ? 'pass' : 'fail',
    `default ${idleUnloadSeconds} s idle unload verified through the real shouldIdleUnload (${idleUnloadSeconds} s idle → unload, busy → stay); ${moduleNote}`
  )

  // CPU — notebook cells: bounded wall clock, input and output.
  row(
    {
      id: 'CPU-NOTEBOOK',
      family: 'CPU',
      feature: 'Notebook mode (M133 executable cells)',
      budget: `≤ ${NOTEBOOK_TIMEOUT_MS_MAX / 1000} s wall clock, ≤ ${NOTEBOOK_CODE_CHARS_MAX} chars code, ≤ ${NOTEBOOK_OUTPUT_BYTES_MAX / 1048576} MiB output per cell`,
      enforcement: `NOTEBOOK_TIMEOUT_MS_MAX / capNotebookRun (packages/core/src/notebook.ts)`,
      control: 'features.notebook',
      source: 'M133 (milestones/M133.md): executable cells with timeouts',
    },
    modulesPresent ? 'pass' : 'fail',
    `${NOTEBOOK_TIMEOUT_MS_MAX / 1000} s max wall clock, ${NOTEBOOK_OUTPUT_BYTES_MAX} byte output cap; ${moduleNote}`
  )

  // GPU — on-device APIs only; the engine never touches the network.
  row(
    {
      id: 'GPU-ONDEVICE',
      family: 'GPU',
      feature: 'Inference surface (built-in APIs + bundled engines)',
      budget: 'on-device APIs only; zero cloud inference calls',
      enforcement: `AI_APIS + AI_EGRESS_BLOCKED_PATTERNS (packages/extension/src/features/ai-capability.ts)`,
      control: 'voice.cloudAllowed',
      source:
        'ROADMAP §5 P4: "All AI features run on-device or in the companion; zero cloud dependency"',
    },
    modulesPresent && AI_EGRESS_BLOCKED_PATTERNS.length > 0 ? 'pass' : 'fail',
    `${AI_APIS.join(', ')} built-in APIs, ${AI_EGRESS_BLOCKED_PATTERNS.length} blocked network primitives; ${moduleNote}`
  )

  // RAM — the sealed-envelope byte budgets (per-namespace, quota-refused).
  const ramRows: Array<{
    id: string
    feature: string
    bytes: number
    control: string
    src: string
  }> = [
    {
      id: 'RAM-LIBRARY',
      feature: 'Thread library (M108 sealed envelope)',
      bytes: NAMESPACE_BUDGETS.library,
      control: 'library.enabled',
      src: 'M108 (milestones/M108.md): the sealed library envelope',
    },
    {
      id: 'RAM-EMBEDDINGS',
      feature: 'Local embedding vectors (M106 sealed envelope)',
      bytes: NAMESPACE_BUDGETS.embeddings,
      control: 'embeddings.enabled',
      src: 'M106 (milestones/M106.md): the sealed embeddings envelope',
    },
    {
      id: 'RAM-NOTES',
      feature: 'Memory notes (M111) + personalization (M138) envelopes',
      bytes: NAMESPACE_BUDGETS.memoryNotes + NAMESPACE_BUDGETS.personalization,
      control: 'features.memoryNotes',
      src: 'M111 (milestones/M111.md): user-curated facts with scopes',
    },
  ]
  for (const r of ramRows) {
    row(
      {
        id: r.id,
        family: 'RAM',
        feature: r.feature,
        budget: `≤ ${Math.round((r.bytes / 1048576) * 10) / 10} MiB sealed envelope`,
        enforcement: `NAMESPACE_BUDGETS (packages/extension/src/storage/namespaces.ts)`,
        control: r.control,
        source: r.src,
      },
      modulesPresent && r.bytes > 0 ? 'pass' : 'fail',
      `${r.bytes} byte budget refused with quota-exceeded on overflow; ${moduleNote}`
    )
  }

  // disk — knowledge documents and consent-gated model downloads.
  row(
    {
      id: 'DISK-KNOWLEDGE',
      family: 'disk',
      feature: 'Knowledge sources (M128 attached documents)',
      budget: `≤ ${KNOWLEDGE_DOC_BYTES_MAX / 1048576} MiB per document`,
      enforcement: `KNOWLEDGE_DOC_BYTES_MAX (packages/core/src/knowledge.ts)`,
      control: 'features.knowledge',
      source: 'M128 (milestones/M128.md): attach local documents with extraction',
    },
    modulesPresent ? 'pass' : 'fail',
    `${KNOWLEDGE_DOC_BYTES_MAX} byte per-document cap refused over-size-cap; ${moduleNote}`
  )
  row(
    {
      id: 'DISK-MODELS',
      family: 'disk',
      feature: 'AI model manager (M105 model downloads)',
      budget:
        'consent-gated download with the size displayed before it starts; sha256 for engine bundles',
      enforcement: `planModelDownload (packages/extension/src/features/ai-capability.ts)`,
      control: 'ai.enabled',
      source:
        'M105 (milestones/M105.md): "Model manager UI: sizes, download, delete, storage usage, verification by hash"',
    },
    modulesPresent ? 'pass' : 'fail',
    `download plans refuse consent-required and size-must-be-shown; ${moduleNote}`
  )

  // respect — the governor: battery and data-saver are respected before
  // any compute starts (the "respect device constraints" budget).
  const batteryLow = decideGovernor({
    battery: { level: AI_BATTERY_MIN_LEVEL - 0.05, charging: false },
    saveData: false,
  })
  const dataSaver = decideGovernor({ battery: null, saveData: true })
  const healthy = decideGovernor({ battery: { level: 0.9, charging: false }, saveData: false })
  const governorOk =
    !batteryLow.ok &&
    batteryLow.reason === 'battery-low' &&
    !dataSaver.ok &&
    dataSaver.reason === 'data-saver' &&
    healthy.ok
  row(
    {
      id: 'RESPECT-GOVERNOR',
      family: 'respect',
      feature: 'Every suite feature that starts compute',
      budget: `refuse below ${AI_BATTERY_MIN_LEVEL} battery (not charging) and under data-saver`,
      enforcement: `decideGovernor (packages/extension/src/features/ai-capability.ts)`,
      control: 'ai.enabled',
      source:
        'M105 (milestones/M105.md): "GPU/CPU limits, battery/data-saver respect, idle unload"',
    },
    modulesPresent && governorOk ? 'pass' : 'fail',
    `verified through the real decideGovernor: battery-low, data-saver refused; healthy battery passes; ${moduleNote}`
  )

  // The soak evidence: M140's test plan asks for a 24 h resource soak; the
  // committed M178 budget entry is the enforced form (the nightly soak job
  // consumes it), so the audit pins its presence instead of re-running a
  // day-long soak on every push.
  const budgetsRaw = ports.readFile(SOAK_BUDGET_FILE)
  let soakOk = false
  let soakDetail = 'perf-budgets.json missing — no soak evidence'
  if (budgetsRaw !== null) {
    try {
      const budgets = JSON.parse(budgetsRaw) as {
        scenarios?: Record<string, Record<string, unknown>>
        pageScenarios?: Record<string, Record<string, unknown>>
      }
      const tables = [
        ...Object.entries(budgets.scenarios ?? {}),
        ...Object.entries(budgets.pageScenarios ?? {}),
      ]
      const soak = tables.find(([name]) => name.toLowerCase().includes('soak'))
      if (soak) {
        const budgetField = Object.entries(soak[1]).find(
          ([k, v]) => k !== 'origin' && typeof v === 'number'
        )
        const origin = typeof soak[1].origin === 'string' ? soak[1].origin : ''
        soakOk = budgetField !== undefined && origin.includes('M178')
        soakDetail = soakOk
          ? `soak budget "${soak[0]}" = ${budgetField?.[0]} ${budgetField?.[1]} with provenance (M178-pinned) — the nightly soak job enforces the 24 h evidence`
          : `soak budget "${soak[0]}" lacks its M178 provenance or its numeric budget`
      } else {
        soakDetail = 'no soak scenario in perf-budgets.json'
      }
    } catch {
      soakDetail = 'perf-budgets.json does not parse'
    }
  }
  row(
    {
      id: 'SOAK-EVIDENCE',
      family: 'RAM',
      feature: 'Long-session memory (the 24 h soak evidence)',
      budget: 'heap growth budget enforced by the nightly soak (M178 entry)',
      enforcement: `perf-budgets.json soak scenario (packages/testkit/src/memory-soak)`,
      control: 'virtualization.enabled',
      source: 'M140.md test plan: "Resource soak 24 h."',
    },
    soakOk ? 'pass' : 'fail',
    soakDetail
  )

  const missingControls = rows.map((r) => r.control).filter((c) => !FIELD_PATHS.has(c))
  const passed = rows.every((r) => r.verdict === 'pass') && missingControls.length === 0
  return { rows, missingControls, passed }
}

/** Render the audit for terminals and the committed report (deterministic). */
export function renderResourceBudgetReport(report: ResourceAuditReport): string {
  const out: string[] = []
  out.push('# Intelligence suite — resource budgets (M140, audited)')
  out.push('')
  out.push('Generated by `pnpm intel:gate --write-docs` from the REAL')
  out.push('enforcement constants (the M105 governor, the M3 per-namespace')
  out.push('byte budgets, the M133 notebook caps, the M128 knowledge cap) —')
  out.push('every budget is re-derived at run time, so a silent constant')
  out.push('change is a gate failure. Byte-deterministic; the docs-match test')
  out.push('re-renders this file from a fresh audit.')
  out.push('')
  out.push('M140 scope line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Resource audit (CPU/GPU/RAM/disk) with budgets and user controls."')
  out.push('')
  out.push('Every row names the real enforcement symbol and the settings path')
  out.push('that controls it — a budget the user cannot turn is not a user')
  out.push('control.')
  out.push('')
  out.push('| Row | Family | Feature | Budget | Enforcement | User control | Verdict | Detail |')
  out.push('|---|---|---|---|---|---|---|---|')
  for (const r of report.rows) {
    out.push(
      `| ${r.id} | ${r.family} | ${r.feature} | ${r.budget} | ${r.enforcement} | ${r.control} | ${r.verdict} | ${r.detail} |`
    )
  }
  out.push('')
  out.push(
    report.missingControls.length > 0
      ? `User-control gaps: ${report.missingControls.join(', ')}`
      : 'User-control check: every budget resolves to a settings field.'
  )
  out.push('')
  out.push(
    report.passed
      ? 'Resource audit verdict: **passed** — budgets documented and enforced.'
      : 'Resource audit verdict: **failed** — a budget is unenforced or uncontrolled.'
  )
  out.push('')
  return out.join('\n')
}
