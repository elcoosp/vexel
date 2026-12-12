/**
 * M85 (milestones/M85.md) — the conversation→tasks model (pure client
 * half): the M49 ResponseModel → the markdown the core detector eats,
 * the per-target capture plans (the file target rides the EXISTING
 * fs.write pipeline — no new wire method) and the clipboard capture the
 * registered feature lands.
 *
 * The acceptance criteria pinned where the test enforces them:
 *   - "Selected tasks land in the chosen target with backlinks." — the
 *     file plan and the clipboard text carry the thread/turn backlink.
 *   - "Tokens never leave the keychain/companion." — the issue target is
 *     refused without the companion keychain reference; no token field
 *     exists in any plan.
 *   - "Offline mode queues issue creation." — the offline dispatch parks
 *     the batch.
 */
import { describe, expect, it } from 'vitest'

import {
  answerToMarkdown,
  captureTasksToClipboard,
  collectChecklistItems,
  planTaskCapture,
} from '../../src/features/task-capture.ts'
import type { ResponseModel, ResponseTurnModel } from '../../src/adapters/response-model.ts'

function block(kind: string, text: string, extra: Record<string, unknown> = {}) {
  return { kind, provenance: 'reconstructed', text, ...extra }
}

function model(turns: Array<Partial<ResponseTurnModel>>): ResponseModel {
  return {
    adapter: 'google-ai-mode',
    // The unit project is node-env (no DOM): the model's turn root is an
    // opaque adapter handle the pure transform never touches.
    turns: turns.map((t) => ({
      root: {} as HTMLElement,
      complete: true,
      userText: null,
      blocks: [],
      ...t,
    })),
    coverage: { codeBlocks: 0, authoritative: 0, reconstructed: 0, authoritativeRatio: 0 },
  }
}

const ANSWER_MODEL = model([
  {
    blocks: [
      block('heading', 'Refactor plan', { level: 2 }),
      block('list', '- [ ] split the palette monolith\n- [x] move the trigger matcher'),
      block('text', 'Plain prose between the lists.'),
      block('list', '* [ ] wire the dirty roots invariant'),
    ],
  },
  { userText: 'please refactor', blocks: [block('text', 'please refactor')] },
  {
    blocks: [
      block('code', 'const x = 1', { language: 'ts' }),
      block('list', '1. [ ] measure the observer p95'),
    ],
  },
])

const TURN = { threadId: 'th-abc', turnId: 'turn-7' }

describe('answerToMarkdown + collectChecklistItems', () => {
  it('serializes answer turns (skipping user prompts) into detectable markdown', () => {
    const md = answerToMarkdown(ANSWER_MODEL)
    expect(md).toContain('## Refactor plan')
    expect(md).toContain('- [ ] split the palette monolith')
    expect(md).toContain('* [ ] wire the dirty roots invariant')
    expect(md).toContain('1. [ ] measure the observer p95')
    expect(md).not.toContain('please refactor')
    expect(md).not.toContain('const x = 1')
  })

  it('detects the checkbox tasks in document order with heading provenance', () => {
    const items = collectChecklistItems(ANSWER_MODEL)
    expect(items.map((i) => i.id)).toEqual([
      'split-the-palette-monolith',
      'move-the-trigger-matcher',
      'wire-the-dirty-roots-invariant',
      'measure-the-observer-p95',
    ])
    expect(items[0].heading).toBe('Refactor plan')
    expect(items[1].done).toBe(true)
  })
})

describe('planTaskCapture — per-target routing', () => {
  const items = collectChecklistItems(ANSWER_MODEL)
  const SELECTED = ['split-the-palette-monolith', 'measure-the-observer-p95']

  it('plans the TODO.md write through the core merge (backlinks included)', () => {
    const plan = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'todo-file' },
    })
    expect(plan.ok).toBe(true)
    expect(plan.file?.path).toBe('TODO.md')
    expect(plan.file?.written).toBe(2)
    expect(plan.file?.content).toContain('[thread th-abc / turn-7]')
  })

  it('plans a named workspace tasks file', () => {
    const plan = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'tasks-file', path: '.vexel/tasks.md' },
    })
    expect(plan.ok).toBe(true)
    expect(plan.file?.path).toBe('.vexel/tasks.md')
  })

  it('merges the existing file (the status sync — the file wins on done)', () => {
    const first = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'todo-file' },
    })
    const again = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'todo-file' },
      existingFile: first.file?.content,
    })
    expect(again.ok).toBe(true)
    expect(again.file?.written).toBe(0)
    expect(again.file?.content).toBe(first.file?.content)
  })

  it('renders the clipboard text with the backlink', () => {
    const plan = planTaskCapture({
      items,
      selected: ['wire-the-dirty-roots-invariant'],
      turn: TURN,
      target: { kind: 'clipboard' },
    })
    expect(plan.ok).toBe(true)
    expect(plan.clipboard?.text).toContain('- [ ] wire the dirty roots invariant')
    expect(plan.clipboard?.text).toContain('(from thread th-abc, turn-7)')
  })

  it('hides the issue target without the companion keychain reference', () => {
    const plan = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'issue', repo: 'elcoosp/vexel' },
      online: true,
      now: '2028-07-01T10:00:00.000Z',
    })
    expect(plan.ok).toBe(false)
    expect(plan.reason).toContain('keychain reference')
    expect(plan.issue).toBeUndefined()
  })

  it('queues the issue target offline and never embeds the reference', () => {
    const plan = planTaskCapture({
      items,
      selected: SELECTED,
      turn: TURN,
      target: { kind: 'issue', repo: 'elcoosp/vexel' },
      online: false,
      keychainRef: 'secret://github/default',
      now: '2028-07-01T10:00:00.000Z',
    })
    expect(plan.ok).toBe(true)
    expect(plan.issue?.queued).toBe(1)
    expect(JSON.stringify(plan)).not.toContain('secret://github/default')
  })
})

describe('captureTasksToClipboard — the registered feature seam', () => {
  it('writes the planned text and reports honest failures', async () => {
    const items = collectChecklistItems(ANSWER_MODEL)
    const written: string[] = []
    const ok = await captureTasksToClipboard(
      { items, selected: ['split-the-palette-monolith'], turn: TURN },
      { writeText: async (text) => void written.push(text) }
    )
    expect(ok.ok).toBe(true)
    expect(written[0]).toContain('- [ ] split the palette monolith')

    const fail = await captureTasksToClipboard(
      { items, selected: [], turn: TURN },
      { writeText: async () => undefined }
    )
    expect(fail.ok).toBe(false)
    expect(fail.reason).toContain('no tasks selected')
  })
})
