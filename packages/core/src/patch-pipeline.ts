/**
 * core/patch-pipeline — the M82 pipeline decision tables (pure half).
 *
 * M82 (milestones/M82.md): "Compose apply → format → lint/test → report
 * as one pipeline with optional automatic revert when verification
 * fails." This module owns the pure half of that loop:
 *
 *   - `planPatchPipeline` — the pipeline definition per workspace: which
 *     steps run (apply → format → the workspace's verify commands) and
 *     the failure gate (revert | keep). The verify names are validated
 *     against the workspace's `.vexel/config.toml` command registry, so
 *     an unknown name is reported before anything spawns.
 *   - `planPipelineRevert` — the exact-byte revert plan. Every write the
 *     pipeline makes is journaled by the M17 engine (WritePipeline);
 *     reverting is the LIFO undo of those journal ids — restores carry
 *     the journal's exact prior bytes, deletes remove the pipeline's own
 *     creates. No reverse-patch fuzzing: the bytes were captured before
 *     the first write landed.
 *   - `pipelineFailureContext` — "Failure context ready to attach in one
 *     click": the failed step, exit code and a bounded stderr TAIL
 *     (compilers print the summary last) rendered as the fenced attach
 *     block the composer consumes.
 *   - `PipelineRunLedger` — "Pipeline resumable after browser restart":
 *     finished runs are keyed by idempotency key; a replayed key answers
 *     the recorded result instead of re-applying the patch. The ledger
 *     lives in the companion process, which outlives the browser.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process. The
 * companion half (services/index.ts) executes the plan through the M17
 * write pipeline, the M57 formatter service and the M76 command runner.
 */

import type { WorkspaceConfig } from './workspace-config.ts'

/** One pipeline step kind. `apply` is always first; the others are gates. */
export type PatchPipelineStepKind = 'apply' | 'format' | 'verify'

/** What happens when a gate step fails (or the run is cancelled). */
export type PatchPipelineGate = 'revert' | 'keep'

export interface PatchPipelineStepDef {
  readonly kind: PatchPipelineStepKind
  /** verify only: the configured command name (the M76 planner owns the run). */
  readonly command?: string
}

/** A named preset — the shape `planPatchPipeline` starts from. */
export interface PatchPipelinePreset {
  readonly steps: readonly PatchPipelineStepDef[]
  /** The gate used when the request does not name one. */
  readonly defaultOnFailure: PatchPipelineGate
}

/**
 * The sensible presets (M82 scope): `default` composes the full loop
 * (apply → format → verify), `apply-only` writes the patch without
 * touching formatters or commands. Verify steps are appended per request.
 */
export const PATCH_PIPELINE_PRESETS: Readonly<Record<string, PatchPipelinePreset>> = {
  default: {
    steps: [{ kind: 'apply' }, { kind: 'format' }],
    defaultOnFailure: 'revert',
  },
  'apply-only': {
    steps: [{ kind: 'apply' }],
    defaultOnFailure: 'keep',
  },
}

export interface PatchPipelineRequest {
  /** A `PATCH_PIPELINE_PRESETS` name (default 'default'). */
  readonly preset?: string
  /** Verify command names, executed in order after the format step. */
  readonly verify?: readonly string[]
  /** The failure gate (default: the preset's). */
  readonly onFailure?: PatchPipelineGate
}

export interface PatchPipelinePlan {
  readonly name: string
  readonly steps: readonly PatchPipelineStepDef[]
  readonly onFailure: PatchPipelineGate
  /** Requested verify names missing from the workspace config. */
  readonly unknownCommands: readonly string[]
}
export type PatchPipelineDecision =
  | { ok: true; plan: PatchPipelinePlan }
  | { ok: false; code: 'E_PRESET' | 'E_INVALID'; reason: string }

/**
 * Plan the pipeline for a workspace. Pure: the verify names are checked
 * against the config registry only — the M76 planner re-validates each
 * command (allowlist, env, timeout) at run time.
 */
export function planPatchPipeline(
  req: PatchPipelineRequest,
  config: Pick<WorkspaceConfig, 'commands'>
): PatchPipelineDecision {
  const presetName = req.preset ?? 'default'
  const preset = PATCH_PIPELINE_PRESETS[presetName]
  if (preset === undefined) {
    const known = Object.keys(PATCH_PIPELINE_PRESETS).join(', ')
    return {
      ok: false,
      code: 'E_PRESET',
      reason: 'unknown pipeline preset "' + presetName + '" (known: ' + known + ')',
    }
  }
  const gate = req.onFailure ?? preset.defaultOnFailure
  if (gate !== 'revert' && gate !== 'keep') {
    return {
      ok: false,
      code: 'E_INVALID',
      reason: 'onFailure must be "revert" or "keep", got "' + String(req.onFailure) + '"',
    }
  }
  const verifyNames: string[] = []
  for (const name of req.verify ?? []) {
    if (name.trim() === '') continue
    if (!verifyNames.includes(name.trim())) verifyNames.push(name.trim())
  }
  const commands = config.commands ?? {}
  const unknownCommands = verifyNames.filter((name) => commands[name] === undefined)
  // Unknown verify commands are reported (unknownCommands), never planned
  // — the companion refuses the run while that list is non-empty.
  const steps: PatchPipelineStepDef[] = [...preset.steps]
  for (const name of verifyNames) {
    if (commands[name] !== undefined) steps.push({ kind: 'verify', command: name })
  }
  return {
    ok: true,
    plan: {
      name: presetName,
      steps,
      onFailure: gate,
      unknownCommands,
    },
  }
}

// ---------------------------------------------------------------------------
// The revert plan — one LIFO undo op per applied write
// ---------------------------------------------------------------------------

/** One write the pipeline landed (the M17 journal owns the prior bytes). */
export interface PipelineAppliedWrite {
  readonly relPath: string
  /** The WritePipeline journal id the undo restores through. */
  readonly journalId: string
  readonly bytes: number
  /** true = the pipeline created the file (revert deletes it). */
  readonly created: boolean
}

export interface PipelineRevertOp {
  readonly relPath: string
  /** restore = the exact prior bytes come back; delete = the create is removed. */
  readonly op: 'restore' | 'delete'
  /**
   * The size of the journaled write the undo rewinds (the M17 journal
   * holds the exact prior bytes; 0 for a delete).
   */
  readonly bytes: number
}

/**
 * Plan the revert of a pipeline's writes. LIFO by construction: the last
 * write (often a format pass over an applied file) is undone first, so an
 * earlier apply write is never resurrected through it. Idempotent: the
 * same applied list always yields the identical plan — the companion
 * executes it as journal undos, which restore bytes exactly (M17).
 */
export function planPipelineRevert(
  applied: readonly PipelineAppliedWrite[]
): readonly PipelineRevertOp[] {
  return [...applied].reverse().map((write) => {
    if (write.created) {
      return { relPath: write.relPath, op: 'delete' as const, bytes: 0 }
    }
    return { relPath: write.relPath, op: 'restore' as const, bytes: write.bytes }
  })
}

// ---------------------------------------------------------------------------
// Step reports + the failure context
// ---------------------------------------------------------------------------

export type PatchPipelineStepStatus = 'ok' | 'failed' | 'skipped' | 'cancelled'

export interface PipelineStepReport {
  readonly kind: PatchPipelineStepKind
  /** 'apply' | 'format' | the verify command name. */
  readonly name: string
  readonly status: PatchPipelineStepStatus
  readonly durationMs: number
  /** Exit code, formatter engine, skip reason — the row's secondary text. */
  readonly detail?: string
}

/** The stderr tail budget (characters, keeping the END of the stream). */
export const PIPELINE_STDERR_TAIL_CHARS = 4000

export interface PipelineFailureContext {
  readonly pipeline: string
  /** The failed step's name, e.g. "verify 'test'" or 'format'. */
  readonly step: string
  readonly kind: PatchPipelineStepKind
  readonly reason: string
  /** verify only. */
  readonly command?: string
  readonly exitCode?: number
  /** The bounded end-of-stream stderr (compiler summaries survive). */
  readonly stderrTail: string
  /** The one-click composer attach block (fenced, self-describing). */
  readonly attachText: string
}

function tailFromEnd(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return text.slice(text.length - maxChars)
}

/**
 * Shape a failed gate into the one-click attach context. Pure: the
 * companion passes already-secret-scanned output (the M18 outbound scan
 * applies to command output before this function sees it).
 */
export function pipelineFailureContext(input: {
  pipeline: string
  stepName: string
  kind: PatchPipelineStepKind
  reason: string
  command?: string
  exitCode?: number
  stderr?: string
  stdout?: string
}): PipelineFailureContext {
  const raw = (input.stderr ?? '') !== '' ? (input.stderr ?? '') : (input.stdout ?? '')
  const stderrTail = tailFromEnd(raw, PIPELINE_STDERR_TAIL_CHARS)
  const lines: string[] = [
    'Fix this — pipeline `' + input.pipeline + '` failed at ' + input.stepName,
    input.reason,
  ]
  if (input.exitCode !== undefined) lines.push('exit code ' + String(input.exitCode))
  if (stderrTail !== '') {
    lines.push('', '~~~', stderrTail.trimEnd(), '~~~')
  }
  return {
    pipeline: input.pipeline,
    step: input.stepName,
    kind: input.kind,
    reason: input.reason,
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
    stderrTail,
    attachText: lines.join('\n'),
  }
}

// ---------------------------------------------------------------------------
// The run ledger — idempotent re-run + resume after browser restart
// ---------------------------------------------------------------------------

/** Ledger entry cap (same bound discipline as the M17 pending plans). */
export const PIPELINE_LEDGER_MAX_ENTRIES = 50

/**
 * Finished runs keyed by idempotency key. `begin` answers whether the
 * caller should run: false means the key already holds a finished result
 * and the recorded outcome must be returned instead of re-applying the
 * patch. The companion owns the instance, so the ledger outlives the
 * browser (the M82 "resumable after browser restart" criterion) and dies
 * with the daemon — a daemon restart re-runs, which is the honest
 * fallback since the workspace is checkpointed (M81) either way.
 */
export class PipelineRunLedger {
  private readonly maxEntries: number
  private readonly entries = new Map<string, PatchPipelineRunResult>()

  constructor(opts?: { maxEntries?: number }) {
    const cap = opts?.maxEntries
    this.maxEntries =
      typeof cap === 'number' && Number.isFinite(cap) && cap > 0
        ? Math.floor(cap)
        : PIPELINE_LEDGER_MAX_ENTRIES
  }

  /** true = run and `record` afterwards; false = return `lookup(key)`. */
  begin(key: string): boolean {
    return this.entries.get(key) === undefined
  }

  record(key: string, result: PatchPipelineRunResult): void {
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    this.entries.set(key, result)
  }

  lookup(key: string): PatchPipelineRunResult | null {
    return this.entries.get(key) ?? null
  }
}

export type PatchPipelineRunStatus = 'completed' | 'reverted' | 'cancelled'

export interface PatchPipelineRunResult {
  /** The idempotency key the run is recorded under. */
  readonly id: string
  readonly ws: string
  readonly pipeline: string
  /** completed = every step ok; reverted = a gate failed and the bytes went back. */
  readonly status: PatchPipelineRunStatus
  readonly ok: boolean
  readonly steps: readonly PipelineStepReport[]
  readonly applied: readonly PipelineAppliedWrite[]
  /** Non-empty exactly when the pipeline undid its own writes. */
  readonly reverted: readonly PipelineRevertOp[]
  readonly failure: PipelineFailureContext | null
  readonly unknownCommands: readonly string[]
}
