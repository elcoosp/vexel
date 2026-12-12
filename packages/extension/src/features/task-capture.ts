/**
 * task-capture — the M85 conversation→tasks model (pure client half).
 *
 * M85 (milestones/M85.md): "Extract action items from answers into a
 * task list, write to workspace files, or create GitHub/Linear issues
 * through the companion." This module is the extension-side transform
 * (the command-attach.ts pattern from M78): the M49 ResponseModel → the
 * markdown the core detector consumes, the per-target capture plans
 * (TODO.md / tasks file through the EXISTING fs.write pipeline — M85
 * adds no wire method, least privilege — the clipboard, and the issue
 * target that stays hidden until M86's keychain reference exists), and
 * the offline-queue accounting the surface renders. The DOM layers never
 * shape these decisions.
 */
import {
  detectChecklistItems,
  planClipboardText,
  planIssueDispatch,
  planTaskFileWrite,
  type ChecklistItem,
  type ClipboardPlan,
  type IssueDispatchPlan,
  type TaskBacklink,
  type TaskFilePlan,
} from '@vexel/core'
import type { ResponseBlock, ResponseModel } from '../adapters/response-model.ts'

// ---------------------------------------------------------------------------
// The ResponseModel → markdown bridge (detection rides the core tables)
// ---------------------------------------------------------------------------

/** Render one block back to the markdown line(s) the detector consumes. */
function blockToMarkdown(block: ResponseBlock): string {
  if (block.kind === 'heading') {
    return '#'.repeat(block.level ?? 2) + ' ' + block.text
  }
  if (block.kind === 'list') {
    // List block text keeps the items' markdown; checkbox rows survive
    // verbatim, plain bullets are re-tagged so prose stays prose.
    return block.text
      .split('\n')
      .map((line) => (/^\s*\[( |x|X)\]\s+/.test(line) ? '- ' + line.trim() : line))
      .join('\n')
  }
  return block.text
}

/**
 * Serialize the answer turns into the markdown the core detector eats.
 * Only answer turns count (the user's own prompts carry no checkboxes to
 * capture); headings become provenance, list rows keep their checkbox
 * state.
 */
export function answerToMarkdown(model: ResponseModel): string {
  const lines: string[] = []
  for (const turn of model.turns) {
    if (turn.userText !== null) continue
    for (const block of turn.blocks) {
      if (block.kind === 'code' || block.kind === 'table' || block.kind === 'citation') continue
      lines.push(blockToMarkdown(block), '')
    }
  }
  return lines.join('\n')
}

/** The detected tasks of one answer, in document order. */
export function collectChecklistItems(model: ResponseModel): ChecklistItem[] {
  return detectChecklistItems(answerToMarkdown(model))
}

// ---------------------------------------------------------------------------
// The per-target capture plans
// ---------------------------------------------------------------------------

/** Where the selected tasks land. */
export type TaskCaptureTarget =
  | { kind: 'todo-file' }
  | { kind: 'tasks-file'; path: string }
  | { kind: 'clipboard' }
  | { kind: 'issue'; repo: string }

export interface TaskCapturePlanInput {
  /** The detected candidate tasks (collectChecklistItems). */
  readonly items: readonly ChecklistItem[]
  /** The selected ids (the manual-selection fallback is the surface's). */
  readonly selected: readonly string[]
  /** The thread/turn the selection was captured from (the backlink). */
  readonly turn: TaskBacklink
  readonly target: TaskCaptureTarget
  /** The current tasks file body, when the target already exists. */
  readonly existingFile?: string
  /** Connectivity right now (the issue target's queue path). */
  readonly online?: boolean
  /** The companion-held keychain ref (M86) — never a token. */
  readonly keychainRef?: string
  /** Batches already waiting in the offline queue. */
  readonly queuedBefore?: number
  readonly now?: string
}

/** One capture decision: exactly one target's plan. */
export interface TaskCapturePlan {
  readonly ok: boolean
  /** The fs.write plan payload for file targets (write THIS to `path`). */
  readonly file?: TaskFilePlan
  readonly clipboard?: ClipboardPlan
  readonly issue?: IssueDispatchPlan
  readonly reason?: string
}

/**
 * Route one capture to its target. File targets plan through the core
 * merge (the file's word is final on done — the status sync), clipboard
 * renders the backlinked text, and the issue target rides the dispatch
 * table: refused without the companion keychain reference (the UI hides
 * it — "never falling back to storing a token in the extension"), queued
 * offline, rate-limited online.
 */
export function planTaskCapture(input: TaskCapturePlanInput): TaskCapturePlan {
  if (input.target.kind === 'clipboard') {
    const plan = planClipboardText({
      items: input.items,
      selected: input.selected,
      turn: input.turn,
    })
    return plan.ok ? { ok: true, clipboard: plan } : { ok: false, reason: plan.reason }
  }
  if (input.target.kind === 'issue') {
    const plan = planIssueDispatch({
      items: input.items,
      selected: input.selected,
      turn: input.turn,
      online: input.online ?? false,
      repo: input.target.repo,
      ...(input.keychainRef !== undefined ? { keychainRef: input.keychainRef } : {}),
      ...(input.queuedBefore !== undefined ? { queuedBefore: input.queuedBefore } : {}),
      now: input.now ?? new Date().toISOString(),
    })
    return plan.ok ? { ok: true, issue: plan } : { ok: false, reason: plan.reason }
  }
  const plan = planTaskFileWrite({
    items: input.items,
    selected: input.selected,
    turn: input.turn,
    ...(input.existingFile !== undefined ? { existing: input.existingFile } : {}),
    ...(input.target.kind === 'tasks-file' ? { targetPath: input.target.path } : {}),
  })
  return plan.ok ? { ok: true, file: plan } : { ok: false, reason: plan.reason }
}

// ---------------------------------------------------------------------------
// The registered feature (M6) — clipboard capture on the explicit event
// ---------------------------------------------------------------------------

/** The event the surface dispatches (the budget-panel pattern). */
export const TASKS_CAPTURE_EVENT = 'vexel-tasks-capture'

/** The event detail: the captured selection (ids) and its backlink. */
export interface TasksCaptureDetail {
  readonly items: readonly ChecklistItem[]
  readonly selected: readonly string[]
  readonly turn: TaskBacklink
}

/**
 * The clipboard write, behind the explicit event. The file/issue targets
 * stay in planTaskCapture: the file target rides the fs.write preview →
 * confirm pipeline (the user previews and confirms — M85's target list
 * never bypasses it) and the issue target opens with M86.
 */
export async function captureTasksToClipboard(
  detail: TasksCaptureDetail,
  clipboard: { writeText(text: string): Promise<void> }
): Promise<{ ok: boolean; reason?: string }> {
  const plan = planClipboardText({
    items: detail.items,
    selected: detail.selected,
    turn: detail.turn,
  })
  if (!plan.ok || plan.text === undefined) {
    return { ok: false, ...(plan.reason !== undefined ? { reason: plan.reason } : {}) }
  }
  await clipboard.writeText(plan.text)
  return { ok: true }
}
