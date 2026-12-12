/**
 * patch-pipeline — the M82 pipeline run model (pure half).
 *
 * M82 (milestones/M82.md): "Step-level streaming UI and timing" and
 * "on failure offer revert, keep, or send failure to composer". This
 * module is the pure client model the pipeline surface shares: the
 * patch.pipeline.run answer → the step rows with per-step timing, the
 * applied/reverted counts, the run status, and the failure context ready
 * for the one-click composer attach. The DOM layers never shape these
 * decisions.
 */

/** One step row (the patch.pipeline.run wire shape, M82). */
export interface PipelineStepRow {
  kind: string
  name: string
  status: string
  durationMs: number
  detail?: string
}

export interface PipelineAppliedRow {
  relPath: string
  journalId: string
  bytes: number
  created: boolean
}

export interface PipelineRevertedRow {
  relPath: string
  op: string
  bytes: number
}

export interface PipelineFailureShape {
  pipeline: string
  step: string
  kind: string
  reason: string
  command?: string
  exitCode?: number
  stderrTail?: string
  attachText?: string
}

export interface PipelineRunValue {
  ok?: boolean
  id?: string
  ws?: string
  pipeline?: string
  status?: string
  steps?: PipelineStepRow[]
  applied?: PipelineAppliedRow[]
  reverted?: PipelineRevertedRow[]
  failure?: PipelineFailureShape | null
  unknownCommands?: string[]
  error?: string
  message?: string
}

export interface PipelineRunAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: PipelineRunValue
}

export interface PipelineRunView {
  ok: boolean
  message: string
  id: string
  pipeline: string
  status: string
  readonly steps: readonly PipelineStepRow[]
  appliedCount: number
  revertedCount: number
  failure: { step: string; reason: string; attachText: string } | null
  totalMs: number
}

/** Build the run view from the patch.pipeline.run answer. */
export function planPipelineRunView(res: PipelineRunAnswer): PipelineRunView {
  if (!res.ok) {
    return {
      ok: false,
      message: res.error?.message ?? res.error?.code ?? 'pipeline run failed',
      id: '',
      pipeline: '',
      status: 'failed',
      steps: [],
      appliedCount: 0,
      revertedCount: 0,
      failure: null,
      totalMs: 0,
    }
  }
  const value = res.value ?? {}
  const steps = value.steps ?? []
  const failure = value.failure ?? null
  return {
    ok: value.ok === true,
    message: value.error ?? '',
    id: value.id ?? '',
    pipeline: value.pipeline ?? '',
    status: value.status ?? '',
    steps,
    appliedCount: (value.applied ?? []).length,
    revertedCount: (value.reverted ?? []).length,
    failure:
      failure !== null
        ? {
            step: failure.step,
            reason: failure.reason,
            attachText: failure.attachText ?? '',
          }
        : null,
    totalMs: steps.reduce(
      (sum, step) => sum + (Number.isFinite(step.durationMs) ? step.durationMs : 0),
      0
    ),
  }
}

/** The run request the surface assembles (the patch.pipeline.run params). */
export interface PipelineRunRequest {
  patch: string
  preset: string
  verify: string[]
  onFailure: 'revert' | 'keep'
  confirm: true
  idempotencyKey?: string
}

/**
 * Assemble the wire request from the form state. An empty verify list
 * keeps the request slim; the idempotency key is generated once per run
 * click so a network retry cannot double-apply.
 */
export function buildPipelineRunRequest(input: {
  patch: string
  preset: string
  verifyText: string
  onFailure: 'revert' | 'keep'
  idempotencyKey?: string
}): PipelineRunRequest | { invalid: string } {
  const patch = input.patch.trim()
  if (patch === '') return { invalid: 'empty patch' }
  const verify = input.verifyText
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  return {
    patch,
    preset: input.preset === 'apply-only' ? 'apply-only' : 'default',
    verify,
    onFailure: input.onFailure === 'keep' ? 'keep' : 'revert',
    confirm: true,
    ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
  }
}

/** One keyboard run gesture: Ctrl/Cmd+Enter inside the patch editor. */
export function isPipelineRunGesture(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && event.key === 'Enter'
}
