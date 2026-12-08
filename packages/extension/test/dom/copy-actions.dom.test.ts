/**
 * M62 (milestones/M62.md) — the copy actions DOM shell over linkedom.
 *
 * Scope tasks pinned here: "Action menu per turn from the rail and hover
 * affordance" (the role="menu" surface) and "Size notification and
 * large-copy handling via Clipboard API fallbacks" (the write seam's
 * fallback chain and the outcome notices). The acceptance criteria the
 * pure seams pin live in copy-model.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildTurnCopyMenu,
  notifyCopyOutcome,
  turnCopyActions,
  writeClipboard,
} from '../../src/features/copy-actions'
import type { NotifyFn } from '../../src/features/notify-queue'

const notices: Array<{ title: string; kind: string }> = []
const notify: NotifyFn = (input) => {
  notices.push({ title: input.title, kind: input.kind })
  return {
    id: notices.length,
    update: () => undefined,
    complete: () => undefined,
    fail: () => undefined,
    dismiss: () => undefined,
  }
}

beforeEach(() => {
  notices.length = 0
  document.body.replaceChildren()
})
afterEach(() => {
  document.body.replaceChildren()
})

describe('M62 — clipboard fallback chain', () => {
  it('writes through the async Clipboard API when available', async () => {
    const written: string[] = []
    const outcome = await writeClipboard('alpha', {
      writeAsync: async (text) => {
        written.push(text)
      },
    })
    expect(outcome).toEqual({ ok: true, strategy: 'async-clipboard', large: false })
    expect(written).toEqual(['alpha'])
  })

  it('falls back to execCommand when the async write rejects', async () => {
    const fallback = vi.fn(() => true)
    const outcome = await writeClipboard('beta', {
      writeAsync: async () => {
        throw new Error('blocked')
      },
      execCommand: fallback,
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.strategy).toBe('exec-command-fallback')
    expect(fallback).toHaveBeenCalledWith('beta')
  })

  it('reports unavailable honestly when both paths are missing', async () => {
    const outcome = await writeClipboard('gamma', {})
    expect(outcome).toEqual({ ok: false, strategy: 'unavailable', large: false })
    notifyCopyOutcome(notify, outcome, 10)
    expect(notices[0]?.kind).toBe('error')
    expect(notices[0]?.title).toBe('Clipboard write blocked')
  })

  it('size-notifies: KB on success, the large flag on huge copies', async () => {
    await writeClipboard('ok', { writeAsync: async () => undefined })
    notifyCopyOutcome(notify, { ok: true, strategy: 'async-clipboard', large: false }, 1250)
    expect(notices[0]?.title).toBe('Copied to clipboard (1.3 KB)')
    notifyCopyOutcome(notify, { ok: true, strategy: 'async-clipboard', large: true }, 450000)
    expect(notices[1]?.kind).toBe('info')
    expect(notices[1]?.title).toContain('large copy')
  })
})

describe('M62 — the per-turn copy menu', () => {
  it('renders role=menu with one menuitem per action; click runs and closes', () => {
    const runs: string[] = []
    const menu = buildTurnCopyMenu([
      { id: 'copy-turn', label: 'Copy turn', run: () => runs.push('turn') },
      { id: 'copy-context', label: 'Copy as context', run: () => runs.push('context') },
    ])
    expect(menu.getAttribute('role')).toBe('menu')
    const items = menu.querySelectorAll('[role="menuitem"]')
    expect(items.length).toBe(2)
    items[0]!.dispatchEvent(new Event('click', { bubbles: true }))
    expect(runs).toEqual(['turn'])
    expect(document.body.contains(menu)).toBe(false)
  })

  it('Escape closes; the Arrow keys walk the items (focus moves)', () => {
    const menu = buildTurnCopyMenu([
      { id: 'copy-turn', label: 'Copy turn', run: () => undefined },
      { id: 'copy-answer', label: 'Copy answer', run: () => undefined },
      { id: 'copy-prompt', label: 'Copy prompt', run: () => undefined },
    ])
    document.body.appendChild(menu)
    const items = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    // linkedom does not track activeElement — observe the focus() calls.
    const down = vi.spyOn(items[1]!, 'focus')
    items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(down).toHaveBeenCalledTimes(1)
    const up = vi.spyOn(items[0]!, 'focus')
    items[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(up).toHaveBeenCalledTimes(1)
    items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.body.contains(menu)).toBe(false)
  })
})

describe('M62 — the turn action assembly', () => {
  it('binds one handler per decision-table row; code entries copy the exact block', () => {
    const written: string[] = []
    const deps = { notify, writeAsync: async (text: string) => void written.push(text) }
    const full = turnCopyActions(
      {
        ordinal: 3,
        detached: false,
        prompt: 'the question',
        blocks: [
          { kind: 'text', text: 'the answer' },
          { kind: 'code', text: 'const x = 1', language: 'ts' },
        ],
      },
      deps
    )
    expect(full.map((a) => a.id)).toEqual([
      'copy-turn',
      'copy-answer',
      'copy-prompt',
      'copy-code',
      'copy-context',
    ])
    full[3]!.run()
    expect(written).toEqual(['const x = 1'])
  })

  it('a content-less turn offers nothing (no affordance)', () => {
    const actions = turnCopyActions(
      { ordinal: 0, detached: false, prompt: '', blocks: [{ kind: 'text', text: '' }] },
      { notify }
    )
    expect(actions).toEqual([])
  })

  it('the context action wraps through the M47 block before writing', async () => {
    const written: string[] = []
    const deps = { notify, writeAsync: async (text: string) => void written.push(text) }
    const actions = turnCopyActions(
      { ordinal: 5, detached: false, prompt: 'q', blocks: [{ kind: 'text', text: 'a' }] },
      deps
    )
    const context = actions.find((a) => a.id === 'copy-context')
    context!.run()
    expect(written[0]).toContain('#### File: vexel-turn-0005.md')
  })
})
