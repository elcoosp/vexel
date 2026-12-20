/**
 * workflow-runner-panel — the M95 runner surface (the DOM half).
 *
 * M95 (milestones/M95.md): "Runner inserts the next prompt into the
 * composer for user to send; never auto-sends." The panel mounts on the
 * `vexel-workflow-start` event, renders the active run (step status, the
 * exact prompt text, the decision points with their choice labels) and
 * lands the next prompt into the composer draft through the same
 * insertion mechanics as the M87 templates — the user sends. The panel
 * NEVER touches the site's submit control: the only DOM it drives is the
 * composer text and its own shadow root.
 *
 * The panel is also the built-in library ("Library of built-in
 * workflows"): with no active run it lists BUILTIN_WORKFLOWS as start
 * buttons plus a paste field for a custom v1 document. Ending a run
 * clears the stored state (the exit control).
 *
 * Resume discipline: a reload does NOT auto-insert (whether the user
 * already sent the step is unknowable after a reload) — the panel shows
 * the state and offers Re-insert and Continue explicitly.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { BUILTIN_WORKFLOWS, createWorkflowTemplateContext, type TemplateContext } from '@vexel/core'
import type { NotifyFn } from './notify-queue.ts'
import type { FeatureContext } from './host.ts'
import { findVisibleInput } from './palette/composer.ts'
import { listImportedWorkflows } from './deep-links.ts'
import { threadKeyFromUrl } from './session-modes.ts'
import {
  activeWorkflowRun,
  captureAndContinue,
  chooseWorkflowBranch,
  endActiveWorkflow,
  getWorkflowRunStorePort,
  insertPlanForRun,
  onWorkflowRunChange,
  setWorkflowRunnerRpc,
  startOrResumeWorkflow,
  WORKFLOW_START_EVENT,
  type WorkflowInsertPlan,
  type WorkflowRunStorePort,
  type WorkflowStartDetail,
} from './workflow-runner.ts'

const PANEL_CSS = [
  ':host { all: initial; }',
  '.overlay { position: fixed; right: 12px; bottom: 12px; z-index: 2147483646; width: min(320px, calc(100vw - 24px));',
  '  background: #ffffff; color: #1f2937; font-family: ' +
    'var(--vx-font-sans)' +
    '; font-size: 12px;',
  '  border-radius: ' +
    'var(--vx-radius-card)' +
    '; box-shadow: ' +
    'var(--vx-shadow-popover)' +
    ';',
  '  border: 1px solid rgba(15, 23, 42, 0.12); padding: 10px 12px; }',
  '.head { display: flex; align-items: baseline; gap: 6px; margin-bottom: 4px; }',
  '.name { font-weight: 650; font-size: 13px; }',
  '.step { color: #6b7280; }',
  '.status { color: #374151; margin: 4px 0; }',
  '.status.done { color: #047857; font-weight: 600; }',
  '.prompt { white-space: pre-wrap; background: #f8fafc; border: 1px solid rgba(15, 23, 42, 0.08);',
  '  border-radius: ' +
    'var(--vx-radius-row)' +
    '; padding: 6px 8px; max-height: 120px; overflow: auto; margin: 6px 0; }',
  '.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }',
  '.panel-btn { font: inherit; cursor: pointer; border: 1px solid rgba(15, 23, 42, 0.18); background: #ffffff;',
  '  color: #1f2937; border-radius: ' + 'var(--vx-radius-row)' + '; padding: 4px 10px; }',
  '.panel-btn.primary { border-color: #1d4ed8; background: rgba(29, 78, 216, 0.08); color: #1d4ed8; font-weight: 600; }',
  '.panel-btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
  '.library { display: flex; flex-direction: column; gap: 6px; }',
  '.custom { width: 100%; box-sizing: border-box; font: inherit; border: 1px solid rgba(15, 23, 42, 0.18);',
  '  border-radius: ' + 'var(--vx-radius-row)' + '; padding: 4px 6px; min-height: 44px; }',
].join('\n')

export interface WorkflowRunnerPanelOptions {
  /** The composer seam (default findVisibleInput; tests inject the target). */
  readonly activeInput?: () => HTMLElement | null
  /** The thread key (default the page URL). */
  readonly threadKey?: () => string | null
  /** The capture port (default: the adapter's ResponseModel last answer). */
  readonly latestAnswer?: () => string | null
  /** Insert override (tests pin the exact landing). */
  readonly insert?: (text: string) => 'inserted' | 'copied'
  /** The store port override (tests use a memory map). */
  readonly store?: WorkflowRunStorePort
}

/** The default capture port: the adapter's last completed answer text. */
function adapterLatestAnswer(adapter: FeatureContext['adapter']): string | null {
  if (adapter?.responseModel === undefined) return null
  try {
    const model = adapter.responseModel()
    for (let i = model.turns.length - 1; i >= 0; i--) {
      const turn = model.turns[i]
      if (turn === undefined || !turn.complete) continue
      const text = turn.blocks
        .filter((b) => b.kind !== 'citation')
        .map((b) => b.text)
        .join('\n\n')
      return text.trim() === '' ? null : text.slice(0, 16_000)
    }
  } catch {
    return null
  }
  return null
}

/** The default insert: the M87 template landing mechanics. */
function defaultInsert(
  text: string,
  activeInput: () => HTMLElement | null,
  notify: NotifyFn
): 'inserted' | 'copied' {
  const target = activeInput()
  if (!target) {
    void navigator.clipboard?.writeText(text)
    notify({
      title: t`No composer found — the workflow prompt is on the clipboard.`,
      kind: 'success',
    })
    return 'copied'
  }
  if (target.tagName === 'TEXTAREA') {
    const ta = target as HTMLTextAreaElement
    ta.value = (ta.value ? ta.value + '\n\n' : '') + text
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    target.focus()
    document.execCommand('insertText', false, text)
  }
  return 'inserted'
}

/** The library rows (parsed names; the parse-clean test pins the ids). */
const BUILTIN_WORKFLOW_META: ReadonlyArray<{ id: string; name: string }> = BUILTIN_WORKFLOWS.map(
  (doc) => {
    const parsed = JSON.parse(doc.source) as { name: string }
    return { id: doc.id, name: parsed.name }
  }
)

/**
 * Mount the runner: the start/resume event listener + the panel. Returns
 * the dispose the M6 lifecycle contract requires.
 */
export function initWorkflowRunner(
  ctx: FeatureContext,
  opts: WorkflowRunnerPanelOptions = {}
): () => void {
  const store = opts.store ?? getWorkflowRunStorePort()
  setWorkflowRunnerRpc(ctx.rpc)
  const activeInput = opts.activeInput ?? findVisibleInput
  const currentKey = opts.threadKey ?? (() => threadKeyFromUrl(document.URL))
  const latestAnswer = opts.latestAnswer ?? (() => adapterLatestAnswer(ctx.adapter))
  const insert = opts.insert ?? ((text: string) => defaultInsert(text, activeInput, ctx.ui.notify))

  const host = document.createElement('vexel-workflow-runner')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const overlay = document.createElement('div')
  overlay.className = 'overlay'
  shadow.append(style, overlay)
  let mounted = false

  const ensureMounted = (): void => {
    if (!mounted) {
      document.body.appendChild(host)
      mounted = true
    }
  }

  const landPlan = (plan: WorkflowInsertPlan): void => {
    if (plan.kind === 'insert') {
      insert(plan.text)
      ctx.ui.notify({
        title: t`Workflow prompt inserted — review and send it yourself.`,
        kind: 'info',
      })
      return
    }
    if (plan.kind === 'error') {
      ctx.ui.notify({ title: plan.reason, kind: 'warning' })
    }
  }

  const render = (): void => {
    const threadKey = currentKey()
    const active = activeWorkflowRun(threadKey)
    overlay.textContent = ''
    if (threadKey === null) return

    if (active === null) {
      // The library view.
      const head = document.createElement('div')
      head.className = 'head'
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = t`Workflows`
      head.append(name)
      overlay.append(head)
      const library = document.createElement('div')
      library.className = 'library'
      for (const doc of BUILTIN_WORKFLOW_META) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'panel-btn'
        btn.textContent = doc.name
        btn.setAttribute('aria-label', t`Start workflow ${doc.name}`)
        btn.addEventListener('click', () => {
          onStart({ builtinId: doc.id })
        })
        library.append(btn)
      }
      const custom = document.createElement('textarea')
      custom.className = 'custom'
      custom.setAttribute('aria-label', t`Custom workflow (JSON)`)
      custom.placeholder = t`Paste a vexel.workflow/v1 JSON document`
      const startCustom = document.createElement('button')
      startCustom.type = 'button'
      startCustom.className = 'panel-btn'
      startCustom.textContent = t`Start custom workflow`
      startCustom.addEventListener('click', () => {
        const source = custom.value.trim()
        if (source === '') return
        onStart({ source })
      })
      library.append(custom, startCustom)
      // M147: the imported workflows (deep-link imports reviewed in the
      // share dialog) start like the custom paste — the stored, re-validated
      // source rides the same onStart({ source }) path.
      void listImportedWorkflows().then((rows) => {
        if (rows.length === 0 || !library.isConnected) return
        const imported = document.createElement('div')
        imported.className = 'imported'
        imported.setAttribute('role', 'group')
        imported.setAttribute('aria-label', t`Imported workflows`)
        for (const row of rows) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'panel-btn'
          btn.textContent = row.name
          btn.setAttribute('aria-label', t`Start workflow ${row.name}`)
          btn.addEventListener('click', () => {
            onStart({ source: row.source })
          })
          imported.append(btn)
        }
        library.append(imported)
      })
      overlay.append(library)
      return
    }

    const { workflow, run } = active
    const stepIndex =
      run.stepId === ''
        ? workflow.steps.length
        : workflow.steps.findIndex((s) => s.id === run.stepId) + 1
    const head = document.createElement('div')
    head.className = 'head'
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = workflow.name
    const step = document.createElement('span')
    step.className = 'step'
    step.textContent = t`Step ${String(stepIndex)} of ${String(workflow.steps.length)}`
    head.append(name, step)
    overlay.append(head)

    const status = document.createElement('div')
    status.className = 'status'
    status.setAttribute('role', 'status')
    const actions = document.createElement('div')
    actions.className = 'actions'

    const endBtn = document.createElement('button')
    endBtn.type = 'button'
    endBtn.className = 'panel-btn'
    endBtn.textContent = t`End workflow`
    endBtn.setAttribute('aria-label', t`End workflow`)
    endBtn.addEventListener('click', () => {
      const key = currentKey()
      if (key !== null) {
        endActiveWorkflow(key)
        void store.clear(key).catch(() => undefined)
      }
      ctx.ui.notify({ title: t`Workflow ended.`, kind: 'info' })
      render()
    })
    actions.append(endBtn)

    const runCtx: TemplateContext = createWorkflowTemplateContext(run)

    if (run.status === 'done') {
      status.textContent = t`Workflow complete.`
      status.className = 'status done'
      overlay.append(status, actions)
      return
    }

    if (run.status === 'awaiting-decision') {
      status.textContent = run.stepId
      const plan = insertPlanForRun(workflow, run, runCtx)
      if (plan.kind === 'decide') {
        const question = document.createElement('div')
        question.className = 'status'
        question.textContent = plan.question
        for (const label of plan.labels) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'panel-btn primary'
          btn.textContent = label
          btn.addEventListener('click', () => {
            const key = currentKey()
            if (key === null) return
            const res = chooseWorkflowBranch(label, key, Date.now(), runCtx)
            if (!res.ok) {
              ctx.ui.notify({ title: res.reason, kind: 'warning' })
              return
            }
            landPlan(res.plan)
            render()
          })
          actions.append(btn)
        }
        overlay.append(status, question, actions)
        return
      }
      overlay.append(status, actions)
      return
    }

    // awaiting-send
    const promptBox = document.createElement('div')
    promptBox.className = 'prompt'
    const plan = insertPlanForRun(workflow, run, runCtx)
    promptBox.textContent = plan.kind === 'insert' ? plan.text : ''
    const captured = run.variables['answers.' + run.stepId] !== undefined
    if (captured) {
      status.textContent = t`Answer captured — continue to the next step?`
      const continueBtn = document.createElement('button')
      continueBtn.type = 'button'
      continueBtn.className = 'panel-btn primary'
      continueBtn.textContent = t`Continue`
      continueBtn.addEventListener('click', () => {
        const key = currentKey()
        if (key === null) return
        const res = captureAndContinue(latestAnswer(), key, Date.now(), runCtx)
        if (!res.ok) {
          ctx.ui.notify({ title: res.reason, kind: 'warning' })
          return
        }
        landPlan(res.plan)
        render()
      })
      const reinsert = document.createElement('button')
      reinsert.type = 'button'
      reinsert.className = 'panel-btn'
      reinsert.textContent = t`Re-insert prompt`
      reinsert.setAttribute('aria-label', t`Re-insert prompt`)
      reinsert.addEventListener('click', () => {
        const key = currentKey()
        if (key === null) return
        const current = activeWorkflowRun(key)
        if (current !== null) landPlan(insertPlanForRun(current.workflow, current.run, runCtx))
      })
      actions.append(continueBtn, reinsert)
    } else {
      status.textContent = t`Sent? Capture the answer, then continue.`
      const captureBtn = document.createElement('button')
      captureBtn.type = 'button'
      captureBtn.className = 'panel-btn primary'
      captureBtn.textContent = t`Capture & continue`
      captureBtn.setAttribute('aria-label', t`Capture and continue`)
      captureBtn.addEventListener('click', () => {
        const key = currentKey()
        if (key === null) return
        const res = captureAndContinue(latestAnswer(), key, Date.now(), runCtx)
        if (!res.ok) {
          ctx.ui.notify({ title: res.reason, kind: 'warning' })
          return
        }
        landPlan(res.plan)
        render()
      })
      actions.append(captureBtn)
    }
    overlay.append(status, promptBox, actions)
  }

  const onStart = (detail: WorkflowStartDetail): void => {
    const threadKey = currentKey()
    if (threadKey === null) {
      ctx.ui.notify({ title: t`No thread found to attach the workflow to.`, kind: 'warning' })
      return
    }
    const resumeRequest = detail.builtinId === undefined && detail.source === undefined
    if (resumeRequest) {
      // A resume request reads the stored run first (async).
      void store
        .get(threadKey)
        .then((stored) => {
          const res = startOrResumeWorkflow(detail, threadKey, Date.now(), stored)
          if (!res.ok) {
            ctx.ui.notify({ title: res.reason, kind: 'warning' })
            return
          }
          ensureMounted()
          render()
        })
        .catch(() => {
          ctx.ui.notify({
            title: t`The stored workflow state is unavailable — start a workflow instead.`,
            kind: 'warning',
          })
        })
      return
    }
    const res = startOrResumeWorkflow(detail, threadKey, Date.now(), null)
    if (!res.ok) {
      ctx.ui.notify({ title: res.reason, kind: 'warning' })
      return
    }
    if (!res.resumed) {
      // A FRESH start inserts the entry prompt (nothing sent yet). A
      // resumed run does NOT auto-insert — the panel offers Re-insert.
      landPlan(insertPlanForRun(res.workflow, res.run, createWorkflowTemplateContext(res.run)))
    }
    ensureMounted()
    render()
  }

  const unsubscribe = onWorkflowRunChange(render)
  const onEvent = (event: Event): void => {
    const detail = (event as CustomEvent<WorkflowStartDetail>).detail
    onStart(detail ?? {})
  }
  document.addEventListener(WORKFLOW_START_EVENT, onEvent)
  render()

  return () => {
    document.removeEventListener(WORKFLOW_START_EVENT, onEvent)
    unsubscribe()
    host.remove()
  }
}
