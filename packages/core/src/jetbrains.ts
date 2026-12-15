/**
 * core/jetbrains — the M164 JetBrains parity layer (pure half).
 *
 * M164 (milestones/M164.md): "Provide a JetBrains plugin with the same
 * capabilities as the VS Code integration."
 *
 * Scope pinned here (quoted verbatim):
 * - "Plugin using the companion protocol." — {@link resolveIdeSessionTarget}
 *   unions the M163 editor targets with the JetBrains targets over ONE
 *   wire surface: the IDE identity is a validated target field, never a
 *   second protocol.
 * - "Attach/apply flows with IDE diff UI." — {@link planIdeDiffPreview}
 *   renders the SHARED M163 apply request as the per-file rows the
 *   IntelliJ diff dialog binds; the accept path is the SAME
 *   {@link confirmIdeApply} gate (one ack discipline).
 * - "Compat across IDE versions." — {@link parseJetBrainsBuild} is the
 *   `<branch>.<build>[.<fix>]` grammar and {@link resolveJetBrainsCompat}
 *   refuses an unknown target or a branch below the target's minimum.
 * - "Passes plugin verifier." (acceptance) — {@link planPluginVerifierChecks}
 *   over the fixed check vocabulary; any error severity fails the verdict,
 *   warnings are carried named, and an unknown check id refuses.
 *
 * Plan acceptance criterion pinned here (quoted verbatim):
 * - "Parity with VS Code integration core flows." — {@link planJetBrainsFlows}
 *   requires exactly the M163 flow ids ({@link JETBRAINS_REQUIRED_FLOWS});
 *   a declared surface missing one refuses with the named missing ids and
 *   an unknown declared id refuses outright — parity is structural, not
 *   aspirational.
 *
 * Pure logic only: no node imports, no DOM, no network.
 */

import { EDITOR_TARGETS, type IdeApplyRequest } from './editor-bridge.ts'

// ---------------------------------------------------------------------------
// The JetBrains target vocabulary (acceptance: "Works on IntelliJ,
// PyCharm, WebStorm")
// ---------------------------------------------------------------------------

export interface JetBrainsTarget {
  id: string
  product: string
  /** The IntelliJ product code (the plugin marketplace id prefix). */
  productCode: string
  /** The minimum build BRANCH the plugin supports (e.g. 231 = 2023.1). */
  minBuild: number
}

/** The JetBrains IDE family the plugin targets. */
export const JETBRAINS_TARGETS: readonly JetBrainsTarget[] = [
  { id: 'intellij', product: 'IntelliJ IDEA Ultimate', productCode: 'IU', minBuild: 231 },
  {
    id: 'intellij-community',
    product: 'IntelliJ IDEA Community',
    productCode: 'IC',
    minBuild: 231,
  },
  { id: 'pycharm', product: 'PyCharm Professional', productCode: 'PY', minBuild: 231 },
  { id: 'pycharm-community', product: 'PyCharm Community', productCode: 'PC', minBuild: 231 },
  { id: 'webstorm', product: 'WebStorm', productCode: 'WS', minBuild: 231 },
  { id: 'goland', product: 'GoLand', productCode: 'GO', minBuild: 231 },
  { id: 'rider', product: 'Rider', productCode: 'RD', minBuild: 231 },
] as const

// ---------------------------------------------------------------------------
// The build-number grammar (scope: "Compat across IDE versions")
// ---------------------------------------------------------------------------

const BUILD_RE = /^(\d{3})\.(\d{1,5})(?:\.(\d{1,5}))?$/

export type JetBrainsBuildVerdict =
  | { ok: true; branch: number; build: number; fix?: number }
  | { ok: false; reason: string }

/** Parse the `<branch>.<build>[.<fix>]` build number (fail-closed). */
export function parseJetBrainsBuild(value: string): JetBrainsBuildVerdict {
  const match = BUILD_RE.exec(value.trim())
  if (match === null)
    return { ok: false, reason: 'build must be <branch>.<build>[.<fix>] (e.g. 241.18034.55)' }
  const branch = Number(match[1])
  const build = Number(match[2])
  const fix = match[3] !== undefined ? Number(match[3]) : undefined
  if (!Number.isInteger(branch) || !Number.isInteger(build) || branch < 100) {
    return { ok: false, reason: 'build must be <branch>.<build>[.<fix>] (e.g. 241.18034.55)' }
  }
  return fix !== undefined ? { ok: true, branch, build, fix } : { ok: true, branch, build }
}

export type JetBrainsCompatVerdict =
  | { ok: true; target: JetBrainsTarget; branch: number }
  | { ok: false; reason: 'unknown-target' | 'invalid-build' | 'build-below-minimum' }

/** The IDE-version compatibility decision (fail-closed, named refusals). */
export function resolveJetBrainsCompat(targetId: string, build: string): JetBrainsCompatVerdict {
  const target = JETBRAINS_TARGETS.find((t) => t.id === targetId.trim())
  if (target === undefined) return { ok: false, reason: 'unknown-target' }
  const parsed = parseJetBrainsBuild(build)
  if (!parsed.ok) return { ok: false, reason: 'invalid-build' }
  if (parsed.branch < target.minBuild) {
    return { ok: false, reason: 'build-below-minimum' }
  }
  return { ok: true, target, branch: parsed.branch }
}

// ---------------------------------------------------------------------------
// The plugin verifier model (acceptance: "Passes plugin verifier")
// ---------------------------------------------------------------------------

/** The verifier check vocabulary — a report cannot smuggle an
 * unreviewed check past the gate. */
export const PLUGIN_VERIFIER_CHECK_IDS = [
  'api-compatibility',
  'plugin-xml-structure',
  'deprecated-api-usage',
  'since-build-coverage',
  'illegal-classloading',
] as const

export type PluginVerifierCheckId = (typeof PLUGIN_VERIFIER_CHECK_IDS)[number]

export type PluginVerifierSeverity = 'error' | 'warning'

export interface PluginVerifierCheck {
  /** Runtime-validated against {@link PLUGIN_VERIFIER_CHECK_IDS}. */
  id: string
  /** Runtime-validated: 'error' | 'warning'. */
  severity: string
  message: string
}

export interface PluginVerifierRow {
  id: PluginVerifierCheckId
  severity: PluginVerifierSeverity
  message: string
}

export type PluginVerifierPlan =
  | {
      ok: true
      verdict: 'pass' | 'fail'
      errors: number
      rows: PluginVerifierRow[]
    }
  | {
      ok: false
      reason:
        | 'unknown-check'
        | 'invalid-severity'
        | 'unknown-target'
        | 'invalid-build'
        | 'build-below-minimum'
    }

const VERIFIER_MESSAGE_MAX = 300
const VERIFIER_SEVERITIES: readonly string[] = ['error', 'warning']

/**
 * The verifier decision: any error-severity check fails the verdict
 * ("Passes plugin verifier" — warnings and deprecated-API rows are
 * carried named for the CI annotation), a declared since-build below
 * the target minimum synthesizes the since-build-coverage error, and an
 * unknown check id or severity refuses the whole report.
 */
export function planPluginVerifierChecks(input: {
  targetId: string
  build: string
  declaredSinceBuild?: number
  checks: readonly PluginVerifierCheck[]
}): PluginVerifierPlan {
  const compat = resolveJetBrainsCompat(input.targetId, input.build)
  if (!compat.ok) return { ok: false, reason: compat.reason }
  for (const check of input.checks) {
    if (!(PLUGIN_VERIFIER_CHECK_IDS as readonly string[]).includes(check.id)) {
      return { ok: false, reason: 'unknown-check' }
    }
    if (!VERIFIER_SEVERITIES.includes(check.severity)) {
      return { ok: false, reason: 'invalid-severity' }
    }
  }
  const rows: PluginVerifierRow[] = input.checks.map((check) => ({
    id: check.id as PluginVerifierCheckId,
    severity: check.severity as PluginVerifierSeverity,
    message: check.message.slice(0, VERIFIER_MESSAGE_MAX),
  }))
  if (input.declaredSinceBuild !== undefined && input.declaredSinceBuild < compat.target.minBuild) {
    rows.push({
      id: 'since-build-coverage',
      severity: 'error',
      message:
        'declared since-build branch ' +
        String(input.declaredSinceBuild) +
        ' is below the ' +
        compat.target.product +
        ' minimum (' +
        String(compat.target.minBuild) +
        ')',
    })
  }
  const errors = rows.filter((r) => r.severity === 'error').length
  return { ok: true, verdict: errors > 0 ? 'fail' : 'pass', errors, rows }
}

// ---------------------------------------------------------------------------
// The IDE diff UI plan (scope: "Attach/apply flows with IDE diff UI")
// ---------------------------------------------------------------------------

export interface IdeDiffRow {
  path: string
  kind: 'modified' | 'added' | 'deleted'
  baseLines: number
  headLines: number
  /** The diff-dialog title row. */
  label: string
  acceptLabel: string
  rejectLabel: string
}

export interface IdeDiffPreview {
  rows: IdeDiffRow[]
  /** The accept path binds the SAME M163 confirm gate. */
  confirmGate: { requestId: string; fingerprint: string }
}

function countLines(text: string): number {
  if (text.length === 0) return 0
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

/**
 * Render the shared apply request for the IntelliJ diff dialog: one row
 * per file with the change kind and the base/head line counts, each
 * carrying the accept/reject action labels; the accept path is the SAME
 * `confirmIdeApply` gate the VS Code flavor uses.
 */
export function planIdeDiffPreview(request: IdeApplyRequest): IdeDiffPreview {
  const rows: IdeDiffRow[] = request.files.map((file) => {
    const baseLines = countLines(file.base)
    const headLines = countLines(file.head)
    const kind: IdeDiffRow['kind'] =
      baseLines === 0 ? 'added' : headLines === 0 ? 'deleted' : 'modified'
    return {
      path: file.path,
      kind,
      baseLines,
      headLines,
      label:
        file.path +
        ' — ' +
        kind +
        ' (base ' +
        String(baseLines) +
        ' lines → head ' +
        String(headLines) +
        ' lines)',
      acceptLabel: 'Apply',
      rejectLabel: 'Reject',
    }
  })
  return {
    rows,
    confirmGate: { requestId: request.id, fingerprint: request.fingerprint },
  }
}

// ---------------------------------------------------------------------------
// Flow parity (acceptance: "Parity with VS Code integration core flows")
// ---------------------------------------------------------------------------

/** The M163 core flow ids a JetBrains surface MUST declare. */
export const JETBRAINS_REQUIRED_FLOWS = [
  'attach-selection',
  'attach-file',
  'attach-diagnostics',
  'attach-diff',
  'apply-ack',
  'workspace-sync',
] as const

export type JetBrainsFlowId = (typeof JETBRAINS_REQUIRED_FLOWS)[number]

export type JetBrainsFlowsPlan =
  | { ok: true; flows: JetBrainsFlowId[]; missing: [] }
  | { ok: false; reason: 'parity-missing' | 'unknown-flow'; missing: string[] }

/**
 * The structural parity gate: the declared flow ids must cover exactly
 * the required M163 flows — a missing id refuses with every missing id
 * named ("Parity with VS Code integration core flows"), and an unknown
 * declared id refuses outright (no invented flows).
 */
export function planJetBrainsFlows(declared: readonly string[]): JetBrainsFlowsPlan {
  for (const flow of declared) {
    if (!(JETBRAINS_REQUIRED_FLOWS as readonly string[]).includes(flow)) {
      return { ok: false, reason: 'unknown-flow', missing: [flow] }
    }
  }
  const missing = (JETBRAINS_REQUIRED_FLOWS as readonly string[]).filter(
    (required) => !declared.includes(required)
  )
  if (missing.length > 0) {
    return { ok: false, reason: 'parity-missing', missing }
  }
  return { ok: true, flows: [...declared] as JetBrainsFlowId[], missing: [] }
}

// ---------------------------------------------------------------------------
// The session target vocabulary (scope: "Plugin using the companion
// protocol")
// ---------------------------------------------------------------------------

export type IdeSessionTarget =
  | { ok: true; target: string; family: 'vscode' | 'jetbrains' }
  | { ok: false; reason: 'unknown-editor' }

/**
 * One wire surface, two editor flavors: the session target field
 * resolves over the M163 editor targets (the VS Code family) AND the
 * JetBrains targets — an IDE identifies itself with a validated target,
 * never with a second protocol.
 */
export function resolveIdeSessionTarget(targetId: string): IdeSessionTarget {
  const trimmed = targetId.trim()
  const vscode = EDITOR_TARGETS.find((t) => t.id === trimmed)
  if (vscode !== undefined) return { ok: true, target: vscode.id, family: 'vscode' }
  const jetbrains = JETBRAINS_TARGETS.find((t) => t.id === trimmed)
  if (jetbrains !== undefined) return { ok: true, target: jetbrains.id, family: 'jetbrains' }
  return { ok: false, reason: 'unknown-editor' }
}
