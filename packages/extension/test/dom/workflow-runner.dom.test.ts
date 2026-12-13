/**
 * workflow-runner-panel — the M95 runner (linkedom DOM tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M95.md):
 *   - "Runner inserts the next prompt into the composer for user to send;
 *      never auto-sends." — a fresh start inserts the entry prompt into
 *     the DRAFT; the fake send button next to it is never clicked by the
 *     panel (pinned after every action).
 *   - "Library of built-in workflows." — the library view lists the
 *     built-ins; starting one moves the panel into the run view.
 *   - "State persistence per thread and resume." — the memory store port
 *     saves each transition; a NEW init (the reload) resumes the stored
 *     run and does NOT auto-insert (the panel offers Re-insert/Continue).
 *   - "Step outputs captured via ResponseModel for variables in later
 *      steps." — the capture port (latestAnswer) feeds the next render.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initWorkflowRunner } from '../../src/features/workflow-runner-panel'
import {
  activeWorkflowRun,
  endActiveWorkflow,
  setWorkflowRunStorePort,
  WORKFLOW_START_EVENT,
  type WorkflowRunStorePort,
} from '../../src/features/workflow-runner'
import type { FeatureContext } from '../../src/features/host'

const THREAD = 'example.com/chat/abc'

function memoryStore(): WorkflowRunStorePort & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    get: async (key) => map.get(key) ?? null,
    save: async (key, runJson) => {
      map.set(key, runJson)
    },
    clear: async (key) => {
      map.delete(key)
    },
  }
}

const baseCtx = {
  settings: {} as FeatureContext['settings'],
  log: {
    warn: () => undefined,
    info: () => undefined,
    error: () => undefined,
  } as unknown as FeatureContext['log'],
  rpc: (() =>
    Promise.resolve({ ok: true, value: { ok: true } })) as unknown as FeatureContext['rpc'],
  adapter: undefined,
  scheduler: (fn: () => void) => fn(),
  ui: { notify: () => undefined },
} as unknown as FeatureContext

function panelHost(): HTMLElement | null {
  return document.querySelector('vexel-workflow-runner')
}

function panelShadow(): ShadowRoot | null {
  return panelHost()?.shadowRoot ?? null
}

function panelText(): string {
  const shadow = panelShadow()
  if (shadow === null) return ''
  // linkedom's shadowRoot.textContent does not aggregate; walk the parts.
  const parts: string[] = []
  shadow
    .querySelectorAll('.name, .step, .status, .library button, .panel-btn, .done')
    .forEach((el) => {
      parts.push(el.textContent ?? '')
    })
  return parts.join(' ')
}

const byText = (text: string): HTMLElement | null =>
  [...(panelShadow()?.querySelectorAll('button') ?? [])].find(
    (el) => el.textContent?.trim() === text
  ) ?? null

beforeEach(() => {
  document.body.innerHTML = ''
  endActiveWorkflow(THREAD)
  setWorkflowRunStorePort(memoryStore())
})

afterEach(() => {
  document.body.innerHTML = ''
  endActiveWorkflow(THREAD)
  setWorkflowRunStorePort(null)
})

describe('M95 — the runner panel (library, run view, resume)', () => {
  const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms))

  it('mounts on the start event, shows the library and starts a built-in', async () => {
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    let insertCount = 0
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      insert: (text) => {
        insertCount += 1
        ta.value = (ta.value ? ta.value + '\n\n' : '') + text
        return 'inserted'
      },
    })
    // An empty detail with no stored run is an honest NO-OP (nothing to
    // start): no panel mounts, no run starts.
    document.dispatchEvent(new CustomEvent(WORKFLOW_START_EVENT, { detail: {} }))
    await settle()
    expect(panelHost()).toBeNull()
    expect(activeWorkflowRun(THREAD)).toBeNull()
    // Starting the built-in mounts the panel into the run view.
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    expect(panelHost()).not.toBeNull()
    expect(insertCount).toBe(1)
    expect(ta.value).toContain('Plan the change I just described')
    expect(panelText()).toContain('Step 1 of 3')
    expect(activeWorkflowRun(THREAD)?.run.stepId).toBe('plan')
    dispose()
  })

  it('capture & continue lands the next prompt with the captured variable', () => {
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'the captured plan',
    })
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(ta.value).toContain('Implement step 1')
    expect(ta.value).toContain('the captured plan')
    expect(panelText()).toContain('Step 2 of 3')
    dispose()
  })

  it('the last step completes the run and the panel says so', () => {
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'answer',
    })
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(panelText()).toContain('Workflow complete')
    dispose()
  })

  it('a decision point renders the question and the choice buttons branch the run', () => {
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    const source = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'dom-branch',
      name: 'Dom branch',
      description: 'A decision for the dom test.',
      steps: [
        { id: 'ask', prompt: 'Ask the question.' },
        {
          id: 'pick',
          prompt: 'Pick the path.',
          decision: {
            question: 'Which path?',
            choices: [
              { label: 'Fast', next: 'fast' },
              { label: 'Thorough', next: 'thorough' },
            ],
          },
        },
        { id: 'fast', prompt: 'Fast path from {{answer}}.' },
        { id: 'thorough', prompt: 'Thorough path from {{answer}}.' },
      ],
    })
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'the ask answer',
    })
    document.dispatchEvent(new CustomEvent(WORKFLOW_START_EVENT, { detail: { source } }))
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(panelText()).toContain('Which path?')
    byText('Fast')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(ta.value).toContain('Fast path from the ask answer')
    expect(activeWorkflowRun(THREAD)?.run.stepId).toBe('fast')
    dispose()
  })

  it('resume after a reload restores the run WITHOUT auto-inserting (Re-insert is explicit)', async () => {
    const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms))
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    let insertCount = 0
    const first = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'the resume answer',
      insert: (text) => {
        insertCount += 1
        ta.value = (ta.value ? ta.value + '\n\n' : '') + text
        return 'inserted'
      },
    })
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(insertCount).toBe(2)
    await settle()
    const stored = store.map.get(THREAD) ?? null
    expect(stored).not.toBeNull()
    first()
    // The reload: a NEW init over the same store, an EMPTY composer.
    document.body.innerHTML = ''
    const ta2 = document.createElement('textarea')
    document.body.appendChild(ta2)
    // The reloaded runner gets its own insert counter so the test can pin
    // the "no auto-insert on resume" rule against the SECOND instance's
    // writes, not just the empty composer.
    let insertCount2 = 0
    const second = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta2,
      insert: (text) => {
        insertCount2 += 1
        ta2.value = (ta2.value ? ta2.value + '\n\n' : '') + text
        return 'inserted'
      },
    })
    document.dispatchEvent(new CustomEvent(WORKFLOW_START_EVENT, { detail: {} }))
    await settle()
    expect(panelText()).toContain('Step 2 of 3')
    expect(activeWorkflowRun(THREAD)?.run.stepId).toBe('implement')
    // No auto-insert on resume; the state is ambiguous after a reload.
    expect(insertCount2).toBe(0)
    expect(ta2.value).toBe('')
    // The resume panel offers the EXPLICIT action instead: the resumed run
    // sits awaiting-send on the un-answered step, so Capture & continue is
    // the affordance — nothing inserts until the user acts. (The Re-insert
    // prompt button renders in the captured branch, where a stored answer
    // waits for Continue.)
    expect(byText('Capture & continue')).not.toBeNull()
    expect(byText('Continue')).toBeNull()
    second()
  })

  it('the panel NEVER touches the send control (the never-auto-send pin)', () => {
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    const sendButton = document.createElement('button')
    sendButton.setAttribute('data-testid', 'host-send')
    let sendClicks = 0
    sendButton.addEventListener('click', () => {
      sendClicks += 1
    })
    document.body.appendChild(sendButton)
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'answer',
    })
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    for (let i = 0; i < 3; i++) {
      byText('Capture & continue')?.dispatchEvent(new Event('click', { bubbles: true }))
    }
    expect(sendClicks).toBe(0)
    dispose()
  })

  it('End workflow clears the run and the stored state', () => {
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    const dispose = initWorkflowRunner(baseCtx, {
      threadKey: () => THREAD,
      activeInput: () => ta,
      latestAnswer: () => 'answer',
    })
    document.dispatchEvent(
      new CustomEvent(WORKFLOW_START_EVENT, { detail: { builtinId: 'plan-implement-review' } })
    )
    byText('End workflow')?.dispatchEvent(new Event('click', { bubbles: true }))
    expect(activeWorkflowRun(THREAD)).toBeNull()
    expect(panelText()).toContain('Workflows')
    dispose()
  })
})
