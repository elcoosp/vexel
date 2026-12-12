/**
 * M80 (milestones/M80.md) — the log-tail panel model (pure half).
 * "UI panel with pause/clear": the window application rules (bounded
 * rows, honest drop counters, pause semantics, clear-reset), and the
 * attach preview built from the logs.attach answer.
 */
import { describe, expect, it } from 'vitest'

import {
  LOG_TAIL_MAX_ROWS,
  applyTailWindow,
  clearTail,
  newLogTailState,
  planTailAttachPreview,
  toggleTailPause,
  type LogTailAnswer,
} from '../../src/features/log-tail.ts'

function windowAnswer(lines: string[], extra: Record<string, unknown> = {}): LogTailAnswer {
  return {
    ok: true,
    value: {
      ok: true,
      cursor: 100,
      records: lines.map((text, i) => ({ line: i + 1, level: 'info', text })),
      ...(extra as object),
    },
  }
}

describe('M80 applyTailWindow — bounded rows, honest counters, pause', () => {
  it('appends incoming windows and follows the latest response cursor', () => {
    let state = newLogTailState()
    state = applyTailWindow(state, windowAnswer(['a', 'b'], { cursor: 42 }))
    expect(state.cursor).toBe(42)
    state = applyTailWindow(state, windowAnswer(['c'], { cursor: 77 }))
    expect(state.records.map((r) => r.text)).toEqual(['a', 'b', 'c'])
    expect(state.cursor).toBe(77)
    expect(state.dropped).toBe(0)
  })

  it('caps the panel at LOG_TAIL_MAX_ROWS and counts the evictions', () => {
    let state = newLogTailState()
    const lines = Array.from({ length: LOG_TAIL_MAX_ROWS + 25 }, (_, i) => 'l' + String(i))
    state = applyTailWindow(state, windowAnswer(lines))
    expect(state.records.length).toBe(LOG_TAIL_MAX_ROWS)
    expect(state.records[0]?.text).toBe('l25')
    expect(state.dropped).toBe(25)
  })

  it('accumulates the redaction counters across windows', () => {
    let state = newLogTailState()
    state = applyTailWindow(state, windowAnswer(['a'], { secretRedactions: 1, piiRedactions: 2 }))
    state = applyTailWindow(state, windowAnswer(['b'], { secretRedactions: 3, piiRedactions: 4 }))
    expect(state.secretRedactions).toBe(4)
    expect(state.piiRedactions).toBe(6)
  })

  it('a paused panel ignores windows (the resume continues from the cursor)', () => {
    let state = toggleTailPause(applyTailWindow(newLogTailState(), windowAnswer(['a'])))
    expect(state.paused).toBe(true)
    const frozen = state
    state = applyTailWindow(state, windowAnswer(['b'], { cursor: 999 }))
    expect(state).toBe(frozen)
    expect(state.cursor).toBe(100)
    state = toggleTailPause(state)
    state = applyTailWindow(state, windowAnswer(['b'], { cursor: 999 }))
    expect(state.records.map((r) => r.text)).toEqual(['a', 'b'])
    expect(state.paused).toBe(false)
  })

  it('a failed answer records the message but never wipes the view', () => {
    let state = applyTailWindow(newLogTailState(), windowAnswer(['a']))
    state = applyTailWindow(state, { ok: false, error: { code: 'E_NOT_FOUND', message: 'gone' } })
    expect(state.records.map((r) => r.text)).toEqual(['a'])
    expect(state.lastError).toBe('gone')
    state = applyTailWindow(state, windowAnswer(['b']))
    expect(state.lastError).toBe('')
  })

  it('clear resets rows, counters and the cursor (the next poll re-reads fresh)', () => {
    let state = applyTailWindow(newLogTailState(), windowAnswer(['a'], { cursor: 42 }))
    state = applyTailWindow(state, windowAnswer(['b'], { secretRedactions: 1 }))
    state = clearTail(state)
    expect(state.records).toEqual([])
    expect(state.cursor).toBeNull()
    expect(state.secretRedactions).toBe(0)
    expect(state.dropped).toBe(0)
    // Clear keeps the paused chip (the user's pause intent survives).
    const paused = clearTail(toggleTailPause(state))
    expect(paused.paused).toBe(true)
  })
})

describe('M80 planTailAttachPreview — the snapshot attach decision', () => {
  it('builds the meter and summary from a good attach answer', () => {
    const res = {
      ok: true,
      value: {
        ok: true,
        payload: 'Log tail — 3 lines\n…',
        attachTokens: 120,
        budgetTokens: 4000,
        withinBudget: true,
        summary: {
          totalLines: 3,
          keptLines: 3,
          droppedOldest: 0,
          dedupedLines: 1,
          secretRedactions: 2,
          piiRedactions: 1,
        },
      },
    }
    const preview = planTailAttachPreview(res)
    expect(preview.attachable).toBe(true)
    expect(preview.meter.ratio).toBeCloseTo(0.03)
    expect(preview.summary.redactions).toBe(3)
    expect(preview.payload).toContain('Log tail')
  })

  it('refuses failed and empty answers with the message, not silently', () => {
    const denied = planTailAttachPreview({ ok: false, error: { code: 'E_DENIED' } })
    expect(denied.attachable).toBe(false)
    expect(denied.message).toBe('E_DENIED')
    const empty = planTailAttachPreview({ ok: true, value: { ok: false, error: 'E_EMPTY' } })
    expect(empty.attachable).toBe(false)
    expect(empty.message).toBe('E_EMPTY')
    expect(empty.payload).toBe('')
  })

  it('flags the honest over-budget verdict', () => {
    const res = {
      ok: true,
      value: {
        ok: true,
        payload: 'big',
        attachTokens: 9000,
        budgetTokens: 4000,
        withinBudget: false,
        summary: {
          totalLines: 5,
          keptLines: 1,
          droppedOldest: 4,
          dedupedLines: 0,
          secretRedactions: 0,
          piiRedactions: 0,
        },
      },
    }
    const preview = planTailAttachPreview(res)
    expect(preview.meter.withinBudget).toBe(false)
    expect(preview.summary.droppedOldest).toBe(4)
  })
})
