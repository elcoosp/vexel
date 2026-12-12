/**
 * M83 — the review changes panel (DOM).
 * "Per-hunk revert/accept; partial staging" + "Keyboard-first review
 * flow". The rows render per file with per-hunk Accept/Reject/Revert; the
 * accepted set stages; the suggestion line copies; j/k/a/r drive the
 * keyboard flow on the panel.
 */
import { describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { mountReviewChangesPanel } from '../../src/features/review-changes-surface.ts'
import type { ReviewDiffAnswer } from '../../src/features/review-changes.ts'

i18n.activate('en')

const DIFF: ReviewDiffAnswer = {
  ok: true,
  value: {
    ok: true,
    id: 'ck-1',
    diffText: [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1111111..2222222 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,3 @@',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '@@ -9 +9 @@',
      '-nine',
      '+NINE',
    ].join('\n'),
    truncated: false,
  },
}

function host(): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

describe('M83 review panel — hunk rows and decisions', () => {
  it('renders per-file hunk rows with accept/reject/revert controls', async () => {
    const root = host()
    const reverts: string[] = []
    const panel = mountReviewChangesPanel(root, {
      fetchDiff: async () => DIFF,
      revertHunk: async (path) => {
        reverts.push(path)
        return { ok: true }
      },
      stage: async () => ({ ok: true }),
      suggestion: () => null,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const hunks = [...root.querySelectorAll('[data-vexel-review-hunk]')]
    expect(hunks.length).toBe(2)
    expect(root.querySelectorAll('[data-vexel-review-file]').length).toBe(1)
    expect(root.querySelector('[data-vexel-review-status]')?.textContent).toContain('1')
    ;(hunks[0]!.querySelector('[data-vexel-review-accept-btn]') as HTMLButtonElement).click()
    const acceptBtn = root.querySelectorAll(
      '[data-vexel-review-accept-btn]'
    )[0] as HTMLButtonElement
    expect(acceptBtn.textContent).toContain('Accepted')
    const revertBtn = hunks[1]?.querySelector('[data-vexel-review-revert-btn]') as HTMLButtonElement
    revertBtn.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reverts).toEqual(['src/app.ts'])
    panel.destroy()
  })

  it('stages the accepted set through review.stage', async () => {
    const root = host()
    const staged: Array<{ path: string; hunkIndexes: number[] }>[] = []
    const panel = mountReviewChangesPanel(root, {
      fetchDiff: async () => DIFF,
      revertHunk: async () => ({ ok: true }),
      stage: async (accepted) => {
        staged.push(accepted)
        return { ok: true }
      },
      suggestion: () => null,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const hunks = [...root.querySelectorAll('[data-vexel-review-hunk]')]
    ;(hunks[0]!.querySelector('[data-vexel-review-accept-btn]') as HTMLButtonElement).click()
    ;(root.querySelector('[data-vexel-review-stage-btn]') as HTMLButtonElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(staged.length).toBe(1)
    expect(staged[0]).toEqual([{ path: 'src/app.ts', hunkIndexes: [0] }])
    panel.destroy()
  })

  it('copies the conventional commit suggestion', async () => {
    const root = host()
    const copied: string[] = []
    const panel = mountReviewChangesPanel(root, {
      fetchDiff: async () => DIFF,
      revertHunk: async () => ({ ok: true }),
      stage: async () => ({ ok: true }),
      suggestion: () => ({
        type: 'fix',
        scope: 'src',
        subject: 'update 1 file in src',
        message: 'fix(src): update 1 file in src',
      }),
      onCopyMessage: (m) => copied.push(m),
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    ;(root.querySelector('[data-vexel-review-copy-btn]') as HTMLButtonElement).click()
    expect(copied).toEqual(['fix(src): update 1 file in src'])
    panel.destroy()
  })

  it('j/k/a/r drive the keyboard-first selection (selected row highlighted)', async () => {
    const root = host()
    const panel = mountReviewChangesPanel(root, {
      fetchDiff: async () => DIFF,
      revertHunk: async () => ({ ok: true }),
      stage: async () => ({ ok: true }),
      suggestion: () => null,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const box = root.querySelector('[data-vexel-review-rows]') as HTMLElement
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    expect(root.querySelector('[data-vexel-review-selected]')).not.toBeNull()
    expect(root.querySelectorAll('[data-vexel-review-accept-btn]')[0]?.textContent).toContain(
      'Accepted'
    )
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    panel.destroy()
  })
})
