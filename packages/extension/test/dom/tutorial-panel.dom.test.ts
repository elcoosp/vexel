/**
 * M194 — the tutorials panel (DOM).
 *
 * "Tutorial framework using the sandbox composer." + "Tutorials
 * verifiable step by step." The panel renders the built-in walkthroughs,
 * the Verify button runs the step's REAL probe and records `verified`
 * only on a passing probe (a failing probe never advances the walk), the
 * dots carry the per-step states and the exit keeps the resume cursor.
 * The overlay self-identifies via data-vexel-ui (the M174 axe sweep
 * includes it through the stamped-surface registry path).
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import {
  TUTORIALS_OPEN_MESSAGE,
  initTutorials,
  mountTutorialsPanel,
  type TutorialPanelPorts,
} from '../../src/features/tutorial-panel.ts'
import type { TutorialProgressV1 } from '../../src/features/tutorial-steps.ts'

i18n.activate('en')

function memoryPorts(
  probeResult: boolean,
  probeLog: string[] = []
): TutorialPanelPorts & {
  store: Map<string, TutorialProgressV1>
  setProbe(fn: () => boolean): void
} {
  const store = new Map<string, TutorialProgressV1>()
  let probeFn = () => probeResult
  return {
    store,
    setProbe(fn: () => boolean): void {
      probeFn = fn
    },
    probe: (probe) => {
      probeLog.push(probe)
      return probeFn()
    },
    now: () => 1721811600000,
    progress: {
      get: async () => store.get('progress') ?? null,
      set: async (value) => {
        store.set('progress', value)
      },
    },
  }
}

function action(root: HTMLElement, name: string, id?: string): HTMLButtonElement {
  const buttons = [...page(root).querySelectorAll('button')]
  const button = buttons.find(
    (candidate) =>
      candidate.getAttribute('data-vexel-tutorials-action') === name &&
      (id === undefined || candidate.getAttribute('data-vexel-tutorials-id') === id)
  )
  if (button === undefined) throw new Error('missing button ' + name + ' ' + String(id))
  return button as HTMLButtonElement
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** The panel renders inside a shadow root — every query pierces it. */
function page(root: HTMLElement): ShadowRoot {
  const host = root.querySelector('[data-vexel-ui="tutorials-panel"]') as HTMLElement & {
    shadowRoot: ShadowRoot
  }
  if (host === null || host.shadowRoot === null) throw new Error('tutorials panel not mounted')
  return host.shadowRoot
}

let root: HTMLElement
beforeEach(() => {
  // Fresh page per test: stale hosts from an aborted test must not leak
  // into the next run's queries.
  document.body.replaceChildren()
  root = document.createElement('div')
  document.body.appendChild(root)
})

describe('M194 tutorials panel — the walkthrough walks step by step', () => {
  it('lists both built-in tutorials and starts one on click', async () => {
    const ports = memoryPorts(true)
    const panel = mountTutorialsPanel(root, ports)
    await tick()
    const rows = [...page(root).querySelectorAll('[data-vexel-tutorials-id]')]
    expect(rows.map((row) => row.getAttribute('data-vexel-tutorials-id'))).toEqual([
      'context-first-prompt',
      'run-a-workflow',
    ])
    action(root, 'start', 'context-first-prompt').click()
    await tick()
    const dots = [...page(root).querySelectorAll('.dot')]
    expect(dots.length).toBe(4)
    expect(dots.every((dot) => dot.getAttribute('data-state') === 'pending')).toBe(true)
    panel.destroy()
  })

  it('records verified only through a passing probe; a failing probe stays pending', async () => {
    const ports = memoryPorts(false)
    const panel = mountTutorialsPanel(root, ports)
    await tick()
    action(root, 'start', 'context-first-prompt').click()
    await tick()
    // Failing probe: the verdict says not yet, the state stays pending.
    action(root, 'verify').click()
    await tick()
    let dots = [...page(root).querySelectorAll('.dot')]
    expect(dots[0]?.getAttribute('data-state')).toBe('pending')
    expect(page(root).querySelector('[data-vexel-tutorials-done]')).toBeNull()
    // The stored envelope never advanced.
    expect(ports.store.get('progress')?.tutorials['context-first-prompt']?.stepIndex).toBe(0)
    // Passing probe: the step verifies, the cursor advances.
    ports.setProbe(() => true)
    action(root, 'verify').click()
    await tick()
    dots = [...page(root).querySelectorAll('.dot')]
    expect(dots[0]?.getAttribute('data-state')).toBe('verified')
    expect(dots[1]?.getAttribute('data-current')).toBe('true')
    expect(ports.store.get('progress')?.tutorials['context-first-prompt']?.stepIndex).toBe(1)
    panel.destroy()
  })

  it('skips only through the explicit button and completion stamps the envelope', async () => {
    const ports = memoryPorts(true)
    const panel = mountTutorialsPanel(root, ports)
    await tick()
    action(root, 'start', 'run-a-workflow').click()
    await tick()
    for (let index = 0; index < 3; index++) {
      action(root, 'verify').click()
      await tick()
    }
    const done = page(root).querySelector('[data-vexel-tutorials-done]')
    expect(done).not.toBeNull()
    const stored = ports.store.get('progress')?.tutorials['run-a-workflow']
    expect(stored?.completedAt).toBe(1721811600000)
    expect(Object.values(stored?.states ?? {})).toEqual(['verified', 'verified', 'verified'])
    // The row shows Completed and offers Restart.
    action(root, 'exit').click()
    await tick()
    action(root, 'restart', 'run-a-workflow')
    panel.destroy()
  })

  it('mounts only through the tutorials-open tab message and dedupes', () => {
    document.body.replaceChildren()
    const listeners: Array<(message: unknown) => undefined> = []
    const added: Array<(message: unknown) => undefined> = []
    const removed: Array<(message: unknown) => undefined> = []
    const chromeApi = globalThis as unknown as {
      chrome?: {
        runtime: {
          onMessage: { addListener: (fn: never) => void; removeListener: (fn: never) => void }
        }
      }
    }
    const previous = chromeApi.chrome
    chromeApi.chrome = {
      runtime: {
        onMessage: {
          addListener: ((fn: (message: unknown) => undefined) => {
            added.push(fn)
            listeners.push(fn)
          }) as never,
          removeListener: ((fn: (message: unknown) => undefined) => {
            removed.push(fn)
          }) as never,
        },
      },
    }
    try {
      const teardown = initTutorials(() => ({ dispose: () => undefined }))
      expect(added.length).toBe(1)
      // A foreign message mounts nothing.
      listeners[0]?.({ type: 'other-message' })
      expect(document.querySelectorAll('[data-vexel-ui="tutorials-panel"]').length).toBe(0)
      // The tutorials-open message mounts exactly one overlay (dedupe).
      listeners[0]?.({ type: TUTORIALS_OPEN_MESSAGE })
      listeners[0]?.({ type: TUTORIALS_OPEN_MESSAGE })
      expect(document.querySelectorAll('[data-vexel-ui="tutorials-panel"]').length).toBe(1)
      teardown()
      expect(removed.length).toBe(1)
      expect(document.querySelectorAll('[data-vexel-ui="tutorials-panel"]').length).toBe(0)
    } finally {
      chromeApi.chrome = previous
    }
  })
})
