import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initCodeSave } from '../../src/features/code-save'

/**
 * M55 (milestones/M55.md) DOM flow, pinned to the acceptance criteria:
 *   "Hunk review UI with accept/reject and conflict display" — a patch
 *   block renders per-hunk checkboxes inside the save drawer.
 *   "Dry-run matches real apply" — the preview rows and the written bytes
 *   come from the same pure engine call.
 *   "Rejected hunks written to `.rej`-style report" — failed hunks render
 *   the .rej report next to the applied result.
 * Every write rides the M17 pipeline (fs.write → needs-confirm →
 * fs.writeConfirm), so "No overwrite without diff and confirmation" holds.
 */
function triggerVx(host: Element | null | undefined): HTMLElement | null {
  return (host?.shadowRoot?.querySelector('vx-button') as HTMLElement) ?? null
}
function clickVx(el: HTMLElement | null | undefined): void {
  el?.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
}
function vxButtonByText(text: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll('vx-button')).find((b) => b.textContent === text) ?? null
  )
}

const DISK_FILE = "export const host = 'a'\nexport const port = 80\n\nexport const debug = true\n"

let disposeCodeSave: (() => void) | null = null
function initSave(toastFn: (message: string) => void): void {
  disposeCodeSave?.()
  disposeCodeSave = initCodeSave(toastFn)
}
const PATCH_TEXT = [
  '--- a/src/config.ts',
  '+++ b/src/config.ts',
  '@@ -1,2 +1,2 @@',
  " export const host = 'a'",
  '-export const port = 80',
  '+export const port = 8080',
  '@@ -4 +4 @@',
  '-export const debug = true',
  '+export const debug = false',
].join('\n')

describe('code-save.ts M55 — patch hunk review in the drawer (linkedom)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn((msg: { type: string }, cb?: (res: unknown) => void) => {
          if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
          else if (msg.type === 'FETCH_FILE_CONTENT')
            cb?.({
              ok: true,
              data: { relPath: msg.relPath ?? '', name: 'config.ts', content: DISK_FILE },
            })
          else if (msg.type === 'WRITE_FILE')
            cb?.({
              ok: true,
              data: { status: 'needs-confirm', planId: 'plan-m55-1', relPath: 'src/config.ts' },
            })
          else if (msg.type === 'CONFIRM_WRITE')
            cb?.({ ok: true, data: { ok: true, bytes: 64, journalId: 'j-m55' } })
        }),
      },
      storage: {
        local: {
          get: (keys: string | string[], cb: (items: Record<string, unknown>) => void) => cb({}),
          set: (obj: Record<string, unknown>, cb?: () => void) => cb?.(),
          remove: (keys: string | string[], cb?: () => void) => cb?.(),
        },
      },
    }
  })

  it('renders hunk checkboxes, applies only accepted hunks through the M17 pipeline', async () => {
    const sent: Array<{ type: string; content?: string; planId?: string }> = []
    const runtime = (globalThis as Record<string, unknown>).chrome as {
      runtime: { sendMessage: (msg: Record<string, unknown>, cb?: (res: unknown) => void) => void }
    }
    runtime.runtime.sendMessage = vi.fn(
      (msg: { type: string; content?: string; planId?: string }, cb?: (res: unknown) => void) => {
        sent.push({ type: msg.type, content: msg.content, planId: msg.planId })
        if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
        else if (msg.type === 'FETCH_FILE_CONTENT')
          cb?.({
            ok: true,
            data: { relPath: 'src/config.ts', name: 'config.ts', content: DISK_FILE },
          })
        else if (msg.type === 'WRITE_FILE')
          cb?.({
            ok: true,
            data: { status: 'needs-confirm', planId: 'plan-m55-1', relPath: 'src/config.ts' },
          })
        else if (msg.type === 'CONFIRM_WRITE')
          cb?.({ ok: true, data: { ok: true, bytes: 64, journalId: 'j-m55' } })
      }
    )
    document.body.innerHTML = `
      <div data-hveid="card-patch">
        <div class="a2TNg">diff</div>
        <pre><code class="language-diff">${PATCH_TEXT}</code></pre>
      </div>
    `
    initSave(() => {})
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))

    // The drawer offers the patch affordance for a patch-shaped block.
    const patchBtn = vxButtonByText('Apply patch')
    expect(patchBtn).toBeTruthy()
    clickVx(patchBtn)
    await new Promise((r) => setTimeout(r, 40))
    const panel = document.querySelector('[data-vexel-patch-panel]')
    expect(panel).toBeTruthy()

    // Two hunks, both default-accepted with their confidence badges.
    const checkboxes = Array.from(panel!.querySelectorAll('input[type="checkbox"]'))
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes.every((c) => c.checked)).toBe(true)
    expect(panel!.textContent).toContain('100%')
    expect(panel!.textContent).toContain('src/config.ts')

    // Reject the second hunk, then apply.
    checkboxes[1]!.checked = false
    clickVx(vxButtonByText('Apply'))
    await new Promise((r) => setTimeout(r, 40))
    const writeMsg = sent.find((m) => m.type === 'WRITE_FILE')
    expect(writeMsg?.content).toBeTruthy()
    expect(writeMsg?.content).toContain('export const port = 8080')
    // The rejected hunk never landed.
    expect(writeMsg?.content).toContain('export const debug = true')
    const confirmMsg = sent.find((m) => m.type === 'CONFIRM_WRITE')
    expect(confirmMsg?.planId).toBe('plan-m55-1')
    expect(vxButtonByText('Saved ✓')).toBeTruthy()
  })

  it('shows the .rej report for hunks with no matching context', async () => {
    document.body.innerHTML = `
      <div data-hveid="card-patch-rej">
        <div class="a2TNg">diff</div>
        <pre><code class="language-diff">--- a/src/config.ts
+++ b/src/config.ts
@@ -2 +2 @@
-this hunk does not exist on disk
+replaced</code></pre>
      </div>
    `
    initSave(() => {})
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))
    clickVx(vxButtonByText('Apply patch'))
    await new Promise((r) => setTimeout(r, 40))
    const panel = document.querySelector('[data-vexel-patch-panel]')
    expect(panel).toBeTruthy()
    // Conflict display: the hunk is disabled and flagged.
    const checkbox = panel!.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(checkbox.disabled).toBe(true)
    expect(checkbox.checked).toBe(false)
    expect(panel!.textContent).toContain('No matching context for this hunk')
    expect(panel!.textContent).toContain('0%')
  })
})
