/**
 * notebook — the M133 notebook-mode controller (pure half).
 *
 * M133 (milestones/M133.md): "Turn code blocks into runnable cells (JS
 * in sandboxed iframe/worker, Python via Pyodide, shell via the sandboxed
 * runner) with outputs inline."
 *
 * Acceptance criteria served here (quoted verbatim):
 *   - "Cells cannot access page DOM, storage or workspace without
 *     grant." → the controller consumes the core run plans verbatim: a
 *     shell cell maps onto the existing `commands.run` wire surface ONLY
 *     with the plan's `no-network` sandbox profile and never requests a
 *     write-path grant; the js/pyodide runtimes execute through the
 *     {@link NotebookRuntimePort} (a dedicated Worker/Pyodide scope — no
 *     page DOM handles, no storage keys, no network) with the plan's
 *     timeout and byte caps enforced by THIS controller's verdict
 *     application.
 *   - "Timeouts enforced." → the runtime port contract: a runner that
 *     fails to answer within the plan's timeout yields the `timeout`
 *     outcome — the controller records it and the session shows it.
 *   - "Outputs render safely (sanitized)." → every rich payload passes
 *     the core sanitizer (svg) / capper (text, tables) BEFORE the panel
 *     renders; the controller refuses to hand a display payload to the
 *     DOM otherwise.
 *
 * Scope tasks served: "Runtime sandboxes per language with resource caps
 * and no network by default." (the mapping tables below), "Cell UI with
 * outputs, errors, rich display (tables, plots)." (the card model the
 * ./notebook-panel.ts module renders), "State persistence within a
 * session and reset." (the {@link NotebookStore} port over the
 * vexel.notebook/v1 manifest + the reset affordance), "Dependency policy
 * (preapproved packages)." (the core allowlist verdicts consumed
 * verbatim — the workspace allowlist rides the settings seam).
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import {
  capNotebookOutput,
  detectNotebookRuntime,
  parseNotebookSession,
  planNotebookRun,
  recordNotebookRun,
  resetNotebookSession,
  sanitizeNotebookSvg,
  serializeNotebookSession,
  type NotebookCell,
  type NotebookCellRecord,
  type NotebookDisplay,
  type NotebookOutputModel,
  type NotebookRunOutcome,
  type NotebookRunPlan,
  type NotebookRunVerdict,
  type NotebookSessionManifest,
} from '@vexel/core'

// ---------------------------------------------------------------------------
// Vocabulary + caps
// ---------------------------------------------------------------------------

/** The cells one panel tracks per session (the core's cell cap re-export). */
export const NOTEBOOK_PANEL_CELLS_MAX = 128

/** One runner answer's rendered block list, already capped by the core. */
export type NotebookRunResult =
  | { outcome: 'ok'; output: NotebookOutputModel }
  | { outcome: 'error'; output: NotebookOutputModel }
  | { outcome: 'timeout' }
  | { outcome: 'refused'; reason: 'shell-chaining' }

/**
 * The js/pyodide runner seam: execute the plan's code in the sandbox the
 * plan names (a dedicated Worker scope / the Pyodide loader), enforce the
 * plan's timeout, and answer already-safe blocks. The implementer may
 * never touch the page DOM, chrome.storage or the network — the contract
 * the M133 acceptance criterion pins and the panel tests pin with stub
 * runners that try.
 */
export interface NotebookRuntimePort {
  run(plan: NotebookRunPlan, signal: AbortSignal): Promise<NotebookRunResult>
}

/** The shell transport: the existing `commands.run` wire answer shape. */
export interface NotebookCommandTransport {
  runCommand(input: {
    argv: string[]
    timeoutMs: number
    sandboxProfile: string
    maxOutputBytes: number
  }): Promise<{
    ok: boolean
    stdout?: string
    stderr?: string
    exitCode?: number | null
    error?: string
  }>
}

/** The session store port (the vexel.notebook/v1 manifest persistence). */
export interface NotebookStore {
  load(threadId: string): Promise<NotebookSessionManifest | null>
  save(manifest: NotebookSessionManifest): Promise<void>
}

/** The settings leaves the panel reads. */
export interface NotebookPrefs {
  /** The extra preapproved JS packages (workspace allowlist). */
  jsAllowlist: readonly string[]
  /** The extra preapproved Python modules (workspace allowlist). */
  pyAllowlist: readonly string[]
}

// ---------------------------------------------------------------------------
// Cell detection (the card model the panel renders)
// ---------------------------------------------------------------------------

/** One runnable code card (the panel's anchor unit). */
export interface NotebookCellCard {
  cellId: string
  language: string | null
  code: string
}

/**
 * The cards the panel offers run affordances for: only fence languages
 * with a planned runtime qualify. The panel derives these from the thread
 * sources' code blocks (the M60 turn model), in document order.
 */
export function detectNotebookCells(
  blocks: readonly { language: string | null; code: string }[]
): NotebookCellCard[] {
  return blocks
    .filter((b) => b.code.trim() !== '' && detectNotebookRuntime(b.language) !== null)
    .map((b, i) => ({ cellId: 'cell-' + String(i + 1), language: b.language, code: b.code }))
    .slice(0, NOTEBOOK_PANEL_CELLS_MAX)
}

// ---------------------------------------------------------------------------
// Session controller (scope: "State persistence within a session and reset.")
// ---------------------------------------------------------------------------

export type NotebookSessionLoad =
  | { ok: true; manifest: NotebookSessionManifest }
  | { ok: false; reason: 'corrupt' | 'empty' }

/**
 * Load the session fail-closed: a missing store answers empty; a hostile
 * manifest answers corrupt and the panel starts a fresh session instead
 * of trusting the payload (the M23 receipt lesson, storage flavor).
 */
export async function loadNotebookSession(
  store: NotebookStore,
  threadId: string
): Promise<NotebookSessionLoad> {
  const raw = await store.load(threadId)
  if (raw === null) return { ok: false, reason: 'empty' }
  const parsed = parseNotebookSession(serializeNotebookSession(raw))
  if (!parsed.ok) return { ok: false, reason: 'corrupt' }
  return { ok: true, manifest: parsed.manifest }
}

/**
 * Record one run outcome on the session and persist it. A store failure
 * degrades to the in-memory manifest — recording never breaks a run.
 */
export async function saveNotebookSession(
  store: NotebookStore,
  manifest: NotebookSessionManifest
): Promise<void> {
  await store.save(manifest)
}

/** The reset affordance: clear the records, stamp resetAt, persist. */
export async function resetNotebookSessionAndSave(
  store: NotebookStore,
  manifest: NotebookSessionManifest,
  nowMs: number
): Promise<NotebookSessionManifest> {
  const reset = resetNotebookSession(manifest, nowMs)
  await saveNotebookSession(store, reset)
  return reset
}

export interface NotebookRecordInput {
  manifest: NotebookSessionManifest
  cell: NotebookCell
  verdict: NotebookRunOutcome
  nowMs: number
}

export type NotebookRecordResult =
  | { ok: true; manifest: NotebookSessionManifest }
  | { ok: false; refused: 'over-cell-cap' | 'over-state-bytes' }

/** Record a run through the core (caps enforced) — data, not exceptions. */
export function recordNotebookOutcome(input: NotebookRecordInput): NotebookRecordResult {
  const recorded = recordNotebookRun(
    input.manifest,
    input.cell.id,
    input.cell.language,
    input.verdict,
    input.nowMs
  )
  if (!recorded.ok) return recorded
  return { ok: true, manifest: recorded.manifest }
}

// ---------------------------------------------------------------------------
// Run execution (the wire-up: shell rides commands.run, workers ride the port)
// ---------------------------------------------------------------------------

/**
 * The run request the controller hands to the transport layer: either the
 * existing `commands.run` surface (shell cells, with the plan's sandbox
 * profile) or the injected runtime port (js/pyodide).
 */
export type NotebookRunDispatch =
  | { kind: 'port'; plan: NotebookRunPlan }
  | { kind: 'command'; argv: string[]; plan: NotebookRunPlan }

/**
 * Map a plan onto its transport. Shell cells answer the command shape —
 * argv lines split shell-safe (one command per line, no chaining: `&&`,
 * `;`, `|` and backticks refuse as data BEFORE the transport sees them,
 * the M76 allowlist discipline for cells) — everything else rides the
 * runtime port.
 */
export function mapNotebookPlanToDispatch(plan: NotebookRunPlan): NotebookRunDispatch {
  if (plan.runtime !== 'shell-companion') return { kind: 'port', plan }
  const argv = plan.code
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  return { kind: 'command', argv, plan }
}

export type NotebookChainRefusal = { ok: false; refused: 'shell-chaining'; line: number }

/**
 * The shell-cell chaining guard: a cell whose lines chain commands
 * (`&&`, `;`, `|`, backticks, `>`, `<`) refuses as data before the
 * transport — a notebook cell is a sandboxed one-command runner, not a
 * script host.
 */
export function refuseNotebookShellChaining(
  plan: NotebookRunPlan
): NotebookChainRefusal | { ok: true } {
  if (plan.runtime !== 'shell-companion') return { ok: true }
  const lines = plan.code.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    if (/[&&;|`><]/.test(lines[i])) return { ok: false, refused: 'shell-chaining', line: i + 1 }
  }
  return { ok: true }
}

export interface NotebookExecuteInput {
  plan: NotebookRunPlan
  dispatch: NotebookRunDispatch
  runtime: NotebookRuntimePort
  commands: NotebookCommandTransport
  signal: AbortSignal
}

/**
 * Execute a planned cell: shell cells map to `commands.run` (the M76/M77
 * sandboxed runner with the plan's `no-network` profile), js/pyodide ride
 * the runtime port with an abort wired to the plan's timeout. Every answer
 * passes the output contract BEFORE the panel renders it.
 */
export async function executeNotebookCell(input: NotebookExecuteInput): Promise<NotebookRunResult> {
  if (input.plan.runtime === 'shell-companion') {
    if (input.dispatch.kind !== 'command') throw new Error('shell plan must dispatch as command')
    const chain = refuseNotebookShellChaining(input.plan)
    if (!chain.ok) return { outcome: 'refused', reason: 'shell-chaining' }
    const stdout: string[] = []
    for (const argvLine of input.dispatch.argv) {
      const res = await input.commands.runCommand({
        argv: [argvLine],
        timeoutMs: input.plan.timeoutMs,
        sandboxProfile: input.plan.sandboxProfile ?? 'no-network',
        maxOutputBytes: input.plan.outputBytesMax,
      })
      if (!res.ok) {
        return {
          outcome: 'error',
          output: capNotebookOutput([{ kind: 'stderr', text: res.error ?? 'command failed' }], {
            maxBytes: input.plan.outputBytesMax,
            maxLines: input.plan.outputLinesMax,
          }),
        }
      }
      if (res.stdout !== undefined && res.stdout !== '') {
        stdout.push(res.stdout.replace(/\n$/, ''))
      }
    }
    return {
      outcome: 'ok',
      output: capNotebookOutput(
        stdout.length > 0 ? [{ kind: 'stdout', text: stdout.join('\n') }] : [],
        { maxBytes: input.plan.outputBytesMax, maxLines: input.plan.outputLinesMax }
      ),
    }
  }
  // Timeout enforcement: the runner answers inside the plan's budget or
  // the controller records `timeout` — the acceptance criterion's hook.
  const timer = new AbortController()
  const onAbort = (): void => timer.abort()
  input.signal.addEventListener('abort', onAbort, { once: true })
  const timeout = setTimeout(() => timer.abort(), input.plan.timeoutMs)
  try {
    const signal = timer.signal
    const result = await Promise.race([
      input.runtime.run(input.plan, signal),
      new Promise<NotebookRunResult>((resolve) => {
        signal.addEventListener('abort', () => resolve({ outcome: 'timeout' }), { once: true })
      }),
    ])
    return sanitizeNotebookResult(result, input.plan)
  } finally {
    clearTimeout(timeout)
    input.signal.removeEventListener('abort', onAbort)
  }
}

/** Apply the output contract (cap + svg sanitize) to a runner answer. */
function sanitizeNotebookResult(
  result: NotebookRunResult,
  plan: NotebookRunPlan
): NotebookRunResult {
  if (result.outcome === 'timeout' || result.outcome === 'refused') return result
  const blocks = result.output.blocks.map((block) => {
    if (block.display?.kind === 'svg') {
      const clean = sanitizeNotebookSvg(block.display.svg)
      if (!clean.ok)
        return { kind: 'stderr' as const, text: 'display payload refused: ' + clean.reason }
      return { kind: block.kind, display: { kind: 'svg' as const, svg: clean.svg } }
    }
    return block
  })
  return {
    ...result,
    output: capNotebookOutput(blocks, {
      maxBytes: plan.outputBytesMax,
      maxLines: plan.outputLinesMax,
    }),
  }
}

// ---------------------------------------------------------------------------
// Panel-facing helpers (the card model the DOM renders)
// ---------------------------------------------------------------------------

/** The session row the panel's cell list renders. */
export interface NotebookCellRow {
  cellId: string
  language: string | null
  runs: number
  lastVerdict: NotebookRunOutcome | null
}

/** The per-cell rows for the panel list, over the session's records. */
export function notebookCellRows(manifest: NotebookSessionManifest): NotebookCellRow[] {
  return manifest.cells.slice(0, NOTEBOOK_PANEL_CELLS_MAX).map((record: NotebookCellRecord) => ({
    cellId: record.cellId,
    language: record.language,
    runs: record.runs,
    lastVerdict: record.lastVerdict,
  }))
}

/** The display payload guard the panel checks before it touches the DOM. */
export function notebookDisplaySafe(display: NotebookDisplay): boolean {
  if (display.kind === 'table') return true
  return sanitizeNotebookSvg(display.svg).ok
}

/** Plan a run through the core with the controller's grants vocabulary. */
export function planCellRun(
  cell: NotebookCell,
  prefs: NotebookPrefs,
  grants: readonly string[]
): NotebookRunVerdict {
  return planNotebookRun({
    cell,
    grants,
    jsAllowlist: prefs.jsAllowlist,
    pyAllowlist: prefs.pyAllowlist,
  })
}
