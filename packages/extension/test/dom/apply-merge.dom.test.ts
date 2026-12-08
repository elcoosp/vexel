import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initCodeSave } from '../../src/features/code-save'
import { clearRecentFilesStorage, saveRecentFiles } from '../../src/features/palette-files'

/**
 * M54 (milestones/M54.md) DOM flows, pinned to the acceptance criteria:
 *   "Inference top-1 accuracy ≥ 85% on the labeled set" — the ranked
 *   @vexel/core engine now feeds the drawer (workspace recents participate).
 *   "Merge conflicts never lose either side" — a clean three-way merge is
 *   previewed and applied through the M17 plan/confirm pipeline.
 *   "No overwrite without diff and confirmation" — the merged content is
 *   only written after the merged-vs-disk diff is on screen and the user
 *   clicks Apply merged.
 */
let disposeCodeSave: (() => void) | null = null
function initSave(toastFn: (message: string) => void): void {
  disposeCodeSave?.()
  disposeCodeSave = initCodeSave(toastFn)
}

function triggerVx(host: Element | null | undefined): HTMLElement | null {
  return (host?.shadowRoot?.querySelector('vx-button') as HTMLElement) ?? null
}
function clickVx(el: HTMLElement | null | undefined): void {
  el?.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
}
function drawerInput(): HTMLInputElement | null {
  const drawers = document.querySelectorAll('vx-popover')
  const drawer = drawers.item(drawers.length - 1)
  const vx = drawer?.querySelector('vx-input') as unknown as
    | { input?: HTMLInputElement }
    | undefined
  return vx?.input ?? null
}
function vxButtonByText(text: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll('vx-button')).find((b) => b.textContent === text) ?? null
  )
}

const BASE_FILE = 'export function target() {\n  return 1\n}\n'
const DISK_FILE = BASE_FILE + '\nexport function other() {\n  return 2\n}\n'
const NEW_BLOCK = 'export function target() {\n  return 111\n}\n'

describe('code-save.ts M54 — ranked inference & three-way merge (linkedom)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    clearRecentFilesStorage()
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn((msg: { type: string }, cb?: (res: unknown) => void) => {
          if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
          else if (msg.type === 'WRITE_FILE') cb?.({ ok: true, data: { ok: true, bytes: 42 } })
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

  it('ranks the workspace recents file whose name matches the block symbol (M54 ranking)', () => {
    // PRIV-02: recents ride the chrome.storage-backed mirror, never page storage.
    saveRecentFiles([{ name: 'formatDate.ts', relPath: 'src/lib/formatDate.ts', isDir: false }])
    document.body.innerHTML = `
      <div data-hveid="card-rank">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">export function formatDate(d: Date): string {
  return d.toISOString()
}</code></pre>
      </div>
    `
    initSave(() => {})
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
        clickVx(triggerVx(host))
        // No header comment, no nearby path — the workspace-symbol ranker
        // (block defines formatDate, a recent file is named formatDate.ts)
        // beats the language default.
        expect(drawerInput()?.value).toBe('src/lib/formatDate.ts')
        resolve()
      }, 20)
    })
  })

  it('offers the three-way merge on overwrite, previews it, and applies through M17 confirm', async () => {
    const sent: Array<{ type: string; relPath?: string; content?: string; planId?: string }> = []
    const written: string[] = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn(
          (
            msg: { type: string; relPath?: string; content?: string; planId?: string },
            cb?: (res: unknown) => void
          ) => {
            sent.push({
              type: msg.type,
              relPath: msg.relPath,
              content: msg.content,
              planId: msg.planId,
            })
            if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
            else if (msg.type === 'FETCH_FILE_CONTENT')
              cb?.({
                ok: true,
                data: { relPath: msg.relPath ?? '', name: 'app.ts', content: DISK_FILE },
              })
            else if (msg.type === 'WRITE_FILE') {
              written.push(msg.content ?? '')
              if (msg.content === BASE_FILE) {
                // 1. The base create succeeds outright (M17: allows creates).
                cb?.({ ok: true, data: { ok: true, bytes: msg.content.length, journalId: 'j0' } })
              } else if (msg.content === NEW_BLOCK) {
                cb?.({
                  ok: true,
                  data: {
                    status: 'needs-confirm',
                    planId: 'plan-m54-1',
                    relPath: 'src/app.ts',
                    mode: 'overwrite',
                    diff: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-  return 1\n+  return 111',
                  },
                })
              } else {
                // The merged content lands as a second needs-confirm plan.
                cb?.({
                  ok: true,
                  data: { status: 'needs-confirm', planId: 'plan-m54-2', relPath: 'src/app.ts' },
                })
              }
            } else if (msg.type === 'CONFIRM_WRITE')
              cb?.({
                ok: true,
                data: { ok: true, bytes: (msg.planId ?? '').length, journalId: 'j-m54' },
              })
          }
        ),
      },
      storage: {
        local: {
          get: (keys: string | string[], cb: (items: Record<string, unknown>) => void) => cb({}),
          set: (obj: Record<string, unknown>, cb?: () => void) => cb?.(),
          remove: (keys: string | string[], cb?: () => void) => cb?.(),
        },
      },
    }
    document.body.innerHTML = `
      <div data-hveid="card-base">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">${BASE_FILE}</code></pre>
      </div>
      <div data-hveid="card-new">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">${NEW_BLOCK}</code></pre>
      </div>
    `
    const toasts: string[] = []
    initSave((input) => toasts.push(input.title))

    // 1. Vexel writes the base file (create) — the session merge base.
    const codes = document.querySelectorAll('code')
    codes.item(0)?.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host1 = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host1))
    const input1 = drawerInput()
    input1!.value = 'src/app.ts'
    input1!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))
    expect(toasts.some((t) => t.includes('Saved src/app.ts'))).toBe(true)

    // 2. The AI block updates the same path; the disk has diverged (other()).
    codes.item(1)?.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const hosts = document.querySelectorAll<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(hosts.item(1)))
    const input2 = drawerInput()
    input2!.value = 'src/app.ts'
    input2!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 40))
    expect(sent.some((m) => m.type === 'FETCH_FILE_CONTENT')).toBe(true)

    // 3. The clean merge is offered between Overwrite and Keep.
    const mergeBtn = vxButtonByText('Merge')
    expect(mergeBtn).toBeTruthy()
    expect(sent.some((m) => m.type === 'CONFIRM_WRITE')).toBe(false)
    clickVx(mergeBtn)
    // First click previews the merged-vs-disk diff — nothing written yet
    // (the two writes so far: the base create + the needs-confirm probe).
    expect(written).toHaveLength(2)
    expect(written[1]).toBe(NEW_BLOCK)
    const text = document.body.textContent || ''
    expect(text).toContain('Apply merged')
    expect(text).toContain('+  return 111')
    expect(text).toContain('export function other()')

    // 4. Second click applies: write → needs-confirm plan → confirm (M17).
    clickVx(vxButtonByText('Apply merged'))
    await new Promise((r) => setTimeout(r, 40))
    expect(written).toHaveLength(3)
    // The merged content keeps BOTH the block edit and the disk-side file.
    expect(written[2]).toContain('  return 111')
    expect(written[2]).toContain('export function other()')
    const confirmMsg = sent.find((m) => m.type === 'CONFIRM_WRITE')
    expect(confirmMsg?.planId).toBe('plan-m54-2')
    expect(toasts.some((t) => t.includes('Merged into src/app.ts'))).toBe(true)
    expect(vxButtonByText('Saved ✓')).toBeTruthy()
  })
})
