/**
 * M80 — the log-tail panel (DOM).
 * "UI panel with pause/clear." The panel renders the level-tagged rows,
 * the honest counters and the pause/clear controls; Attach re-composes
 * through the logs.attach answer and hands the payload to the sink once
 * per click; a paused panel stops fetching (the fetch stub counts calls).
 */
import { describe, expect, it, vi } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { mountLogTailPanel } from '../../src/features/log-tail-surface.ts'
import type { LogTailAnswer } from '../../src/features/log-tail.ts'

// The surface copy rides Lingui (the command-attach-surface pattern); the
// dom project has no boot path, so the inline en fallback activates here.
i18n.activate('en')

function windowAnswer(lines: string[], extra: Record<string, unknown> = {}): LogTailAnswer {
  return {
    ok: true,
    value: {
      ok: true,
      cursor: 500,
      records: lines.map((text, i) => ({
        line: i + 1,
        level: i === 1 ? 'error' : 'info',
        text,
      })),
      ...(extra as object),
    },
  }
}

function mountWith(stub: (cursor: number | null) => Promise<LogTailAnswer>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const attachCalls: string[] = []
  const notifyCalls: Array<{ kind: string; title: string }> = []
  const panel = mountLogTailPanel(host, {
    poll: stub,
    attach: async () => ({
      ok: true,
      value: {
        ok: true,
        payload: 'Log tail — 2 lines\n…',
        attachTokens: 90,
        budgetTokens: 4000,
        withinBudget: true,
        summary: {
          totalLines: 2,
          keptLines: 2,
          droppedOldest: 0,
          dedupedLines: 0,
          secretRedactions: 0,
          piiRedactions: 0,
        },
      },
    }),
    onAttach: (payload) => attachCalls.push(payload),
    notify: (n) => notifyCalls.push(n as { kind: string; title: string }),
  })
  return { host, panel, attachCalls, notifyCalls }
}

describe('M80 mountLogTailPanel', () => {
  it('renders rows with level tags and the summary counters', async () => {
    const { host, panel } = mountWith(async () =>
      windowAnswer(['boot ok', 'ERROR db down'], { secretRedactions: 1 })
    )
    await panel.refresh()
    const root = host.querySelector('[data-vexel-log-tail]') as HTMLElement
    expect(root).not.toBeNull()
    const rows = root.querySelectorAll('[data-vexel-tail-row]')
    expect(rows.length).toBe(2)
    expect(rows[1]?.getAttribute('data-vexel-tail-level')).toBe('error')
    const summary = root.querySelector('[data-vexel-tail-summary]') as HTMLElement
    expect(summary.textContent).toContain('2')
    expect(summary.textContent).toContain('secrets redacted')
    panel.destroy()
  })

  it('pause stops the fetch loop; resume continues from the carried cursor', async () => {
    const calls: Array<number | null> = []
    const { host, panel } = mountWith(async (cursor) => {
      calls.push(cursor)
      return windowAnswer(['a'], { cursor: 42 })
    })
    await panel.refresh()
    const pauseBtn = host.querySelector('[data-vexel-tail-pause-btn]') as HTMLButtonElement
    pauseBtn.click()
    await panel.refresh()
    expect(calls.length).toBe(1) // the paused refresh never fetched
    expect((pauseBtn.textContent ?? '').length).toBeGreaterThan(0) // Resume label
    pauseBtn.click()
    await panel.refresh()
    expect(calls.length).toBe(2)
    expect(calls[1]).toBe(42) // the resume continues from the carried cursor
    panel.destroy()
  })

  it('clear wipes the rows; the next refresh re-reads from the start', async () => {
    const calls: Array<number | null> = []
    const { host, panel } = mountWith(async (cursor) => {
      calls.push(cursor)
      return windowAnswer(['a'], { cursor: 42 })
    })
    await panel.refresh()
    ;(host.querySelector('[data-vexel-tail-clear-btn]') as HTMLButtonElement).click()
    expect(host.querySelectorAll('[data-vexel-tail-row]').length).toBe(0)
    await panel.refresh()
    expect(calls[1]).toBeNull() // cursor reset → fresh read
    panel.destroy()
  })

  it('attach re-composes and hands the payload to the sink once per click', async () => {
    const attachSpy = vi.fn()
    const { host, panel, attachCalls, notifyCalls } = mountWith(async () => windowAnswer(['a']))
    panel.setAttach({
      ok: true,
      value: {
        ok: true,
        payload: 'Log tail — 2 lines\n…',
        attachTokens: 90,
        budgetTokens: 4000,
        withinBudget: true,
        summary: {
          totalLines: 2,
          keptLines: 2,
          droppedOldest: 0,
          dedupedLines: 0,
          secretRedactions: 0,
          piiRedactions: 0,
        },
      },
    })
    expect(host.querySelector('[data-vexel-tail-meter]')).not.toBeNull()
    const attachBtn = host.querySelector('[data-vexel-tail-attach-btn]') as HTMLButtonElement
    attachBtn.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(attachCalls).toEqual(['Log tail — 2 lines\n…'])
    expect(notifyCalls.length).toBe(1)
    expect(attachSpy).not.toHaveBeenCalled()
    panel.destroy()
  })

  it('a failed attach verdict is honest: no payload moves, the message renders', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const attachCalls: string[] = []
    const panel = mountLogTailPanel(host, {
      fetch: async () => windowAnswer(['a']),
      attach: async () => ({ ok: true, value: { ok: false, error: 'E_EMPTY' } }),
      onAttach: (payload) => attachCalls.push(payload),
    })
    panel.setAttach({ ok: true, value: { ok: false, error: 'E_EMPTY' } })
    ;(host.querySelector('[data-vexel-tail-attach-btn]') as HTMLButtonElement).click()
    await Promise.resolve()
    await Promise.resolve()
    expect(attachCalls).toEqual([])
    expect(host.querySelector('[data-vexel-tail-meter]')).toBeNull()
    panel.destroy()
  })
})
