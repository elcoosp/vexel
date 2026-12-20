import { beforeEach, describe, expect, it, vi } from 'vitest'
import { scanAndRepairCodeBlocks } from '../../src/features/code-repair'
import { initCodeSave } from '../../src/features/code-save'

/**
 * Each initCodeSave() stacks document-level hover listeners; a later test's
 * card would otherwise be mounted by an EARLIER init's closure (its toast
 * callback, its chrome-era fixtures). Disposing the previous init before
 * mounting keeps every test inside its own closure.
 */
let disposeCodeSave: (() => void) | null = null
function initSave(toastFn: (message: string) => void): void {
  disposeCodeSave?.()
  disposeCodeSave = initCodeSave(toastFn)
}
import { clearRecentFilesStorage, saveRecentFiles } from '../../src/features/palette-files'

/**
 * M30: the drawer's controls are the shared primitives — reach the native
 * button/input inside them (the pinned M17 semantics ride the same flows).
 * Clicks are dispatched HOST-side: linkedom does not propagate composed
 * clicks from a shadow-internal button to host listeners (real browsers
 * do), so host-side dispatch keeps the surface handlers realm-proof.
 */
function triggerVx(host: Element | null | undefined): HTMLElement | null {
  return (host?.shadowRoot?.querySelector('vx-button') as HTMLElement) ?? null
}
function clickVx(el: HTMLElement | null | undefined): void {
  // Plain Event: linkedom has no MouseEvent constructor, and the listener
  // sits on the dispatch target itself (no bubbling required).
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

describe('code-save.ts DOM drawer, path inference & disk write (linkedom)', () => {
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

  it('mounts Save to file on hover and infers path from // header comment', async () => {
    document.body.innerHTML = `
      <div data-hveid="card-1">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">// src/billing/retry.ts
export const retry = () => true;</code></pre>
      </div>
    `
    const toasts: string[] = []
    initSave((input) => toasts.push(input.title))

    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))

    const card = document.querySelector('[data-hveid="card-1"]') as HTMLElement
    expect(card.textContent).not.toContain('Save to file')
    const host = card.querySelector('span[data-vexel-ui="true"]') as HTMLElement
    const vx = triggerVx(host)
    expect(vx).toBeTruthy()
    clickVx(vx)

    const input = drawerInput()
    expect(input).toBeTruthy()
    expect(input!.value).toBe('src/billing/retry.ts')

    input!.value = 'src/billing/Makefile'
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(toasts.some((t) => t.includes('.ts'))).toBe(true)

    input!.value = 'src/billing/retry.ts'
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    expect(toasts.some((t) => t.includes('src/billing/retry.ts'))).toBe(true)
  })

  it('infers path from preceding File: label or falls back to recent folder + language ext', async () => {
    // PRIV-02 (M0.2): recents are seeded through the chrome.storage-backed
    // cache, not page-origin localStorage.
    saveRecentFiles([{ name: 'handlers', relPath: 'pkg/handlers', isDir: true }])
    document.body.innerHTML = `
      <p>File: <code>cmd/worker/main.go</code></p>
      <div data-hveid="card-go">
        <div class="a2TNg">go</div>
        <pre><code class="language-go">package main</code></pre>
      </div>
      <p>Unrelated section</p><p>Another note</p><div data-hveid="card-py">
        <div class="a2TNg">python</div>
        <pre><code class="language-python">print("ok")</code></pre>
      </div>
    `
    initSave(() => {})

    const codes = document.querySelectorAll('code')
    codes.item(1)?.dispatchEvent(new Event('pointerover', { bubbles: true }))
    codes.item(2)?.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))

    const hosts = document.querySelectorAll<HTMLElement>('span[data-vexel-ui="true"]')
    expect(hosts.length).toBe(2)

    clickVx(triggerVx(hosts.item(0)))
    const goInput = drawerInput()
    expect(goInput?.value).toBe('cmd/worker/main.go')
    goInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise((r) => setTimeout(r, 220))

    clickVx(triggerVx(hosts.item(1)))
    const pyInput = drawerInput()
    expect(pyInput?.value).toBe('pkg/handlers/script.py')
  })

  it('writes the full reassembled & formatted code when saving a repaired code block', async () => {
    const writtenPayloads: Array<{ relPath?: string; content?: string }> = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn(
          (
            msg: { type: string; code?: string; relPath?: string; content?: string },
            cb?: (res: unknown) => void
          ) => {
            if (msg.type === 'FORMAT_CODE')
              cb?.({
                ok: true,
                formatted: (msg.code || '') + '\n// formatted-by-bridge',
                engine: 'oxfmt',
              })
            else if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
            else if (msg.type === 'WRITE_FILE') {
              writtenPayloads.push({ relPath: msg.relPath, content: msg.content })
              cb?.({ ok: true, data: { ok: true, bytes: (msg.content || '').length } })
            }
          }
        ),
      },
    }
    const head = [
      '// src/services/repaired.ts',
      'export function computeTotal() {',
      ...Array.from({ length: 130 }, (_, i) => '  const item' + i + ' = ' + i + ';'),
      '  if (true) {',
    ].join('\n')
    document.body.innerHTML = [
      '<div class="CKgc1d" data-last-turn="true" data-scope-id="turn">',
      '  <div class="mZJni" data-container-id="main-col">',
      '    <div style="display: contents" data-container-id="40">',
      '      <div class="BpxUDf" data-hveid="card-repaired-save"><div><div class="a2TNg"><div>typescript</div></div><div><pre><code>' +
        head +
        '</code></pre></div><div data-testid="footer-save"><div>Caution</div><div><button aria-label="Copier">Copy</button></div></div></div></div>',
      '      <div class="n6owBd">    return 42;<br>  }<br>}</div>',
      '    </div>',
      '  </div>',
      '</div>',
    ].join('')
    initSave(() => {})
    scanAndRepairCodeBlocks(document, () => {})
    await new Promise((r) => setTimeout(r, 80))
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const saveHost = Array.from(
      document.querySelectorAll<HTMLElement>('span[data-vexel-ui="true"]')
    ).find((el) => !el.hasAttribute('data-vexel-format-badge'))
    expect(saveHost).toBeTruthy()
    clickVx(triggerVx(saveHost))
    const input = drawerInput()
    expect(input?.value).toBe('src/services/repaired.ts')
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))
    expect(writtenPayloads.length).toBe(1)
    expect(writtenPayloads[0]?.relPath).toBe('src/services/repaired.ts')
    expect(writtenPayloads[0]?.content).toContain('return 42;')
    expect(writtenPayloads[0]?.content).toContain('// formatted-by-bridge')
  })

  it('M17: an overwrite answers needs-confirm — diff shown, explicit Overwrite confirm applies it', async () => {
    const sent: Array<{ type: string; planId?: string }> = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn(
          (msg: { type: string; planId?: string }, cb?: (res: unknown) => void) => {
            sent.push({ type: msg.type, planId: msg.planId })
            if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
            else if (msg.type === 'WRITE_FILE')
              cb?.({
                ok: true,
                data: {
                  status: 'needs-confirm',
                  planId: 'plan-m17-1',
                  relPath: 'src/billing/retry.ts',
                  mode: 'overwrite',
                  diff:
                    '--- a/src/billing/retry.ts' +
                    '\n+++ b/src/billing/retry.ts' +
                    '\n@@ -1 +1 @@' +
                    '\n-const retry = 1' +
                    '\n+const retry = 2',
                },
              })
            else if (msg.type === 'CONFIRM_WRITE')
              cb?.({ ok: true, data: { ok: true, bytes: 14, journalId: 'j-1' } })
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
      <div data-hveid="card-m17">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">// src/billing/retry.ts
const retry = 1;</code></pre>
      </div>
    `
    initSave(() => {})

    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))
    const input = drawerInput()
    expect(input?.value).toBe('src/billing/retry.ts')
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))
    // The plan arrived; the drawer shows the diff and NO confirm yet.
    expect(sent.some((m) => m.type === 'WRITE_FILE')).toBe(true)
    expect(sent.some((m) => m.type === 'CONFIRM_WRITE')).toBe(false)
    const text = document.body.textContent || ''
    expect(text).toContain('-const retry = 1')
    expect(text).toContain('+const retry = 2')
    const overwrite = vxButtonByText('Overwrite')
    expect(overwrite).toBeTruthy()
    clickVx(overwrite)
    await new Promise((r) => setTimeout(r, 30))
    const confirmMsg = sent.find((m) => m.type === 'CONFIRM_WRITE')
    expect(confirmMsg?.planId).toBe('plan-m17-1')
    // The drawer's save button flips to the saved state once the plan applied.
    const savedBtn = vxButtonByText('Saved ✓')
    expect(savedBtn).toBeTruthy()
  })

  it('M17: a workspace-policy denial shows the reason and never falls back to a local write', async () => {
    const toasts: string[] = []
    const anchors: HTMLElement[] = []
    const origCreate = document.createElement.bind(document)
    ;(document as unknown as { createElement: typeof document.createElement }).createElement = ((
      tag: string
    ) => {
      const el = origCreate(tag)
      if (tag === 'a') anchors.push(el as HTMLElement)
      return el
    }) as typeof document.createElement
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn((msg: { type: string }, cb?: (res: unknown) => void) => {
          if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
          else if (msg.type === 'WRITE_FILE')
            cb?.({ ok: true, data: { error: 'E_DENIED', message: 'denied by policy glob' } })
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
    document.body.innerHTML = `
      <div data-hveid="card-m17-deny">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">// src/billing/retry.ts
const retry = 1;</code></pre>
      </div>
    `
    initSave((input) => toasts.push(input.title))
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))
    const input = drawerInput()
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))
    // The denial is surfaced with the bridge's reason (never silent).
    expect(toasts.some((t) => t.toLowerCase().includes('denied by the workspace policy'))).toBe(
      true
    )
    // SEC-11: no download-anchor fallback and no CONFIRM follow-up.
    expect(anchors.length).toBe(0)
    ;(document as unknown as { createElement: typeof document.createElement }).createElement =
      origCreate
  })
  it('M17: the LOCAL transport runs the same journey — bridge down, local overwrite shows its diff and fs.writeLocalConfirm applies it', async () => {
    const sent: Array<{ type: string; planId?: string; journalId?: string }> = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: 'vexel-test',
        lastError: null,
        sendMessage: vi.fn(
          (
            msg: { type: string; planId?: string; journalId?: string },
            cb?: (res: unknown) => void
          ) => {
            sent.push({ type: msg.type, planId: msg.planId, journalId: msg.journalId })
            if (msg.type === 'BROWSE_DIR') cb?.({ ok: true, data: { entries: [] } })
            else if (msg.type === 'WRITE_FILE') cb?.({ ok: false, error: { code: 'TIMEOUT' } })
            else if (msg.type === 'FS_HOST_WRITE')
              cb?.({
                ok: true,
                data: {
                  ok: false,
                  status: 'needs-confirm',
                  planId: 'plan-m17-local',
                  relPath: 'src/billing/retry.ts',
                  mode: 'overwrite',
                  diff:
                    '--- a/src/billing/retry.ts' +
                    '\n+++ b/src/billing/retry.ts' +
                    '\n@@ -1 +1 @@' +
                    '\n-const retry = 1' +
                    '\n+const retry = 2',
                },
              })
            else if (msg.type === 'FS_HOST_WRITE_CONFIRM')
              cb?.({ ok: true, data: { ok: true, bytes: 14, journalId: 'j-local-1' } })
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
      <div data-hveid="card-m17-local">
        <div class="a2TNg">typescript</div>
        <pre><code class="language-ts">// src/billing/retry.ts
const retry = 1;</code></pre>
      </div>
    `
    initSave(() => {})

    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))
    const input = drawerInput()
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))
    // The bridge transport failed; the LOCAL overwrite answers needs-confirm
    // and the drawer renders its diff — never a silent local write.
    expect(sent.some((m) => m.type === 'FS_HOST_WRITE')).toBe(true)
    expect(sent.some((m) => m.type === 'FS_HOST_WRITE_CONFIRM')).toBe(false)
    const text = document.body.textContent || ''
    expect(text).toContain('-const retry = 1')
    expect(text).toContain('+const retry = 2')
    const overwrite = vxButtonByText('Overwrite')
    expect(overwrite).toBeTruthy()
    clickVx(overwrite)
    await new Promise((r) => setTimeout(r, 30))
    const confirmMsg = sent.find((m) => m.type === 'FS_HOST_WRITE_CONFIRM')
    expect(confirmMsg?.planId).toBe('plan-m17-local')
    const savedBtn = vxButtonByText('Saved ✓')
    expect(savedBtn).toBeTruthy()
  })
})
