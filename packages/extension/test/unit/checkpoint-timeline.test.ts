/**
 * M81 (milestones/M81.md) — the checkpoint timeline model (pure half).
 * "Timeline UI with diff and restore (full or per-file)": the timeline
 * view + summary, the restore preview (the diff the surface renders), and
 * the two-click confirm state machine.
 */
import { describe, expect, it } from 'vitest'

import {
  armTimelineConfirm,
  confirmArmed,
  disarmTimelineConfirm,
  idleTimelineConfirm,
  planCheckpointRestorePreview,
  planCheckpointTimeline,
  type CheckpointListAnswer,
  type CheckpointRestoreAnswer,
} from '../../src/features/checkpoint-timeline.ts'

const LIST: CheckpointListAnswer = {
  ok: true,
  value: {
    ok: true,
    count: 3,
    entries: [
      { id: 'c3', ts: 3000, files: 10, bytes: 5000, label: 'after run', auto: true },
      { id: 'c2', ts: 2000, files: 12, bytes: 6200, label: 'manual', pinned: true },
      { id: 'c1', ts: 1000, files: 8, bytes: 4000 },
    ],
  },
}

describe('M81 planCheckpointTimeline', () => {
  it('keeps the wire order (newest first) and sums the badges', () => {
    const view = planCheckpointTimeline(LIST)
    expect(view.rows.map((r) => r.id)).toEqual(['c3', 'c2', 'c1'])
    expect(view.summary).toEqual({ total: 3, auto: 1, manual: 2, pinned: 1 })
  })

  it('a failed answer is an empty timeline, never a stale view', () => {
    const view = planCheckpointTimeline({ ok: false, error: { code: 'E_DENIED' } })
    expect(view.rows).toEqual([])
    expect(view.summary.total).toBe(0)
  })
})

describe('M81 planCheckpointRestorePreview — the diff the timeline renders', () => {
  it('exposes the plan (file set, byte counts, left-in-place) from a dryRun', () => {
    const res: CheckpointRestoreAnswer = {
      ok: true,
      value: {
        ok: true,
        plan: {
          id: 'c3',
          mode: 'full',
          totalBytes: 5000,
          files: [
            { relPath: 'a.txt', bytes: 100 },
            { relPath: 'src/b.ts', bytes: 4000 },
          ],
          requested: [],
        },
        restored: 0,
        bytes: 0,
        leftInPlace: ['new-later.txt'],
      },
    }
    const preview = planCheckpointRestorePreview(res)
    expect(preview.restorable).toBe(true)
    expect(preview.mode).toBe('full')
    expect(preview.files.map((f) => f.relPath)).toEqual(['a.txt', 'src/b.ts'])
    expect(preview.totalBytes).toBe(5000)
    expect(preview.leftInPlace).toEqual(['new-later.txt'])
    expect(preview.restored).toBe(0)
  })

  it('the executed restore carries the restored counts', () => {
    const res: CheckpointRestoreAnswer = {
      ok: true,
      value: {
        ok: true,
        plan: {
          id: 'c3',
          mode: 'files',
          totalBytes: 100,
          files: [{ relPath: 'a.txt', bytes: 100 }],
          requested: ['a.txt'],
        },
        restored: 1,
        bytes: 100,
        leftInPlace: [],
      },
    }
    const preview = planCheckpointRestorePreview(res)
    expect(preview.restored).toBe(1)
    expect(preview.mode).toBe('files')
  })

  it('failures are honestly NOT restorable with the message', () => {
    const denied = planCheckpointRestorePreview({ ok: false, error: { code: 'E_NOT_FOUND' } })
    expect(denied.restorable).toBe(false)
    expect(denied.message).toBe('E_NOT_FOUND')
    const empty = planCheckpointRestorePreview({
      ok: true,
      value: { ok: false, error: 'E_NO_ENTRY' },
    })
    expect(empty.restorable).toBe(false)
    expect(empty.message).toBe('E_NO_ENTRY')
  })
})

describe('M81 the two-click restore confirm', () => {
  it('arms, executes only on the second click of the SAME row, disarms', () => {
    let state = idleTimelineConfirm()
    expect(confirmArmed(state, 'c1')).toBe(false)
    state = armTimelineConfirm(state, 'c1')
    expect(confirmArmed(state, 'c1')).toBe(true)
    expect(confirmArmed(state, 'c2')).toBe(false)
    state = disarmTimelineConfirm()
    expect(confirmArmed(state, 'c1')).toBe(false)
    // Re-arming another row moves the arm (no stale confirm).
    state = armTimelineConfirm(idleTimelineConfirm(), 'c1')
    state = armTimelineConfirm(state, 'c2')
    expect(confirmArmed(state, 'c1')).toBe(false)
    expect(confirmArmed(state, 'c2')).toBe(true)
  })
})
