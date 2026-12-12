/**
 * prompt-template — the M87 template insertion model (pure client half).
 *
 * M87 (milestones/M87.md): "Add a safe templating language for prompts and
 * skills with variables, conditionals, includes and workspace values like
 * branch, selection, file contents and recent diff." This module is the
 * extension-side insertion model (the task-capture.ts pattern from M85):
 * the declared inputs become the form model, the collected values are
 * validated through the core tables, the workspace variables resolve over
 * ONE port the surface supplies (branch/diff over the M46 git context,
 * files over fs.read, the selection over the M7 adapter), and the preview
 * renders through the core engine.
 *
 * The acceptance criterion "Preview equals inserted text" is structural
 * here: `planTemplateInsertion` returns ONE text and the surface inserts
 * exactly that string — the preview is not a separate rendering.
 *
 * The DOM layers never shape these decisions; this module is unit-pinned.
 */
import {
  previewTemplate,
  validateTemplateInputs,
  type TemplateContext,
  type TemplateInput,
} from '@vexel/core'
import { findVisibleInput } from './palette/composer.ts'

// ---------------------------------------------------------------------------
// The workspace resolver port — the built-in vocabulary, honestly sourced
// ---------------------------------------------------------------------------

/**
 * The workspace values the built-in vocabulary resolves against. Every
 * field is nullable: an unavailable value fails the render UNRESOLVED
 * (never a silent empty — a prompt that drops its workspace context is
 * wrong context). `file` resolves one path; `date`/`os`/`lang` are caller
 * clock/platform so the surface controls their determinism.
 */
export interface TemplateValueSource {
  readonly workspace: string | null
  readonly gitBranch: string | null
  readonly gitDiffStaged: string | null
  readonly selection: string | null
  readonly date: string | null
  readonly os: string | null
  readonly lang: string | null
  /** One workspace-relative file's content (null when unreadable). */
  readFile(path: string): string | null
}

/** Build the core resolver port over the value source. */
export function templateValueSourceResolver(source: TemplateValueSource): TemplateContext {
  return {
    resolve: (name: string, arg: string | null): unknown => {
      switch (name) {
        case 'workspace':
          return source.workspace
        case 'git.branch':
          return source.gitBranch
        case 'git.diff.staged':
          return source.gitDiffStaged
        case 'selection':
          return source.selection
        case 'date':
          return source.date
        case 'os':
          return source.os
        case 'lang':
          return source.lang
        case 'file':
          return arg !== null ? source.readFile(arg) : null
        default:
          return null
      }
    },
  }
}

// ---------------------------------------------------------------------------
// The form model — "Typed user inputs (text, choice, file)"
// ---------------------------------------------------------------------------

/** One form field the insertion surface renders for a declared input. */
export interface TemplateFormField {
  readonly id: string
  readonly kind: TemplateInput['kind']
  /** The prompt shown at the field (default: the id). */
  readonly label: string
  readonly required: boolean
  /** The prefilled value (the declared default or ''). */
  readonly initial: string
  /** The choices for `kind: 'choice'`. */
  readonly options: readonly string[]
}

/**
 * The form model for one template's declared inputs — order-stable, with
 * the declared defaults prefilled so the common path is one Enter.
 */
export function buildTemplateForm(inputs: readonly TemplateInput[]): TemplateFormField[] {
  return inputs.map((input) => ({
    id: input.id,
    kind: input.kind,
    label: input.prompt ?? input.id,
    required: input.required === true,
    initial: input.default ?? '',
    options: input.options ?? [],
  }))
}

// ---------------------------------------------------------------------------
// The insertion plan — "Preview equals inserted text"
// ---------------------------------------------------------------------------

export type TemplateInsertionPlan =
  | {
      readonly ok: true
      /** The EXACT text the surface inserts (the preview shows this). */
      readonly text: string
      /** The M42 token estimate over `text`. */
      readonly tokens: number
    }
  | {
      readonly ok: false
      readonly code: 'PARSE' | 'LIMIT' | 'UNRESOLVED' | 'INPUT'
      readonly reason: string
      /** The required input ids that received nothing (INPUT code). */
      readonly missing: readonly string[]
    }

/**
 * Plan one template insertion: validate the collected form values, resolve
 * the workspace variables through the port, render through the core
 * engine. The returned `text` is the preview AND the payload — one
 * rendering, byte-identical, so the criterion "Preview equals inserted
 * text" cannot drift.
 */
export function planTemplateInsertion(input: {
  readonly source: string
  readonly inputs: readonly TemplateInput[]
  readonly values: Readonly<Record<string, unknown>>
  readonly valueSource: TemplateValueSource
}): TemplateInsertionPlan {
  const validated = validateTemplateInputs(input.inputs, input.values)
  if (!validated.ok) {
    return {
      ok: false,
      code: 'INPUT',
      reason: validated.reason,
      missing: validated.missing,
    }
  }
  const ctx: TemplateContext = {
    ...templateValueSourceResolver(input.valueSource),
    vars: validated.values,
  }
  const preview = previewTemplate(input.source, ctx)
  if (!preview.ok) {
    return {
      ok: false,
      code: preview.code,
      reason: preview.reason,
      missing: [],
    }
  }
  return { ok: true, text: preview.text, tokens: preview.tokens }
}

// ---------------------------------------------------------------------------
// The event seam — the surface dispatches, this feature lands the insert
// ---------------------------------------------------------------------------

/** The DOM event the insertion surface dispatches (the M85 pattern). */
export const TEMPLATE_INSERT_EVENT = 'vexel-template-insert'

/**
 * The workspace snapshot the dispatching surface already holds (the
 * palette's git-diff source, the workspace dir, the current selection and
 * any file body it has read). Absent fields resolve to null → the render
 * fails UNRESOLVED rather than inserting a prompt with a hole in it.
 */
export interface TemplateWorkspaceSnapshot {
  readonly workspace?: string | null
  readonly gitBranch?: string | null
  readonly gitDiffStaged?: string | null
  readonly selection?: string | null
  /** Workspace-relative path → body, for the `{{file path}}` variable. */
  readonly files?: Readonly<Record<string, string>>
}

export interface TemplateInsertDetail {
  /** The template source (a skill body or a saved prompt template). */
  readonly source: string
  /** The template's declared inputs (the form). */
  readonly inputs: readonly TemplateInput[]
  /** The collected form values (validated fail-closed). */
  readonly values: Readonly<Record<string, unknown>>
  /** The workspace snapshot the surface holds at dispatch time. */
  readonly workspace?: TemplateWorkspaceSnapshot
}

/**
 * The value source for one dispatch: the snapshot the surface supplied
 * plus the synchronous environment values (`os`/`lang` from the browser,
 * `date` from the caller's clock — the surface owns their determinism).
 * `file` is served from the snapshot's `files` map when the surface
 * pre-read the path, else null (UNRESOLVED — no silent empty).
 */
export function detailValueSource(
  detail: TemplateInsertDetail,
  env: { os?: string; lang?: string; date?: string }
): TemplateValueSource {
  const ws = detail.workspace ?? {}
  const files = ws.files ?? {}
  return {
    workspace: ws.workspace ?? null,
    gitBranch: ws.gitBranch ?? null,
    gitDiffStaged: ws.gitDiffStaged ?? null,
    selection: ws.selection ?? null,
    date: env.date ?? null,
    os: env.os ?? null,
    lang: env.lang ?? null,
    readFile: (path) => files[path] ?? null,
  }
}

export type InsertOutcome = 'inserted' | 'copied'

/**
 * Land one rendered template: inline into the active composer when one is
 * reachable (the palette inserter's rule — textarea append with the
 * double-newline separator, contenteditable via insertText), clipboard
 * fallback when none is (never lose the payload — ROADMAP principle 1).
 */
export function insertRenderedTemplate(
  text: string,
  ports: {
    activeInput(): HTMLElement | null
    notify(title: string, kind: 'info' | 'success' | 'warning'): void
    clipboard: { writeText(text: string): void | Promise<void> }
  }
): InsertOutcome {
  const target = ports.activeInput()
  if (!target) {
    void ports.clipboard.writeText(text)
    ports.notify('No composer found — the rendered template is on the clipboard.', 'success')
    return 'copied'
  }
  if (target.tagName === 'TEXTAREA') {
    const ta = target as HTMLTextAreaElement
    ta.value = (ta.value ? ta.value + '\n\n' : '') + text
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    document.execCommand('insertText', false, text)
  }
  ports.notify('Template inserted.', 'success')
  return 'inserted'
}

// ---------------------------------------------------------------------------
// The registered feature body (registry.ts lazy-chunks this module)
// ---------------------------------------------------------------------------

/** The narrow context the feature needs (the registry passes `ctx`). */
export interface PromptTemplateFeatureContext {
  ui: { notify(n: { kind: 'info' | 'success' | 'warning'; title: string }): void }
}

/**
 * Mount the `vexel-template-insert` listener: validate → render → insert,
 * exactly once per dispatch, with the notify channel as the honest failure
 * surface (INPUT/PARSE/LIMIT/UNRESOLVED reasons are user-visible, never
 * swallowed). Returns the dispose the M6 lifecycle contract requires.
 */
export function initPromptTemplateInsertion(ctx: PromptTemplateFeatureContext): () => void {
  const onInsert = (event: Event): void => {
    const detail = (event as CustomEvent<TemplateInsertDetail>).detail
    if (!detail || typeof detail.source !== 'string' || detail.source === '') return
    const plan = planTemplateInsertion({
      source: detail.source,
      inputs: detail.inputs,
      values: detail.values,
      valueSource: detailValueSource(detail, {
        os: navigator.platform || undefined,
        lang: navigator.language || undefined,
        date: new Date().toISOString().slice(0, 10),
      }),
    })
    if (!plan.ok) {
      ctx.ui.notify({ kind: 'warning', title: plan.reason })
      return
    }
    insertRenderedTemplate(plan.text, {
      activeInput: () => findVisibleInput(),
      notify: (title, kind) => ctx.ui.notify({ kind, title }),
      clipboard: navigator.clipboard,
    })
  }
  document.addEventListener(TEMPLATE_INSERT_EVENT, onInsert)
  return () => document.removeEventListener(TEMPLATE_INSERT_EVENT, onInsert)
}
