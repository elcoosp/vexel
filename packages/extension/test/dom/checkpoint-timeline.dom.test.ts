/**
 * M81 — the checkpoint timeline (DOM).
 * "Timeline UI with diff and restore (full or per-file)." The rows render
 * with labels/badges/counts; the first Restore click shows the diff
 * preview (dryRun plan + per-file restore buttons); the second click on
 * Confirm restore executes; Prune and Checkpoint now ride the same panel.
 */
import { describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { mountCheckpointTimelinePanel } from '../../src/features/checkpoint-timeline-surface.ts'
import type {
  CheckpointListAnswer,
  CheckpointRestoreAnswer,
} from '../../src/features/checkpoint-timeline.ts'

i18n.activate('en')

const LIST: CheckpointListAnswer = {
  ok: true,
  value: {
    ok: true,
    count: 2,
    entries: [
      { id: 'c2', ts: 1772359200000, files: 3, bytes: 300, label: 'manual' },
      { id: 'c1', ts: 1772359100000, files: 2, bytes: 200, auto: true, pinned: true },
    ],
  },
}

function restoreAnswer(mode: 'full' | 'files', executed: boolean): CheckpointRestoreAnswer {
  return {
    ok: true,
    value: {
      ok: true,
      plan: {
        id: 'c2',
        mode,
        totalBytes: 300,
        files: [
          { relPath: 'a.txt', bytes: 100 },
          { relPath: 'src/b.ts', bytes: 200 },
        ],
        requested: mode === 'files' ? ['a.txt'] : [],
      },
      restored: executed ? (mode === 'files' ? 1 : 2) : 0,
      bytes: executed ? 300 : 0,
      leftInPlace: ['c-later.txt'],
    },
  }
}

function mountWith(
  restoreImpl: (id: string, paths: string[] | null) => Promise<CheckpointRestoreAnswer>
) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const notifications: string[] = []
  const panel = mountCheckpointTimelinePanel(host, {
    fetchList: async () => LIST,
    restore: restoreImpl,
    snapshot: async () => ({ ok: true }),
    prune: async () => ({ ok: true }),
    notify: (n) => notifications.push((n as { title: string }).title),
  })
  return { host, panel, notifications }
}

describe('M81 mountCheckpointTimelinePanel', () => {
  it('renders the timeline rows with labels, badges and counts', async () => {
    const { host, panel } = mountWith(async () => restoreAnswer('full', false))
    await panel.refresh()
    const rows = host.querySelectorAll('[data-vexel-ck-row]')
    expect(rows.length).toBe(2)
    expect(rows[0]?.getAttribute('data-vexel-ck-id')).toBe('c2')
    expect(rows[0]?.textContent).toContain('manual')
    expect(rows[0]?.textContent).toContain('3')
    expect(rows[1]?.textContent).toContain('auto')
    expect(rows[1]?.textContent).toContain('pinned')
    panel.destroy()
  })

  it('the restore flow: preview first, confirm second, execute', async () => {
    const calls: Array<{ id: string; paths: string[] | null }> = []
    const { host, panel, notifications } = mountWith(async (id, paths) => {
      calls.push({ id, paths })
      return restoreAnswer(paths === null ? 'full' : 'files', calls.length >= 2)
    })
    await panel.refresh()
    const firstRowRestore = host.querySelector(
      '[data-vexel-ck-row] [data-vexel-ck-restore-btn]'
    ) as HTMLButtonElement
    firstRowRestore.click()
    await Promise.resolve()
    await Promise.resolve()
    // First click = the dryRun preview (the diff), NOT the execution.
    expect(calls.length).toBe(1)
    expect(calls[0]?.paths).toBeNull()
    expect(host.querySelector('[data-vexel-ck-preview-head]')).not.toBeNull()
    expect(host.querySelectorAll('[data-vexel-ck-file-row]').length).toBe(2)
    // The armed button flips to the confirm label.
    const armedBtn = host.querySelector(
      '[data-vexel-ck-row] [data-vexel-ck-restore-btn]'
    ) as HTMLButtonElement
    expect(armedBtn.textContent).not.toBe('Restore')
    // Second click executes the full restore.
    armedBtn.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.length).toBe(2)
    expect(calls[1]?.paths).toBeNull()
    expect(notifications).toContain('Checkpoint restored')
    panel.destroy()
  })

  it('per-file restore buttons restore exactly one path', async () => {
    const calls: Array<{ id: string; paths: string[] | null }> = []
    const { host, panel } = mountWith(async (id, paths) => {
      calls.push({ id, paths })
      return restoreAnswer(paths === null ? 'full' : 'files', true)
    })
    await panel.refresh()
    ;(
      host.querySelector('[data-vexel-ck-row] [data-vexel-ck-restore-btn]') as HTMLButtonElement
    ).click()
    await Promise.resolve()
    await Promise.resolve()
    const fileBtns = host.querySelectorAll('[data-vexel-ck-file-restore-btn]')
    expect(fileBtns.length).toBe(2)
    ;(fileBtns[0] as HTMLButtonElement).click()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls[calls.length - 1]).toEqual({ id: 'c2', paths: ['a.txt'] })
    panel.destroy()
  })

  it('Checkpoint now and Prune call their seams and refresh', async () => {
    let snapshots = 0
    let prunes = 0
    const host = document.createElement('div')
    document.body.appendChild(host)
    const notifications: string[] = []
    const panel = mountCheckpointTimelinePanel(host, {
      fetchList: async () => LIST,
      restore: async () => restoreAnswer('full', false),
      snapshot: async () => {
        snapshots += 1
        return { ok: true }
      },
      prune: async () => {
        prunes += 1
        return { ok: true }
      },
      notify: (n) => notifications.push((n as { title: string }).title),
    })
    await panel.refresh()
    ;(host.querySelector('[data-vexel-ck-now-btn]') as HTMLButtonElement).click()
    await Promise.resolve()
    await Promise.resolve()
    expect(snapshots).toBe(1)
    expect(notifications).toContain('Checkpoint created')
    ;(host.querySelector('[data-vexel-ck-prune-btn]') as HTMLButtonElement).click()
    await Promise.resolve()
    await Promise.resolve()
    expect(prunes).toBe(1)
    expect(notifications).toContain('Checkpoints pruned')
    panel.destroy()
  })
})
