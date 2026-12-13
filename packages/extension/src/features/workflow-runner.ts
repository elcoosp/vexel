/**
 * workflow-runner — the M95 pure runner semantics (no DOM, no i18n).
 *
 * M95 (milestones/M95.md): "Runner inserts the next prompt into the
 * composer for user to send; never auto-sends." The insertion planning
 * lives HERE (pure, node-safe, benched); the panel and the composer seam
 * live in workflow-runner-panel.ts (the M34 pure/DOM split, same shape as
 * the M93 session-modes pair).
 *
 * Acceptance criteria pinned by the core suite and the runner tests:
 *   - "Workflow cannot send without a human action." — structurally: this
 *     module has no send/submit seam. The ONLY outbound op is `insert`
 *     (the composer text lands in the draft); advancing requires the
 *     human's capture or choice through the core state machine, and the
 *     panel never touches the site's submit control.
 *   - "Resume works after reload." — the stored run JSON rides the
 *     `workflow.run.*` rpc routes (the background seals it through the
 *     vault, the M94 discipline); resume parses it fail-closed and does
 *     NOT auto-insert (the send state after a reload is ambiguous — the
 *     panel offers Re-insert and Continue instead).
 *   - "Variables from earlier answers resolve correctly." — the render
 *     context layers the run's captured variables over the workspace
 *     resolver (the M87 chain).
 */
import {
  advanceWorkflow,
  BUILTIN_WORKFLOWS,
  captureStepOutput,
  createWorkflowTemplateContext,
  parseWorkflow,
  parseWorkflowRun,
  renderStepPrompt,
  serializeWorkflowRun,
  startWorkflowRun,
  type TemplateContext,
  type WorkflowParseResult,
  type WorkflowRunState,
  type WorkflowV1,
} from '@vexel/core'
import type { RpcFn } from './host.ts'

// ---------------------------------------------------------------------------
// The event seam — the surface dispatches, the panel starts/resumes
// ---------------------------------------------------------------------------

/**
 * The start/resume event. Detail is EMPTY for a resume (the stored run for
 * the current thread), or carries `builtinId` (the built-in library) or
 * `source` (a custom v1 JSON document). Starting a workflow replaces any
 * active run on the thread (an explicit human action).
 */
export const WORKFLOW_START_EVENT = 'vexel-workflow-start'

export interface WorkflowStartDetail {
  /** A BUILTIN_WORKFLOWS id. */
  readonly builtinId?: string
  /** A raw vexel.workflow/v1 JSON document. */
  readonly source?: string
}

// ---------------------------------------------------------------------------
// The ports
// ---------------------------------------------------------------------------

/** The persistence port over the `workflow.run.*` rpc routes. */
export interface WorkflowRunStorePort {
  get(threadKey: string): Promise<string | null>
  save(threadKey: string, runJson: string): Promise<void>
  clear(threadKey: string): Promise<void>
}

// ---------------------------------------------------------------------------
// Workflow resolution — built-in library or a custom v1 document
// ---------------------------------------------------------------------------

export type WorkflowResolveResult =
  | { readonly ok: true; readonly workflow: WorkflowV1; readonly source: string }
  | { readonly ok: false; readonly reason: string }

/** Resolve a start detail into a parsed workflow document. */
export function resolveWorkflow(detail: WorkflowStartDetail): WorkflowResolveResult {
  if (typeof detail.builtinId === 'string' && detail.builtinId !== '') {
    const doc = BUILTIN_WORKFLOWS.find((w) => w.id === detail.builtinId)
    if (doc === undefined) {
      return { ok: false, reason: 'unknown built-in workflow: ' + detail.builtinId }
    }
    const parsed = parseWorkflow(doc.source)
    if (!parsed.ok) return { ok: false, reason: 'built-in workflow failed to parse' }
    return { ok: true, workflow: parsed.workflow, source: doc.source }
  }
  if (typeof detail.source === 'string' && detail.source !== '') {
    const parsed: WorkflowParseResult = parseWorkflow(detail.source)
    if (!parsed.ok) {
      const first = parsed.violations[0]
      return {
        ok: false,
        reason:
          first !== undefined ? first.code + ': ' + first.reason : 'invalid workflow document',
      }
    }
    return { ok: true, workflow: parsed.workflow, source: detail.source }
  }
  return { ok: false, reason: 'nothing to start' }
}

// ---------------------------------------------------------------------------
// The live module state — the active run the panel and the tests share
// ---------------------------------------------------------------------------

let liveRun: WorkflowRunState | null = null
let liveWorkflow: WorkflowV1 | null = null
let liveSource: string | null = null
const changeListeners = new Set<() => void>()

export interface ActiveWorkflowRun {
  readonly workflow: WorkflowV1
  readonly run: WorkflowRunState
}

/** The active run for one thread (null when none is in flight). */
export function activeWorkflowRun(threadKey: string | null): ActiveWorkflowRun | null {
  if (threadKey === null || liveRun === null || liveWorkflow === null) return null
  if (liveRun.threadKey !== threadKey) return null
  return { workflow: liveWorkflow, run: liveRun }
}

function setActiveRun(
  workflow: WorkflowV1 | null,
  run: WorkflowRunState | null,
  source: string | null = null
): void {
  liveWorkflow = workflow
  liveRun = run
  // A transition without an explicit source (capture/advance) PRESERVES
  // the active workflow's source — persistence needs it on every save.
  if (workflow !== null && source !== null) liveSource = source
  for (const listener of changeListeners) listener()
}

function clearActiveRun(): void {
  setActiveRun(null, null)
}

/** Subscribe to run changes; returns the unsubscribe. */
export function onWorkflowRunChange(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

// ---------------------------------------------------------------------------
// The runner operations (pure; the panel supplies the ports)
// ---------------------------------------------------------------------------

export type WorkflowInsertPlan =
  | { readonly kind: 'insert'; readonly text: string; readonly tokens: number }
  /** A decision point — the panel shows the question and the choices. */
  | { readonly kind: 'decide'; readonly question: string; readonly labels: readonly string[] }
  | { readonly kind: 'done' }
  | { readonly kind: 'error'; readonly reason: string }

/**
 * What the runner does for the run's CURRENT step: insert the rendered
 * prompt (awaiting-send, not yet captured), present the choices
 * (awaiting-decision), or nothing (done). No auto-send — `insert` lands
 * text in the composer draft, nothing more.
 */
export function insertPlanForRun(
  workflow: WorkflowV1,
  run: WorkflowRunState,
  extra: TemplateContext = {}
): WorkflowInsertPlan {
  if (run.status === 'done') return { kind: 'done' }
  if (run.status === 'awaiting-decision') {
    const step = workflow.steps.find((s) => s.id === run.stepId)
    if (step?.decision === undefined) {
      return { kind: 'error', reason: 'awaiting-decision without a decision step' }
    }
    return {
      kind: 'decide',
      question: step.decision.question,
      labels: step.decision.choices.map((c) => c.label),
    }
  }
  // The render context is built from THIS run's captured variables (an
  // advanced run carries its fresh capture) layered under the caller's
  // extras — never a stale pre-advance context.
  const rendered = renderStepPrompt(workflow, run, createWorkflowTemplateContext(run, extra))
  if (!rendered.ok) return { kind: 'error', reason: rendered.reason }
  return { kind: 'insert', text: rendered.text, tokens: rendered.tokens }
}

export type WorkflowStartResult =
  | {
      readonly ok: true
      readonly workflow: WorkflowV1
      readonly run: WorkflowRunState
      readonly resumed: boolean
    }
  | { readonly ok: false; readonly reason: string }

/** The persisted envelope: the run JSON AND the workflow source (a resume
 * needs the definition; the run alone carries only its id). */
interface StoredRunEnvelope {
  readonly v: 1
  readonly run: string
  readonly source: string
}

function serializeStoredEnvelope(run: WorkflowRunState, source: string): string {
  const envelope: StoredRunEnvelope = { v: 1, run: serializeWorkflowRun(run), source }
  return JSON.stringify(envelope)
}

function parseStoredEnvelope(
  raw: string
): { readonly run: string; readonly source: string } | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)['v'] === 1 &&
      typeof (parsed as Record<string, unknown>)['run'] === 'string' &&
      typeof (parsed as Record<string, unknown>)['source'] === 'string'
    ) {
      const envelope = parsed as Record<string, unknown>
      return { run: envelope['run'] as string, source: envelope['source'] as string }
    }
  } catch {
    // fall through
  }
  return null
}

/**
 * Start (or resume) a run for one thread. `resumeJson` is the stored
 * ENVELOPE (run + source, null on a fresh start); a resume that fails to
 * parse falls back to a fresh start from the detail (the definition is
 * the truth, the stored state is a convenience — and it never silently
 * sends anything). A resume carries NO detail — the envelope is the truth.
 */
export function startOrResumeWorkflow(
  detail: WorkflowStartDetail,
  threadKey: string,
  now: number,
  resumeJson: string | null
): WorkflowStartResult {
  if (resumeJson !== null) {
    const envelope = parseStoredEnvelope(resumeJson)
    if (envelope !== null) {
      const parsedWf = parseWorkflow(envelope.source)
      const parsedRun = parseWorkflowRun(envelope.run, parsedWf.ok ? parsedWf.workflow : undefined)
      if (parsedWf.ok && parsedRun.ok) {
        setActiveRun(parsedWf.workflow, parsedRun.run, envelope.source)
        return { ok: true, workflow: parsedWf.workflow, run: parsedRun.run, resumed: true }
      }
    }
    if (detail.builtinId === undefined && detail.source === undefined) {
      return { ok: false, reason: 'the stored workflow state is unusable' }
    }
  }
  const resolved = resolveWorkflow(detail)
  if (!resolved.ok) return { ok: false, reason: resolved.reason }
  const workflow = resolved.workflow
  const run = startWorkflowRun(workflow, threadKey, now)
  setActiveRun(workflow, run, resolved.source)
  void persistActiveRun(threadKey)
  return { ok: true, workflow, run, resumed: false }
}

/**
 * Capture + advance in one human click: the panel's "Capture & continue".
 * The capture stores the answer (variables), the advance moves to the
 * next step — both through the core machine's fail-closed ops.
 */
export function captureAndContinue(
  answer: string | null,
  threadKey: string,
  now: number,
  ctx: TemplateContext = {}
): { ok: true; plan: WorkflowInsertPlan } | { ok: false; reason: string } {
  const active = activeWorkflowRun(threadKey)
  if (active === null) return { ok: false, reason: 'no active workflow on this thread' }
  if (typeof answer !== 'string' || answer.trim() === '') {
    return { ok: false, reason: 'no answer captured — the thread shows no completed turn yet' }
  }
  const captured = captureStepOutput(active.workflow, active.run, answer, now)
  if (!captured.ok) return { ok: false, reason: captured.reason }
  const advanced = advanceWorkflow(active.workflow, captured.run, null, now)
  if (!advanced.ok) return { ok: false, reason: advanced.reason }
  setActiveRun(active.workflow, advanced.run)
  void persistActiveRun(threadKey)
  return { ok: true, plan: insertPlanForRun(active.workflow, advanced.run, ctx) }
}

/** The human's explicit choice at a decision point. */
export function chooseWorkflowBranch(
  label: string,
  threadKey: string,
  now: number,
  ctx: TemplateContext = {}
): { ok: true; plan: WorkflowInsertPlan } | { ok: false; reason: string } {
  const active = activeWorkflowRun(threadKey)
  if (active === null) return { ok: false, reason: 'no active workflow on this thread' }
  const advanced = advanceWorkflow(active.workflow, active.run, label, now)
  if (!advanced.ok) return { ok: false, reason: advanced.reason }
  setActiveRun(active.workflow, advanced.run)
  void persistActiveRun(threadKey)
  return { ok: true, plan: insertPlanForRun(active.workflow, advanced.run, ctx) }
}

/** End the run (the exit control) — the panel also drops the stored run. */
export function endActiveWorkflow(_threadKey: string): void {
  clearActiveRun()
}

// ---------------------------------------------------------------------------
// The store port — wired lazily over the typed rpc (the background seals)
// ---------------------------------------------------------------------------

let storePortOverride: WorkflowRunStorePort | null = null

/** Test seam: inject the store port (the panel wires the rpc one by default). */
export function setWorkflowRunStorePort(port: WorkflowRunStorePort | null): void {
  storePortOverride = port
}

/**
 * The real port over the M2 typed rpc: the background owns the sealed
 * envelope (the M94 pattern — plaintext on the wire only). Before the rpc
 * seam is wired (tests, early boot) the port degrades to a no-op — the
 * active run stays in module memory and resume simply starts fresh, the
 * documented degradation (never a plaintext fallback).
 */
export function getWorkflowRunStorePort(): WorkflowRunStorePort {
  if (storePortOverride !== null) return storePortOverride
  if (runnerRpc === null) {
    return { get: async () => null, save: async () => undefined, clear: async () => undefined }
  }
  const rpc = getRunnerRpc()
  return {
    get: async (threadKey) => {
      const res = await rpc('workflow.run.get', { threadKey })
      if (!res.ok) throw new Error(res.error.message)
      return res.value.run
    },
    save: async (threadKey, runJson) => {
      const res = await rpc('workflow.run.save', { threadKey, run: runJson })
      if (!res.ok) throw new Error(res.error.message)
    },
    clear: async (threadKey) => {
      const res = await rpc('workflow.run.clear', { threadKey })
      if (!res.ok) throw new Error(res.error.message)
    },
  }
}

let runnerRpc: RpcFn | null = null

/**
 * The rpc seam is injected by the panel (the host owns the typed client);
 * a missing injection degrades every persistence op to a no-op.
 */
export function setWorkflowRunnerRpc(rpc: RpcFn): void {
  runnerRpc = rpc
}

function getRunnerRpc(): RpcFn {
  if (runnerRpc === null) {
    throw new Error('workflow runner rpc not wired')
  }
  return runnerRpc
}

/** Fire-and-forget persistence of the active run (failures are silent degradation). */
function persistActiveRun(threadKey: string): void {
  const active = activeWorkflowRun(threadKey)
  if (active === null || liveSource === null) return
  try {
    const port = getWorkflowRunStorePort()
    const envelope = serializeStoredEnvelope(active.run, liveSource)
    void port.save(threadKey, envelope).catch(() => undefined)
  } catch {
    // The rpc seam is not wired (tests / early boot): memory-only resume.
  }
}
