/**
 * autolabel-manager — the M110 background-side manager (unit tests).
 *
 *   M110 (milestones/M110.md) test plan: "Unit: queue behavior." — the
 *   manager is pinned over injected ports: the batch progress table, the
 *   AI tier → heuristic fallback (acceptance: "Works offline."), the
 *   epoch cancellation, the idle-scheduling gate (the M105 governor), and
 *   the end-to-end "Never overwrites user edits." rule through the queue.
 */
import { describe, expect, it } from 'vitest'

import {
  createAutoLabelManager,
  type AutoLabelAiOutcome,
  type AutoLabelManagerPorts,
} from '../../src/features/autolabel-manager.ts'
import {
  planCaptureThreads,
  planRenameThread,
  type LibraryThreadV1,
} from '../../src/features/thread-library.ts'
import type { AiTaskId } from '../../src/features/ai-capability.ts'
import type { ExportTurn } from '@vexel/core'

const NOW = 1_700_000_000_000

function turn(id: string, prompt: string | null, text: string): ExportTurn {
  return { id, prompt, blocks: [{ kind: 'text', text }], attachments: [] }
}

function fixtureThreads(count: number): LibraryThreadV1[] {
  const threads: LibraryThreadV1[] = []
  for (let i = 0; i < count; i++) {
    const res = planCaptureThreads(
      threads,
      {
        turns: [
          turn(
            't' + i,
            'postgres planner tuning question ' + i,
            'postgres planner postgres planner notes ' + i
          ),
        ],
        capturedAt: NOW + i,
      },
      { now: NOW + i }
    )
    if ('added' in res && res.added.length === 1) threads.push(...res.added)
  }
  return threads
}

function makePorts(threads: LibraryThreadV1[]): AutoLabelManagerPorts & {
  saved: LibraryThreadV1[][]
  aiCalls: Array<{ task: AiTaskId; input: string }>
  aiReply: (req: { task: AiTaskId; input: string }) => Promise<AutoLabelAiOutcome>
  release?: () => void
} {
  let store = threads
  const saved: LibraryThreadV1[][] = []
  const aiCalls: Array<{ task: AiTaskId; input: string }> = []
  let aiReply: (req: {
    task: AiTaskId
    input: string
  }) => Promise<AutoLabelAiOutcome> = async () => ({ outcome: 'degraded', reason: 'no-capability' })
  const ports = {
    saved,
    aiCalls,
    set aiReply(fn: (req: { task: AiTaskId; input: string }) => Promise<AutoLabelAiOutcome>) {
      aiReply = fn
    },
    get aiReply() {
      return aiReply
    },
    aiRun: async (req: { task: AiTaskId; input: string; timeoutMs: number }) => {
      aiCalls.push({ task: req.task, input: req.input })
      return aiReply(req)
    },
    loadThreads: async () => [...store],
    saveThreads: async (next: readonly LibraryThreadV1[]) => {
      store = [...next]
      saved.push([...next])
      return true
    },
    locale: async () => 'en',
    battery: async () => null,
    saveData: () => false,
  }
  return ports as unknown as AutoLabelManagerPorts & {
    saved: LibraryThreadV1[][]
    aiCalls: Array<{ task: AiTaskId; input: string }>
    aiReply: (req: { task: AiTaskId; input: string }) => Promise<AutoLabelAiOutcome>
  }
}

describe('the M110 autolabel manager — queue behavior', () => {
  it('a heuristic-only batch labels every pending thread offline', async () => {
    const ports = makePorts(fixtureThreads(3))
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({}, { enabled: true, aiEnabled: false })
    expect(progress.ok).toBe(true)
    expect(progress.complete).toBe(true)
    expect(progress.done).toBe(3)
    expect(progress.total).toBe(3)
    expect(progress.percent).toBe(100)
    expect(progress.titled).toBe(3)
    expect(progress.summarized).toBe(3)
    expect(progress.tagged).toBe(3)
    expect(ports.aiCalls).toEqual([])
    const final = ports.saved[ports.saved.length - 1]!
    for (const thread of final) {
      expect(thread.titleProvenance).toBe('auto')
      expect(thread.summaryProvenance).toBe('auto')
      expect(thread.tagsProvenance).toBe('auto')
      expect(thread.title.length).toBeGreaterThan(0)
    }
    // A second batch is a no-op — nothing is pending.
    const second = await manager.runBatch({}, { enabled: true, aiEnabled: false })
    expect(second.done).toBe(0)
    expect(second.complete).toBe(true)
  })

  it('the AI tier serves the run and a degraded answer falls back to the heuristic', async () => {
    const ports = makePorts(fixtureThreads(1))
    let degraded = false
    ports.aiReply = async () =>
      degraded
        ? { outcome: 'degraded', reason: 'no-capability' }
        : { outcome: 'done', text: 'AI generated title' }
    const manager = createAutoLabelManager(ports)
    const first = await manager.runBatch({}, { enabled: true, aiEnabled: true })
    expect(first.titled).toBe(1)
    expect(ports.aiCalls[0]!.task).toBe('prompt')
    expect(ports.saved[ports.saved.length - 1]![0]!.title).toBe('AI generated title')

    // A fresh store, the AI degraded: the heuristic fills in (offline).
    const ports2 = makePorts(fixtureThreads(1))
    ports2.aiReply = async () => ({ outcome: 'degraded', reason: 'no-capability' })
    const manager2 = createAutoLabelManager(ports2)
    const second = await manager2.runBatch({}, { enabled: true, aiEnabled: true })
    expect(second.titled).toBe(1)
    expect(second.summarized).toBe(1)
    expect(second.tagged).toBe(1)
    const labeled = ports2.saved[ports2.saved.length - 1]![0]!
    expect(labeled.titleProvenance).toBe('auto')
    expect(labeled.title).not.toBe('')
    void degraded
  })

  it('a thread with no derivable tags records the attempt, never fabricates', async () => {
    const threads: LibraryThreadV1[] = []
    const res = planCaptureThreads(
      threads,
      { turns: [turn('t0', 'Fix this', 'one unique line only')], capturedAt: NOW },
      { now: NOW }
    )
    if (!('added' in res) || res.added.length !== 1) throw new Error('fixture failed')
    const ports = makePorts([res.added[0]!])
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({}, { enabled: true, aiEnabled: false })
    expect(progress.complete).toBe(true)
    expect(progress.tagged).toBe(0)
    const final = ports.saved[ports.saved.length - 1]![0]!
    // The attempt marker stops the queue from re-selecting the thread.
    expect(final.tagsProvenance).toBe('auto')
    expect(final.autoTags).toEqual([])
  })

  it('never overwrites user edits end-to-end through the batch', async () => {
    const threads = fixtureThreads(1)
    const renamed = planRenameThread(threads, threads[0]!.id, 'Human title', NOW + 9)
    const ports = makePorts(renamed)
    ports.aiReply = async () => ({ outcome: 'done', text: 'Machine title' })
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({}, { enabled: true, aiEnabled: true })
    expect(progress.complete).toBe(true)
    // The rename kept the human title; the AI run never touched it.
    const final = ports.saved[ports.saved.length - 1]![0]!
    expect(final.title).toBe('Human title')
    expect(final.titleProvenance).toBe('edited')
    expect(progress.titled).toBe(0)
    expect(progress.summarized).toBe(1)
  })

  it('cancel() drops the in-flight batch (stale epoch, no save)', async () => {
    const threads = fixtureThreads(2)
    const ports = makePorts(threads)
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    ports.aiReply = async () => {
      await gate
      return { outcome: 'done', text: 'Late AI title' }
    }
    const manager = createAutoLabelManager(ports)
    const pending = manager.runBatch({}, { enabled: true, aiEnabled: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(manager.cancel()).toBe(true)
    release!()
    const progress = await pending
    expect(progress.reason).toBe('cancelled')
    expect(progress.complete).toBe(false)
    // The in-flight thread never landed — no save call, no label.
    expect(ports.saved).toEqual([])
    expect(ports.saved.length).toBe(0)
    const after = await (async () => {
      const res = await manager.runBatch({}, { enabled: true, aiEnabled: false })
      return res
    })()
    expect(after.titled).toBe(2)
  })

  it('a disabled opt-in refuses the batch', async () => {
    const ports = makePorts(fixtureThreads(1))
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({}, { enabled: false, aiEnabled: false })
    expect(progress.ok).toBe(false)
    expect(progress.reason).toBe('disabled')
  })

  it('the batch cap bounds one idle slice', async () => {
    const ports = makePorts(fixtureThreads(5))
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({ limit: 2 }, { enabled: true, aiEnabled: false })
    expect(progress.done).toBe(2)
    expect(progress.total).toBe(2)
    expect(progress.complete).toBe(true)
  })

  it('maybeStartScheduled defers on the M105 governor and runs when idle', async () => {
    const ports = makePorts(fixtureThreads(1))
    const manager = createAutoLabelManager(ports)
    // Not idle → the table defers, nothing runs.
    const deferred = await manager.maybeStartScheduled({
      enabled: true,
      aiEnabled: false,
      idle: false,
    })
    expect(deferred).toBe(null)
    // Data-saver → the governor defers.
    const saverPorts = makePorts(fixtureThreads(1))
    saverPorts.saveData = () => true
    const saverManager = createAutoLabelManager(saverPorts)
    const saver = await saverManager.maybeStartScheduled({
      enabled: true,
      aiEnabled: false,
      idle: true,
    })
    expect(saver).toBe(null)
    // Idle + governor ok → one batch runs.
    const ran = await manager.maybeStartScheduled({ enabled: true, aiEnabled: false, idle: true })
    expect(ran).not.toBe(null)
    expect(ran!.complete).toBe(true)
    expect(ran!.titled).toBe(1)
  })

  it('an unavailable store answers a typed degradation, never a throw', async () => {
    const ports = makePorts([])
    ports.loadThreads = async () => null
    const manager = createAutoLabelManager(ports)
    const progress = await manager.runBatch({}, { enabled: true, aiEnabled: false })
    expect(progress.ok).toBe(false)
    expect(progress.reason).toBe('store-unavailable')
  })
})
