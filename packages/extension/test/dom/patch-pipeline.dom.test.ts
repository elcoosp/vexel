/**
 * M82 — the patch pipeline panel (DOM).
 * "Step-level streaming UI and timing" + "on failure offer revert, keep,
 * or send failure to composer". The panel renders the per-step timing
 * table from the run answer, the run status line with applied/reverted
 * counts, and the failure box whose Attach button hands the one-click
 * context to the composer; the empty-patch run is refused client-side.
 */
import { describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { mountPatchPipelinePanel } from '../../src/features/patch-pipeline-surface.ts'
import type { PipelineRunAnswer, PipelineRunRequest } from '../../src/features/patch-pipeline.ts'

i18n.activate('en')

const RUN_OK: PipelineRunAnswer = {
  ok: true,
  value: {
    ok: true,
    id: 'run-1',
    ws: 'ws-test',
    pipeline: 'default',
    status: 'completed',
    steps: [
      { kind: 'apply', name: 'apply', status: 'ok', durationMs: 12, detail: '1 file(s) applied' },
      { kind: 'verify', name: "verify 'test'", status: 'ok', durationMs: 340, detail: 'exit 0' },
    ],
    applied: [{ relPath: 'a.txt', journalId: 'j1', bytes: 34, created: false }],
    reverted: [],
    failure: null,
    unknownCommands: [],
  },
}

const RUN_REVERTED: PipelineRunAnswer = {
  ok: true,
  value: {
    ok: false,
    id: 'run-2',
    ws: 'ws-test',
    pipeline: 'default',
    status: 'reverted',
    steps: [
      { kind: 'apply', name: 'apply', status: 'ok', durationMs: 10 },
      {
        kind: 'verify',
        name: "verify 'test'",
        status: 'failed',
        durationMs: 220,
        detail: 'exit 1',
      },
    ],
    applied: [{ relPath: 'a.txt', journalId: 'j1', bytes: 34, created: false }],
    reverted: [{ relPath: 'a.txt', op: 'restore', bytes: 34 }],
    failure: {
      pipeline: 'default',
      step: "verify 'test'",
      kind: 'verify',
      reason: 'command exited 1',
      command: 'test',
      exitCode: 1,
      stderrTail: 'boom: assertion failed',
      attachText: "Fix this — pipeline `default` failed at verify 'test'\n~~~\nboom\n~~~",
    },
    unknownCommands: [],
  },
}

function host(): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

describe('M82 patch pipeline panel — step timing table', () => {
  it('renders the step rows with status badges and per-step timings', async () => {
    const root = host()
    const requests: PipelineRunRequest[] = []
    const panel = mountPatchPipelinePanel(root, {
      run: async (req) => {
        requests.push(req)
        return RUN_OK
      },
    })
    const editor = root.querySelector('[data-vexel-pp-patch]') as HTMLTextAreaElement
    editor.value = '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,2 @@\n a\n+b\n'
    const runBtn = root.querySelector('[data-vexel-pp-run-btn]') as HTMLButtonElement
    runBtn.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The request assembled through the pure model (confirm rides it).
    expect(requests.length).toBe(1)
    expect(requests[0]?.confirm).toBe(true)
    expect(requests[0]?.preset).toBe('default')
    const rows = [...root.querySelectorAll('[data-vexel-pp-step-row]')]
    expect(rows.length).toBe(2)
    expect(rows[0]?.textContent).toContain('apply')
    expect(rows[0]?.textContent).toContain('12 ms')
    expect(root.querySelector('[data-vexel-pp-step-status="ok"]')).not.toBeNull()
    const status = root.querySelector('[data-vexel-pp-status]') as HTMLElement
    expect(status.textContent).toContain('completed')
    expect(status.textContent).toContain('1 applied')
    panel.destroy()
  })

  it('opens the failure box with a working one-click attach button', async () => {
    const root = host()
    const attached: string[] = []
    const panel = mountPatchPipelinePanel(root, {
      run: async () => RUN_REVERTED,
      onAttachFailure: (text) => attached.push(text),
    })
    const editor = root.querySelector('[data-vexel-pp-patch]') as HTMLTextAreaElement
    editor.value = '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,2 @@\n a\n+b\n'
    ;(root.querySelector('[data-vexel-pp-run-btn]') as HTMLButtonElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const failure = root.querySelector('[data-vexel-pp-failure]') as HTMLElement
    expect(failure.style.display).not.toBe('none')
    expect(failure.textContent).toContain("verify 'test'")
    const status = root.querySelector('[data-vexel-pp-status]') as HTMLElement
    expect(status.textContent).toContain('reverted')
    expect(status.textContent).toContain('1 reverted')
    const attachBtn = root.querySelector('[data-vexel-pp-attach-btn]') as HTMLButtonElement
    attachBtn.click()
    expect(attached.length).toBe(1)
    expect(attached[0]).toContain('~~~')
    panel.destroy()
  })

  it('refuses an empty patch client-side (no wire call)', async () => {
    const root = host()
    let calls = 0
    const panel = mountPatchPipelinePanel(root, {
      run: async () => {
        calls += 1
        return RUN_OK
      },
    })
    ;(root.querySelector('[data-vexel-pp-run-btn]') as HTMLButtonElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(0)
    const status = root.querySelector('[data-vexel-pp-status]') as HTMLElement
    expect(status.textContent).not.toBe('')
    panel.destroy()
  })

  it('Ctrl+Enter runs from the editor (the keyboard-first gesture)', async () => {
    const root = host()
    let calls = 0
    const panel = mountPatchPipelinePanel(root, {
      run: async () => {
        calls += 1
        return RUN_OK
      },
    })
    const editor = root.querySelector('[data-vexel-pp-patch]') as HTMLTextAreaElement
    editor.value = '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,2 @@\n a\n+b\n'
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(1)
    panel.destroy()
  })
})
