/**
 * tutorial-panel — the M194 tutorials surface (the DOM half).
 *
 * M194 (milestones/M194.md): "Tutorial framework using the sandbox
 * composer." + "Progress tracking local only."
 *
 * The panel mounts ONLY through the `tutorials-open` tab message the
 * popup sends (popup.ts #tutorials-open → chrome.tabs.sendMessage) —
 * nothing auto-opens, the kill switch stays the M6 default
 * (`features.tutorials`, registry-gated). It renders the two built-in
 * walkthroughs (features/tutorial-steps.ts) and walks them step by step:
 * the Verify button runs the step's REAL page-state probe (the @ attach
 * chip in the composer draft, a non-empty draft, the M95 workflow run)
 * and the machine records `verified` ONLY on a passing probe —
 * "Tutorials verifiable step by step." Skip is an explicit click; Exit
 * keeps the progress (the resume cursor rides the envelope).
 *
 * Progress persists through the M3 versioned store
 * (`vexel:tutorials:v1`, step states + cursor + stamps — never prompt or
 * answer content), local-only by construction. The panel never touches
 * the site's submit control: the only DOM it drives is the composer
 * draft the probes READ and its own shadow root.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import type { NotifyFn } from './notify.ts'
import { findVisibleInput } from './palette/composer.ts'
import { activeWorkflowRun } from './workflow-runner.ts'
import { threadKeyFromUrl } from './session-modes.ts'
import {
  TUTORIALS,
  isTutorialComplete,
  recordStepState,
  startTutorial,
  type Tutorial,
  type TutorialProbe,
  type TutorialProgressV1,
} from './tutorial-steps.ts'

export const TUTORIALS_OPEN_MESSAGE = 'tutorials-open'

/**
 * The registry msgid → live string map (the static t`` calls keep the
 * i18n extraction honest for the whole registry).
 */
const STRINGS: Record<string, () => string> = {
  'tutorial.context-first-prompt.title': () => t`Attach context first`,
  'tutorial.context-first-prompt.attach-file.title': () => t`Attach a workspace file`,
  'tutorial.context-first-prompt.attach-file.body': () =>
    t`Open the @ picker and attach one file from a registered workspace so your question has real context.`,
  'tutorial.context-first-prompt.attach-file.hint': () =>
    t`Type @ in the composer and pick a file.`,
  'tutorial.context-first-prompt.draft-prompt.title': () => t`Draft your question`,
  'tutorial.context-first-prompt.draft-prompt.body': () =>
    t`Write the question around the attachment — say what you want done with the file, not just its name.`,
  'tutorial.context-first-prompt.draft-prompt.hint': () =>
    t`Keep a non-empty draft in the composer.`,
  'tutorial.context-first-prompt.check-budget.title': () => t`Check the context budget`,
  'tutorial.context-first-prompt.check-budget.body': () =>
    t`The context meter shows what the attachment costs — trim the selection if the budget looks tight.`,
  'tutorial.context-first-prompt.check-budget.hint': () => t`Keep the draft while the meter reads.`,
  'tutorial.context-first-prompt.send-yourself.title': () => t`Send it yourself`,
  'tutorial.context-first-prompt.send-yourself.body': () =>
    t`Vexel never auto-sends. You press send when the draft is right.`,
  'tutorial.context-first-prompt.send-yourself.hint': () => t`The draft stays yours to send.`,
  'tutorial.run-a-workflow.title': () => t`Run a workflow`,
  'tutorial.run-a-workflow.start-workflow.title': () => t`Start a workflow`,
  'tutorial.run-a-workflow.start-workflow.body': () =>
    t`Pick a built-in workflow from the runner panel — it walks you through a multi-step prompt sequence.`,
  'tutorial.run-a-workflow.start-workflow.hint': () => t`A workflow run must be active.`,
  'tutorial.run-a-workflow.send-step-prompt.title': () => t`Send the step prompt`,
  'tutorial.run-a-workflow.send-step-prompt.body': () =>
    t`The runner drafts the next step into the composer; you review and send it.`,
  'tutorial.run-a-workflow.send-step-prompt.hint': () => t`The composer holds the drafted prompt.`,
  'tutorial.run-a-workflow.capture-output.title': () => t`Capture the answer`,
  'tutorial.run-a-workflow.capture-output.body': () =>
    t`When the answer is in, capture it so the next step can use it as a variable.`,
  'tutorial.run-a-workflow.capture-output.hint': () => t`The run stays active between steps.`,
  'tutorial.list.title': () => t`Interactive tutorials`,
  'tutorial.list.subtitle': () =>
    t`Short walkthroughs over the real composer — progress stays on this device.`,
  'tutorial.start': () => t`Start`,
  'tutorial.resume': () => t`Resume`,
  'tutorial.restart': () => t`Restart`,
  'tutorial.completed': () => t`Completed`,
  'tutorial.verify': () => t`Verify`,
  'tutorial.skip': () => t`Skip`,
  'tutorial.exit': () => t`Exit`,
  'tutorial.step-of': () => t`Step`,
  'tutorial.verified-step': () => t`Verified — nice.`,
  'tutorial.probe-failed': () => t`Not yet — follow the hint and try again.`,
  'tutorial.skipped-step': () => t`Skipped — you can come back to it.`,
  'tutorial.all-done': () => t`Tutorial complete. Progress saved on this device.`,
}

function msg(key: string): string {
  const render = STRINGS[key]
  return render === undefined ? key : render()
}

const PANEL_CSS = [
  ':host { all: initial; }',
  '.overlay { position: fixed; right: 12px; bottom: 12px; z-index: 2147483646; width: min(340px, calc(100vw - 24px));',
  '  background: #ffffff; color: #1f2937; font-family: var(--vx-font-sans), system-ui, sans-serif;',
  '  border: 1px solid #dadce0; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,0.28); padding: 14px 16px; }',
  'h2 { margin: 0 0 2px; font-size: 15px; font-weight: 600; }',
  '.subtitle { margin: 0 0 10px; font-size: 12px; color: #5f6368; }',
  '.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-bottom: 1px solid #f1f3f4; }',
  '.row:last-child { border-bottom: none; }',
  '.row-title { font-size: 13px; font-weight: 500; }',
  '.row-state { font-size: 11px; color: #5f6368; }',
  'button { font: inherit; border: 1px solid #dadce0; background: #fff; color: #1a73e8; border-radius: 8px; padding: 4px 10px; cursor: pointer; }',
  'button.primary { background: #1a73e8; color: #fff; border-color: #1a73e8; }',
  '.step-title { margin: 6px 0 2px; font-size: 14px; font-weight: 600; }',
  '.step-body { margin: 0 0 6px; font-size: 12px; line-height: 1.5; color: #3c4043; }',
  '.step-hint { margin: 0 0 10px; font-size: 11px; color: #1a73e8; }',
  '.dots { display: flex; gap: 5px; margin: 0 0 10px; }',
  '.dot { width: 8px; height: 8px; border-radius: 50%; background: #e0e0e0; }',
  '.dot[data-state="verified"] { background: #34a853; }',
  '.dot[data-state="skipped"] { background: #f9ab00; }',
  '.dot[data-current="true"] { outline: 2px solid #1a73e8; outline-offset: 1px; }',
  '.actions { display: flex; gap: 8px; justify-content: flex-end; }',
  '.verdict { margin: 8px 0 0; font-size: 12px; min-height: 1em; }',
]

export interface TutorialPanelPorts {
  /** The step probes against the live page (injectable for tests). */
  probe(probe: TutorialProbe): boolean
  /** The M3 versioned progress store (injectable for tests). */
  progress: {
    get(): Promise<TutorialProgressV1 | null>
    set(value: TutorialProgressV1): Promise<unknown>
  }
  now(): number
}

export interface TutorialPanelHandle {
  destroy(): void
}

function defaultProbe(probe: TutorialProbe): boolean {
  if (probe === 'workflow-run-started') {
    return activeWorkflowRun(threadKeyFromUrl(location.href)) !== null
  }
  const input = findVisibleInput()
  if (input === null) return false
  const value = input instanceof HTMLTextAreaElement ? input.value : (input.textContent ?? '')
  if (probe === 'composer-at-chip') return /(^|\s)@\S/.test(value)
  return value.trim().length > 0
}

function defaultPorts(): TutorialPanelPorts {
  return {
    probe: defaultProbe,
    now: () => Date.now(),
    progress: {
      get: async () => {
        const { getVexelStores } = await import('../storage/namespaces.ts')
        const result = await getVexelStores().tutorials.progress.get()
        return result.ok ? result.value : null
      },
      set: async (value) => {
        const { getVexelStores } = await import('../storage/namespaces.ts')
        await getVexelStores().tutorials.progress.set(value)
      },
    },
  }
}

interface TutorialHost extends HTMLElement {
  __vexelTutorialsHandle?: TutorialPanelHandle
}

/** Mount the panel overlay into a host element (dedupe: one per mount root). */
export function mountTutorialsPanel(
  mountRoot: HTMLElement,
  ports: Partial<TutorialPanelPorts> = {}
): TutorialPanelHandle {
  const existing = mountRoot.querySelector(
    '[data-vexel-ui="tutorials-panel"]'
  ) as TutorialHost | null
  if (existing !== null && existing.__vexelTutorialsHandle !== undefined) {
    return existing.__vexelTutorialsHandle
  }
  const resolved: TutorialPanelPorts = { ...defaultPorts(), ...ports }
  const host = document.createElement('div')
  host.setAttribute('data-vexel-ui', 'tutorials-panel')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS.join('')
  const overlay = document.createElement('section')
  overlay.className = 'overlay'
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-label', msg('tutorial.list.title'))
  const live = document.createElement('p')
  live.className = 'verdict'
  live.setAttribute('aria-live', 'polite')
  overlay.appendChild(live)
  shadow.appendChild(style)
  shadow.appendChild(overlay)
  mountRoot.appendChild(host)

  let tutorial: Tutorial | null = null
  let progress: TutorialProgressV1 = { version: 1, tutorials: {} }

  const render = (): void => {
    for (const child of [...overlay.children]) {
      if (child !== live) child.remove()
    }
    if (tutorial === null) {
      const heading = document.createElement('h2')
      heading.textContent = msg('tutorial.list.title')
      const subtitle = document.createElement('p')
      subtitle.className = 'subtitle'
      subtitle.textContent = msg('tutorial.list.subtitle')
      overlay.appendChild(heading)
      overlay.appendChild(subtitle)
      for (const entry of TUTORIALS) {
        const row = document.createElement('div')
        row.className = 'row'
        const rowTitle = document.createElement('span')
        rowTitle.className = 'row-title'
        rowTitle.textContent = msg(entry.titleKey)
        const rowState = document.createElement('span')
        rowState.className = 'row-state'
        const complete = isTutorialComplete(progress, entry.id)
        const started = progress.tutorials[entry.id] !== undefined
        rowState.textContent = complete
          ? msg('tutorial.completed')
          : started
            ? msg('tutorial.resume')
            : ''
        const start = document.createElement('button')
        start.setAttribute('data-vexel-tutorials-action', complete ? 'restart' : 'start')
        start.setAttribute('data-vexel-tutorials-id', entry.id)
        start.textContent = complete
          ? msg('tutorial.restart')
          : started
            ? msg('tutorial.resume')
            : msg('tutorial.start')
        start.addEventListener('click', () => {
          progress = startTutorial(progress, entry.id, resolved.now())
          void resolved.progress.set(progress)
          tutorial = entry
          render()
        })
        row.appendChild(rowTitle)
        row.appendChild(rowState)
        row.appendChild(start)
        overlay.appendChild(row)
      }
    } else {
      const entry = progress.tutorials[tutorial.id]
      const stepIndex = entry?.stepIndex ?? 0
      const complete = isTutorialComplete(progress, tutorial.id)
      if (complete) {
        const done = document.createElement('p')
        done.className = 'step-body'
        done.setAttribute('data-vexel-tutorials-done', 'true')
        done.textContent = msg('tutorial.all-done')
        overlay.appendChild(done)
      } else {
        const dots = document.createElement('div')
        dots.className = 'dots'
        tutorial.steps.forEach((candidate, index) => {
          const dot = document.createElement('span')
          dot.className = 'dot'
          const state = entry?.states[candidate.id] ?? 'pending'
          dot.setAttribute('data-state', state)
          dot.setAttribute('data-current', String(index === stepIndex))
          dots.appendChild(dot)
        })
        overlay.appendChild(dots)
        const counter = document.createElement('p')
        counter.className = 'subtitle'
        counter.textContent =
          msg('tutorial.step-of') +
          ' ' +
          String(stepIndex + 1) +
          '/' +
          String(tutorial.steps.length)
        overlay.appendChild(counter)
        const step = tutorial.steps[stepIndex]
        if (step !== undefined) {
          const title = document.createElement('h2')
          title.className = 'step-title'
          title.textContent = msg(step.titleKey)
          const body = document.createElement('p')
          body.className = 'step-body'
          body.textContent = msg(step.bodyKey)
          const hint = document.createElement('p')
          hint.className = 'step-hint'
          hint.textContent = msg(step.hintKey)
          overlay.appendChild(title)
          overlay.appendChild(body)
          overlay.appendChild(hint)
        }
      }
      const actions = document.createElement('div')
      actions.className = 'actions'
      const exit = document.createElement('button')
      exit.setAttribute('data-vexel-tutorials-action', 'exit')
      exit.textContent = msg('tutorial.exit')
      exit.addEventListener('click', () => {
        tutorial = null
        render()
      })
      actions.appendChild(exit)
      if (!complete) {
        const step = tutorial.steps[stepIndex]
        if (step !== undefined) {
          const skip = document.createElement('button')
          skip.setAttribute('data-vexel-tutorials-action', 'skip')
          skip.textContent = msg('tutorial.skip')
          skip.addEventListener('click', () => {
            const result = recordStepState(
              progress,
              tutorial!,
              step.id,
              'skipped',
              resolved.now(),
              true
            )
            if (result.error === undefined) {
              progress = result.progress
              void resolved.progress.set(progress)
              live.textContent = msg('tutorial.skipped-step')
            } else {
              live.textContent = result.error
            }
            render()
          })
          const verify = document.createElement('button')
          verify.className = 'primary'
          verify.setAttribute('data-vexel-tutorials-action', 'verify')
          verify.textContent = msg('tutorial.verify')
          verify.addEventListener('click', () => {
            const probeOk = resolved.probe(step.probe)
            const result = recordStepState(
              progress,
              tutorial!,
              step.id,
              'verified',
              resolved.now(),
              probeOk
            )
            if (result.error !== undefined) {
              live.textContent = msg('tutorial.probe-failed')
            } else {
              progress = result.progress
              void resolved.progress.set(progress)
              live.textContent = isTutorialComplete(progress, tutorial!.id)
                ? msg('tutorial.all-done')
                : msg('tutorial.verified-step')
            }
            render()
          })
          actions.appendChild(skip)
          actions.appendChild(verify)
        }
      }
      overlay.appendChild(actions)
    }
  }

  void (async () => {
    try {
      const stored = await resolved.progress.get()
      if (stored !== null) progress = stored
    } catch {
      progress = { version: 1, tutorials: {} }
    }
    render()
  })()

  const handle: TutorialPanelHandle = {
    destroy(): void {
      host.remove()
    },
  }
  ;(host as TutorialHost).__vexelTutorialsHandle = handle
  return handle
}

/**
 * Register the tutorials feature: the `tutorials-open` tab message mounts
 * the panel into the page (self-gated by the M11 loader/URL gate and the
 * M6 registry); the teardown unregisters the listener and removes the
 * overlay. The notify handle is the registry-injected UI channel — kept
 * for the completion toast once the M33 queue carries tutorial events.
 */
export function initTutorials(_notify: NotifyFn): () => void {
  const onMessage = (message: unknown): undefined => {
    if (
      message !== null &&
      typeof message === 'object' &&
      (message as { type?: unknown }).type === TUTORIALS_OPEN_MESSAGE
    ) {
      mountTutorialsPanel(document.body)
    }
    return undefined
  }
  chrome.runtime.onMessage.addListener(onMessage)
  return () => {
    chrome.runtime.onMessage.removeListener(onMessage)
    for (const host of document.querySelectorAll('[data-vexel-ui="tutorials-panel"]')) {
      const handle = (host as TutorialHost).__vexelTutorialsHandle
      if (handle !== undefined) handle.destroy()
    }
  }
}
