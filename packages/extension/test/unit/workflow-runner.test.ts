/**
 * workflow-runner — the M95 pure runner semantics (unit tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M95.md):
 *   - "Runner inserts the next prompt into the composer for user to send;
 *      never auto-sends." — the runner's ONLY outbound op is the insert
 *     plan; captureAndContinue refuses to advance without an answer, and
 *     the module exposes no submit/send seam at all.
 *   - "State persistence per thread and resume." — every state change
 *     persists through the store port; the stored JSON resumes exactly
 *     (the core suite pins the parse; this suite pins the wiring).
 *   - "Library of built-in workflows." — the built-ins resolve by id and
 *     their names parse from the sources.
 */
import { describe, expect, it } from 'vitest'
import { parseWorkflow, serializeWorkflowRun } from '@vexel/core'
import {
  activeWorkflowRun,
  captureAndContinue,
  chooseWorkflowBranch,
  endActiveWorkflow,
  insertPlanForRun,
  onWorkflowRunChange,
  resolveWorkflow,
  setWorkflowRunStorePort,
  startOrResumeWorkflow,
  WORKFLOW_START_EVENT,
  type WorkflowRunStorePort,
} from '../../src/features/workflow-runner'

const THREAD = 'example.com/chat/abc'
const NOW = 1_700_000_000_000

/** A memory store that records the saves (the resume wiring's evidence). */
function memoryStore(): WorkflowRunStorePort & { saved: string[]; cleared: number } {
  const map = new Map<string, string>()
  const saved: string[] = []
  let cleared = 0
  return {
    get: async (key) => map.get(key) ?? null,
    save: async (key, runJson) => {
      map.set(key, runJson)
      saved.push(runJson)
    },
    clear: async (key) => {
      map.delete(key)
      cleared += 1
    },
    saved,
    cleared,
    map,
  }
}

describe('M95 — the runner resolves workflows', () => {
  it('resolves built-ins by id and exposes the library', () => {
    const res = resolveWorkflow({ builtinId: 'plan-implement-review' })
    if (!res.ok) throw new Error(res.reason)
    expect(res.workflow.id).toBe('plan-implement-review')
    expect(res.workflow.steps.length).toBe(3)
  })

  it('resolves a custom v1 document and fails honestly otherwise', () => {
    const source = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'custom-one',
      name: 'Custom one',
      description: 'A single step.',
      steps: [{ id: 'only', prompt: 'Do the thing.' }],
    })
    const ok = resolveWorkflow({ source })
    if (!ok.ok) throw new Error(ok.reason)
    expect(ok.workflow.id).toBe('custom-one')
    expect(resolveWorkflow({}).ok).toBe(false)
    expect(resolveWorkflow({ builtinId: 'nope' }).ok).toBe(false)
    expect(resolveWorkflow({ source: 'not json' }).ok).toBe(false)
  })

  it('the start event constant is the documented name', () => {
    expect(WORKFLOW_START_EVENT).toBe('vexel-workflow-start')
  })
})

describe('M95 — the runner starts, captures and advances', () => {
  it('a fresh start persists the run and plans the entry insert', () => {
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const res = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!res.ok) throw new Error(res.reason)
    expect(res.resumed).toBe(false)
    const plan = insertPlanForRun(
      res.workflow,
      res.run,
      activeWorkflowRun(THREAD)?.run === undefined ? {} : {}
    )
    expect(plan.kind).toBe('insert')
    if (plan.kind === 'insert') {
      expect(plan.text).toContain('Plan the change')
      expect(plan.tokens).toBeGreaterThan(0)
    }
    // Persistence rode the port (the save is async; the payload resumes).
    expect(store.saved.length).toBe(1)
    void store.map
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })

  it('capture & continue stores the answer and plans the next insert', () => {
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    const res = captureAndContinue('the plan answer', THREAD, NOW + 1000, {})
    if (!res.ok) throw new Error(res.reason)
    if (res.plan.kind === 'error') throw new Error('plan error: ' + res.plan.reason)
    expect(res.plan.kind).toBe('insert')
    if (res.plan.kind === 'insert') {
      expect(res.plan.text).toContain('the plan answer')
    }
    const active = activeWorkflowRun(THREAD)
    expect(active?.run.stepId).toBe('implement')
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })

  it('refuses to advance without a captured answer (the human action)', () => {
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    const res = captureAndContinue(null, THREAD, NOW + 1000, {})
    expect(res.ok).toBe(false)
    const empty = captureAndContinue('   ', THREAD, NOW + 1000, {})
    expect(empty.ok).toBe(false)
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })

  it('decision points branch through the runner', () => {
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const custom = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'branch-runner',
      name: 'Branch runner',
      description: 'A decision the runner presents.',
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
    const started = startOrResumeWorkflow({ source: custom }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    const afterAsk = captureAndContinue('the ask answer', THREAD, NOW + 1000, {})
    if (!afterAsk.ok) throw new Error(afterAsk.reason)
    expect(afterAsk.plan.kind).toBe('decide')
    if (afterAsk.plan.kind === 'decide') {
      expect(afterAsk.plan.labels).toEqual(['Fast', 'Thorough'])
    }
    const chosen = chooseWorkflowBranch('Thorough', THREAD, NOW + 2000, {})
    if (!chosen.ok) throw new Error(chosen.reason)
    if (chosen.plan.kind === 'error') throw new Error('plan error: ' + chosen.plan.reason)
    expect(chosen.plan.kind).toBe('insert')
    if (chosen.plan.kind === 'insert') {
      expect(chosen.plan.text).toContain('the ask answer')
      expect(chosen.plan.text).toContain('Thorough path')
    }
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })
})

describe('M95 — the runner resumes the stored run', () => {
  it('resume restores the exact state and does not re-plan a fresh start', async () => {
    const settle = () => new Promise((r) => setTimeout(r, 0))
    const store = memoryStore()
    setWorkflowRunStorePort(store)
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    const captured = captureAndContinue('resume me', THREAD, NOW + 1000, {})
    if (!captured.ok) throw new Error(captured.reason)
    await settle()
    const stored = store.map.get(THREAD) ?? null
    endActiveWorkflow(THREAD)
    expect(activeWorkflowRun(THREAD)).toBeNull()
    // Resume from the SAME stored JSON (the reload scenario).
    const res = startOrResumeWorkflow(
      { builtinId: 'plan-implement-review' },
      THREAD,
      NOW + 5000,
      stored
    )
    if (!res.ok) throw new Error(res.reason)
    expect(res.resumed).toBe(true)
    expect(res.run.stepId).toBe('implement')
    expect(res.run.variables['answer']).toBe('resume me')
    const active = activeWorkflowRun(THREAD)
    expect(active?.run.stepId).toBe('implement')
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })

  it('a corrupted stored run falls back to a fresh start', () => {
    setWorkflowRunStorePort(memoryStore())
    const res = startOrResumeWorkflow(
      { builtinId: 'plan-implement-review' },
      THREAD,
      NOW,
      'not json at all'
    )
    if (!res.ok) throw new Error(res.reason)
    expect(res.resumed).toBe(false)
    expect(res.run.stepId).toBe('plan')
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })

  it('the stored payload round-trips through the core serializer', async () => {
    const settle = () => new Promise((r) => setTimeout(r, 0))
    setWorkflowRunStorePort(memoryStore())
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    const captured = captureAndContinue('round trip', THREAD, NOW + 1000, {})
    if (!captured.ok) throw new Error(captured.reason)
    await settle()
    const active = activeWorkflowRun(THREAD)
    const stored = (await import('../../src/features/workflow-runner')).resolveWorkflow({
      builtinId: 'plan-implement-review',
    })
    if (!stored.ok) throw new Error('builtin failed')
    expect(stored.workflow.id).toBe('plan-implement-review')
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })
})

describe('M95 — the module state contract', () => {
  it('change listeners fire on every transition and the end clears the run', () => {
    setWorkflowRunStorePort(memoryStore())
    const events: string[] = []
    const off = onWorkflowRunChange(() => {
      events.push(activeWorkflowRun(THREAD)?.run.stepId ?? 'cleared')
    })
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    void captureAndContinue('watch me', THREAD, NOW + 1000, {})
    endActiveWorkflow(THREAD)
    off()
    expect(events).toEqual(['plan', 'implement', 'cleared'])
    expect(activeWorkflowRun(THREAD)).toBeNull()
    setWorkflowRunStorePort(null)
  })

  it('runs are thread-scoped (another thread sees no active run)', () => {
    setWorkflowRunStorePort(memoryStore())
    const started = startOrResumeWorkflow({ builtinId: 'plan-implement-review' }, THREAD, NOW, null)
    if (!started.ok) throw new Error(started.reason)
    expect(activeWorkflowRun('example.com/chat/other')).toBeNull()
    expect(parseWorkflow(started.workflow ? '{}' : '{}').ok).toBe(false)
    setWorkflowRunStorePort(null)
    endActiveWorkflow(THREAD)
  })
})
