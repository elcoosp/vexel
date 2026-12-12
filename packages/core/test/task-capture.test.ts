/**
 * M85 — Conversation to tasks: checklists, TODO.md, issues (core half:
 * the checklist detector with provenance, the TODO.md/tasks-file planner
 * with backlinks and two-way status sync, the clipboard plan, and the
 * issue-dispatch planner with the offline queue and the rate limit).
 *
 * milestones/M85.md scope, quoted verbatim:
 *   - "Checklist detection from lists/headings; manual selection fallback."
 *   - "Targets: `TODO.md`, workspace tasks file, clipboard now; GitHub
 *     issue creation is enabled once M86 (keychain) is available — until
 *     then the issue target is hidden, never falling back to storing a
 *     token in the extension."
 *   - "Link tasks back to thread turns."
 *   - "Status sync (checked in file ↔ UI)."
 *   - "Rate-limit and error handling."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Selected tasks land in the chosen target with backlinks." — the
 *     TODO.md body carries the per-turn backlink line for every captured
 *     item and the clipboard text names the thread/turn.
 *   - "Tokens never leave the keychain/companion." — the dispatch plan
 *     carries NO token field anywhere; the issue target is refused
 *     without a companion-held keychain reference and the planned payload
 *     never embeds the reference value.
 *   - "Offline mode queues issue creation." — an offline dispatch parks
 *     the tasks in the bounded queue instead of dropping them.
 */
import { describe, expect, it } from 'vitest'
import {
  detectChecklistItems,
  parseTaskFile,
  planClipboardText,
  planIssueDispatch,
  planTaskFileWrite,
  type ChecklistItem,
} from '../src/task-capture.ts'

const ANSWER = [
  '# Refactor plan',
  '',
  '## Composer',
  '',
  '- [ ] split the palette monolith into a state machine',
  '- [x] move the trigger matcher behind a predicate',
  '* [ ] wire the dirty roots invariant',
  '1. [ ] measure the observer delivery p95',
  '',
  '## Notes',
  '',
  '- this bullet is not a task (no checkbox)',
  '- a plain bullet with a literal [ ] marker mid-text is prose, not a task',
].join('\n')

function item(ids: string, items: readonly ChecklistItem[]): ChecklistItem {
  const found = items.find((i) => i.id === ids)
  if (!found) throw new Error('missing item ' + ids)
  return found
}

describe('detectChecklistItems — "Checklist detection from lists/headings"', () => {
  it('finds checkbox items in every list shape with heading provenance', () => {
    const items = detectChecklistItems(ANSWER)
    expect(items.map((i) => i.id)).toEqual([
      'split-the-palette-monolith-into-a-state',
      'move-the-trigger-matcher-behind-a-predic',
      'wire-the-dirty-roots-invariant',
      'measure-the-observer-delivery-p95',
    ])
    const first = item('split-the-palette-monolith-into-a-state', items)
    expect(first.text).toBe('split the palette monolith into a state machine')
    expect(first.done).toBe(false)
    expect(first.line).toBe(5)
    expect(first.heading).toBe('Composer')
    expect(item('move-the-trigger-matcher-behind-a-predic', items).done).toBe(true)
    expect(item('wire-the-dirty-roots-invariant', items).source).toBe('checkbox')
    expect(item('measure-the-observer-delivery-p95', items).line).toBe(8)
  })

  it('never promotes plain bullets or prose into tasks', () => {
    const items = detectChecklistItems(ANSWER)
    expect(items.some((i) => i.text.includes('not a task'))).toBe(false)
    expect(items.some((i) => i.text.includes('verbatim'))).toBe(false)
    expect(items.some((i) => i.text.includes('Refactor plan'))).toBe(false)
  })

  it('keeps duplicate texts addressable via a deterministic suffix', () => {
    const items = detectChecklistItems('- [ ] same\n- [ ] same\n- [ ] same')
    expect(items.map((i) => i.id)).toEqual(['same', 'same-2', 'same-3'])
  })

  it('returns nothing for answers without checkboxes', () => {
    expect(detectChecklistItems('plain prose\n- a bullet\n# A heading')).toEqual([])
  })
})

describe('planTaskFileWrite — "Selected tasks land in the chosen target with backlinks."', () => {
  const items = detectChecklistItems(ANSWER)
  const turn = { threadId: 'th-abc', turnId: 'turn-7' }

  it('renders a TODO.md body with a per-turn backlink and heading sections', () => {
    const plan = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state', 'measure-the-observer-delivery-p95'],
      turn,
    })
    expect(plan.ok).toBe(true)
    expect(plan.path).toBe('TODO.md')
    const body = plan.content ?? ''
    expect(body).toContain('- [ ] split the palette monolith into a state machine')
    expect(body).toContain('- [ ] measure the observer delivery p95')
    // The backlink is the captured provenance, not an invented URL.
    expect(body).toContain('[thread th-abc / turn-7]')
    expect(plan.written).toBe(2)
  })

  it('targets a workspace tasks file when the caller names one', () => {
    const plan = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state'],
      turn,
      targetPath: '.vexel/tasks.md',
    })
    expect(plan.ok).toBe(true)
    expect(plan.path).toBe('.vexel/tasks.md')
  })

  it('refuses path-unsafe target paths before anything is planned', () => {
    const plan = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state'],
      turn,
      targetPath: '../escape.md',
    })
    expect(plan.ok).toBe(false)
    expect(plan.content).toBeUndefined()
  })

  it('merges status sync: the file flips the UI state for known items', () => {
    const first = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state', 'measure-the-observer-delivery-p95'],
      turn,
    })
    const second = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state', 'measure-the-observer-delivery-p95'],
      turn,
      existing: first.content,
    })
    expect(second.ok).toBe(true)
    expect(second.synced).toBe(0)
    // The plan is idempotent: re-capturing the same selection rewrites the
    // same body (no duplicate rows, no duplicate backlinks).
    expect(second.content).toBe(first.content)
  })

  it('flips a checked file row back to the UI without duplicating it', () => {
    const first = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state'],
      turn,
    })
    // The user checked the row in the file; the UI state arrives stale
    // (done=false in the detected item) — the file wins, one row only.
    const checkedInFile = (first.content ?? '').replace(
      '- [ ] split the palette monolith',
      '- [x] split the palette monolith'
    )
    const merged = planTaskFileWrite({
      items,
      selected: ['split-the-palette-monolith-into-a-state'],
      turn,
      existing: checkedInFile,
    })
    expect(merged.synced).toBe(1)
    expect(merged.content).toBe(checkedInFile)
    const reparsed = parseTaskFile(checkedInFile)
    expect(reparsed.items[0]?.done).toBe(true)
  })

  it('refuses an empty selection honestly', () => {
    const plan = planTaskFileWrite({ items, selected: [], turn })
    expect(plan.ok).toBe(false)
    expect(plan.reason).toContain('no tasks selected')
  })
})

describe('planClipboardText — the clipboard target', () => {
  it('renders markdown checkboxes plus the thread/turn backlink', () => {
    const items = detectChecklistItems(ANSWER)
    const plan = planClipboardText({
      items,
      selected: ['wire-the-dirty-roots-invariant'],
      turn: { threadId: 'th-abc', turnId: 'turn-7' },
    })
    expect(plan.ok).toBe(true)
    expect(plan.text).toBe('- [ ] wire the dirty roots invariant\n\n(from thread th-abc, turn-7)')
  })
})

describe('planIssueDispatch — "Tokens never leave the keychain/companion."', () => {
  const items = detectChecklistItems(ANSWER)
  const turn = { threadId: 'th-abc', turnId: 'turn-7' }
  const base = {
    items,
    selected: ['split-the-palette-monolith-into-a-state'],
    turn,
    now: '2028-07-01T10:00:00.000Z',
  }

  it('hides the issue target without a companion keychain reference', () => {
    const plan = planIssueDispatch({ ...base, online: true, repo: 'elcoosp/vexel' })
    expect(plan.ok).toBe(false)
    expect(plan.reason).toContain('keychain reference')
    expect(plan.payload).toBeUndefined()
  })

  it('dispatches with a keychain ref and never embeds the ref or a token', () => {
    const plan = planIssueDispatch({
      ...base,
      online: true,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
    })
    expect(plan.ok).toBe(true)
    expect(plan.dispatched).toBe(1)
    const payload = plan.payload
    expect(payload?.title).toContain('split the palette monolith')
    expect(payload?.body).toContain('split the palette monolith into a state machine')
    expect(payload?.body).toContain('th-abc')
    // The canary: no token, no secret reference value in the payload.
    expect(payload?.body).not.toContain('secret://')
    expect(payload?.body.toLowerCase()).not.toContain('token')
    expect(JSON.stringify(plan)).not.toContain('secret://github/default')
  })

  it('queues when offline — "Offline mode queues issue creation."', () => {
    const plan = planIssueDispatch({
      ...base,
      online: false,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
    })
    expect(plan.ok).toBe(true)
    expect(plan.queued).toBe(1)
    expect(plan.dispatched).toBeUndefined()
  })

  it('rate-limits the dispatch window and reports the retry time', () => {
    const plan = planIssueDispatch({
      ...base,
      online: true,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
      attemptsInWindow: 5,
    })
    expect(plan.ok).toBe(false)
    expect(plan.reason).toContain('rate limit')
    expect(plan.nextAttemptAt).toBe('2028-07-01T10:01:00.000Z')
  })

  it('drains the offline queue first when connectivity returns', () => {
    const plan = planIssueDispatch({
      ...base,
      online: true,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
      queuedBefore: 3,
    })
    expect(plan.ok).toBe(true)
    expect(plan.dispatched).toBe(4)
  })

  it('caps the offline queue instead of growing without bound', () => {
    const plan = planIssueDispatch({
      ...base,
      online: false,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
      queuedBefore: 20,
    })
    expect(plan.ok).toBe(false)
    expect(plan.reason).toContain('queue is full')
  })
})
