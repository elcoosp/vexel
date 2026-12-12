/**
 * command-attach — the M78 attach preview model (pure half).
 *
 * M78 (milestones/M78.md): "Preview before attach with budget meter" and
 * "Fix this template that composes error + snippets + relevant diff."
 * This module is the pure client transform the drawer preview shares
 * (the command-run.ts pattern from M76): the commands.run wire answer →
 * the renderable preview (trim summary, snippets, redactions, the token
 * meter), plus the editable-instruction normalization the Fix-this flow
 * composes through. The DOM layers never shape these decisions.
 */
import { planCommandOutputAttach, type CommandOutputPlan, type SecretMode } from '@vexel/core'

/** The commands.run response value shape (protocol catalog, M76). */
export interface CommandRunValue {
  ok?: boolean
  name?: string
  status?: string
  exitCode?: number | null
  stdout?: string
  stderr?: string
  truncated?: boolean
  durationMs?: number
  error?: string
  message?: string
}

/** The wire answer envelope the rpc() client resolves with. */
export interface CommandRunAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: CommandRunValue
}

/** The preview the drawer renders before anything is attached. */
export interface CommandAttachPreview {
  /** Attachable runs carry the payload; the rest carry the message. */
  attachable: boolean
  name: string
  message: string
  meter: { attachTokens: number; budgetTokens: number; ratio: number; withinBudget: boolean }
  summary: {
    errorLocations: number
    snippets: number
    unresolved: number
    redactions: number
    omitted: { head: number; middle: number; tail: number }
  }
  /** The exact payload planCommandOutputAttach produced (empty when not attachable). */
  payload: string
}

export interface CommandAttachPreviewOptions {
  /** The attach budget in estimated tokens (the context budget seam). */
  budgetTokens: number
  /** The workspace-checked reader seam (M16/M21 transport, bound upstream). */
  readFile?: (relPath: string) => string | null
  /** The relevant workspace diff text (M46). */
  diffText?: string
  /** The M18 mode for the composed payload (default 'redact'). */
  secretMode?: SecretMode
  /** The editable Instruction text (default: the plan's fixed string). */
  instruction?: string
}

/**
 * Build the preview from the commands.run answer. Denials, cancelled
 * runs and empty output are honestly NOT attachable — the message says
 * why; everything else rides the core composer unchanged.
 */
export function planCommandAttachPreview(
  res: CommandRunAnswer,
  opts: CommandAttachPreviewOptions
): CommandAttachPreview {
  const name = res.value?.name ?? 'command'
  const notAttachable = (message: string): CommandAttachPreview => ({
    attachable: false,
    name,
    message,
    meter: {
      attachTokens: 0,
      budgetTokens: Math.max(0, opts.budgetTokens),
      ratio: 0,
      withinBudget: true,
    },
    summary: {
      errorLocations: 0,
      snippets: 0,
      unresolved: 0,
      redactions: 0,
      omitted: { head: 0, middle: 0, tail: 0 },
    },
    payload: '',
  })
  if (!res.ok) {
    return notAttachable(res.error?.message ?? res.error?.code ?? 'run failed')
  }
  const value = res.value ?? {}
  const decision = planCommandOutputAttach({
    name,
    status: value.status,
    exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
    stdout: value.stdout ?? '',
    stderr: value.stderr ?? '',
    truncated: value.truncated === true,
    budgetTokens: opts.budgetTokens,
    readFile: opts.readFile,
    diffText: opts.diffText,
    secretMode: opts.secretMode,
    instruction: opts.instruction,
  })
  if (!decision.ok) return notAttachable(decision.reason)
  const plan: CommandOutputPlan = decision.plan
  return {
    attachable: true,
    name,
    message: '',
    meter: {
      attachTokens: plan.attachTokens,
      budgetTokens: plan.budgetTokens,
      ratio: plan.budgetTokens > 0 ? plan.attachTokens / plan.budgetTokens : 0,
      withinBudget: plan.withinBudget,
    },
    summary: {
      errorLocations: plan.errorLocations.length,
      snippets: plan.snippets.length,
      unresolved: plan.unresolvedReferences.length,
      redactions: plan.redactions,
      omitted: { ...plan.omitted },
    },
    payload: plan.attached,
  }
}

/** The Instruction cap (the composer prompt budget, not a wire limit). */
const INSTRUCTION_MAX_CHARS = 2000

/**
 * The default attach budget for the preview meter when the caller has no
 * context-budget seam at hand — one attachment is a fraction of the
 * composer's context window (the settings default is context.tokenBudget
 * 60000); surfaces that know the user's budget pass it explicitly.
 */
export const COMMAND_ATTACH_BUDGET_TOKENS = 4000

/**
 * The composer append rule: the payload joins the existing draft after a
 * blank-line separator (an empty draft becomes the payload verbatim).
 * Pure so the unit test pins exactly what lands in the composer.
 */
export function planAttachToDraft(draft: string | null, payload: string): string {
  const base = (draft ?? '').replace(/\s+$/, '')
  return base !== '' ? base + '\n\n' + payload : payload
}

/**
 * Normalize the editable Instruction section for the Fix-this compose:
 * trimmed, blank collapsed to the plan default, hard-capped. The payload
 * is regenerated through planCommandOutputAttach with this text — the
 * template is editable without ever hand-editing the payload.
 */
export function normalizeAttachInstruction(text: string): string {
  const collapsed = text.replace(/\n{3,}/g, '\n\n').trim()
  if (collapsed === '') return ''
  return collapsed.length > INSTRUCTION_MAX_CHARS
    ? collapsed.slice(0, INSTRUCTION_MAX_CHARS)
    : collapsed
}
