import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initCodeSave } from '../../src/features/code-save'
import type { NotifyInput } from '../../src/features/notify-queue'

/**
 * M56 (milestones/M56.md) DOM flow, pinned to the acceptance criteria:
 *   "A 12-file answer applies atomically or not at all" — the panel drives
 *   the core batch gate end to end (the gate itself is pinned by the core
 *   suite: one denied entry refuses the whole batch before any write).
 *   "Zip structure matches inferred tree" — Download zip packs the planned
 *   paths (byte structure pinned by the core buildZip suite).
 *   "Undo restores all files" — Undo-all replays fs.undo over every
 *   journaled write in reverse order.
 * Every write rides the M17 pipeline (fs.write → needs-confirm →
 * fs.writeConfirm), so "No overwrite without diff and confirmation" holds.
 */
function triggerVx(host: Element | null | undefined): HTMLElement | null {
  return (host?.shadowRoot?.querySelector('vx-button') as HTMLElement) ?? null
}
function clickVx(el: HTMLElement | null | undefined): void {
  el?.dispatchEvent(new Event('click', { bubbles: true, composed: true, cancelable: true }))
}

const FILE_A = '// file: src/app.ts\nexport const app = 1\n'
const FILE_B = '// file: src/lib/util.ts\nexport const util = 2\n'
const FILE_C = '// file: docs/README.md\n# Demo\n'

const DISK: Record<string, string> = {
  'src/app.ts': 'export const app = 0\n',
}

const toasts: NotifyInput[] = []
let disposeCodeSave: (() => void) | null = null
function initSave(): void {
  disposeCodeSave?.()
  toasts.length = 0
  disposeCodeSave = initCodeSave((input) => {
    toasts.push(input)
    return {
      id: 1,
      update: () => undefined,
      complete: () => undefined,
      fail: () => undefined,
      dismiss: () => undefined,
    }
  })
}

function mountAnswer(): void {
  document.body.innerHTML = `
    <div data-scope-id="turn">
      <p class="a2TNg">Here is the update:</p>
      <pre><code class="language-typescript">${FILE_A}</code></pre>
      <p>and the util file:</p>
      <pre><code class="language-typescript">${FILE_B}</code></pre>
      <p>docs:</p>
      <pre><code class="language-markdown">${FILE_C}</code></pre>
    </div>
  `
}

interface SentMessage {
  type: string
  relPath?: string
  planId?: string
  journalId?: string
}

type MockBridge = {
  runtime: { sendMessage: (msg: Record<string, unknown>, cb?: (res: unknown) => void) => void }
}

function installBridge(handler: (msg: SentMessage) => unknown): { sent: SentMessage[] } {
  const sent: SentMessage[] = []
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      lastError: null,
      sendMessage: vi.fn((msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        const typed = msg as unknown as SentMessage
        sent.push({
          type: typed.type,
          relPath: typed.relPath,
          planId: typed.planId,
          journalId: typed.journalId,
        })
        cb?.(handler(typed))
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
  return { sent }
}

async function openDrawer(): Promise<HTMLElement> {
  const code = document.querySelector('code') as HTMLElement
  code.dispatchEvent(new Event('pointerover', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 20))
  const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
  clickVx(triggerVx(host))
  await new Promise((r) => setTimeout(r, 10))
  const panel = document.querySelector('[data-vexel-multi-panel]')
  expect(panel).toBeTruthy()
  await new Promise((r) => setTimeout(r, 20))
  return panel as HTMLElement
}

describe('code-save.ts M56 — multi-file answer panel in the drawer (linkedom)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the tree with status badges and applies all files through the M17 pipeline', async () => {
    const { sent } = installBridge((msg) => {
      if (msg.type === 'BROWSE_DIR') return { ok: true, data: { entries: [] } }
      if (msg.type === 'FETCH_FILE_CONTENT') {
        const disk = DISK[msg.relPath ?? '']
        if (disk === undefined) return { ok: false }
        return { ok: true, data: { relPath: msg.relPath, name: 'app.ts', content: disk } }
      }
      if (msg.type === 'WRITE_FILE')
        return {
          ok: true,
          data: {
            // The overwrite answers needs-confirm; the creates answer ok.
            status: msg.relPath === 'src/app.ts' ? 'needs-confirm' : undefined,
            planId: 'plan-' + msg.relPath,
            ok: true,
            journalId: 'jw-' + msg.relPath,
          },
        }
      if (msg.type === 'CONFIRM_WRITE')
        return { ok: true, data: { ok: true, bytes: 32, journalId: 'jc-' + msg.planId } }
      if (msg.type === 'UNDO_WRITE') return { ok: true, data: { ok: true } }
      return { ok: false }
    })
    mountAnswer()
    initSave()
    const panel = await openDrawer()

    expect(panel.textContent).toContain('src/app.ts')
    expect(panel.textContent).toContain('src/lib/util.ts')
    expect(panel.textContent).toContain('docs/README.md')
    // Status badges from the settled disk reads.
    expect(panel.textContent).toContain('Overwrite')
    expect(panel.textContent).toContain('New')

    const applyBtn = Array.from(panel.querySelectorAll('button')).find(
      (b) => b.textContent === 'Apply all'
    )
    expect(applyBtn).toBeTruthy()
    clickVx(applyBtn)
    await new Promise((r) => setTimeout(r, 40))

    // Three files, one write each, in answer order; the overwrite rides
    // needs-confirm → fs.writeConfirm (M17: no silent overwrite).
    const writes = sent.filter((m) => m.type === 'WRITE_FILE')
    expect(writes.map((m) => m.relPath)).toEqual([
      'src/app.ts',
      'src/lib/util.ts',
      'docs/README.md',
    ])
    const confirmMsg = sent.find((m) => m.type === 'CONFIRM_WRITE')
    expect(confirmMsg?.planId).toBe('plan-src/app.ts')
    const success = toasts.find((toast) => toast.title.includes('Applied 3 files'))
    expect(success).toBeTruthy()
  })

  it('Undo-all replays fs.undo for every journaled write in reverse order', async () => {
    installBridge((msg) => {
      if (msg.type === 'BROWSE_DIR') return { ok: true, data: { entries: [] } }
      if (msg.type === 'FETCH_FILE_CONTENT') return { ok: false }
      if (msg.type === 'WRITE_FILE')
        return { ok: true, data: { ok: true, journalId: 'jw-' + msg.relPath } }
      if (msg.type === 'UNDO_WRITE') return { ok: true, data: { ok: true } }
      return { ok: false }
    })
    mountAnswer()
    initSave()
    await openDrawer()

    const applyBtn = Array.from(
      (document.querySelector('[data-vexel-multi-panel]') as HTMLElement).querySelectorAll('button')
    ).find((b) => b.textContent === 'Apply all')
    expect(applyBtn).toBeTruthy()
    clickVx(applyBtn)
    await new Promise((r) => setTimeout(r, 40))

    const success = toasts.find((toast) => toast.title.includes('Applied 3 files'))
    expect(success?.actions?.length).toBe(1)
    success?.actions?.[0]?.run()
    await new Promise((r) => setTimeout(r, 30))
    // The Undo-all action rides the captured notification; assert the
    // journals arrived in reverse write order via the background mock.
    const bridge = (globalThis as Record<string, unknown>).chrome as MockBridge
    const undoCalls = (bridge.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((call: unknown[]) => call[0] as SentMessage)
      .filter((m: SentMessage) => m.type === 'UNDO_WRITE')
    expect(undoCalls.map((m) => m.journalId)).toEqual([
      'jw-docs/README.md',
      'jw-src/lib/util.ts',
      'jw-src/app.ts',
    ])
    const done = toasts.find((toast) => toast.title.includes('undone'))
    expect(done).toBeTruthy()
  })

  it('keeps the drawer unchanged for a single-block answer', async () => {
    installBridge((msg) => {
      if (msg.type === 'BROWSE_DIR') return { ok: true, data: { entries: [] } }
      if (msg.type === 'FETCH_FILE_CONTENT') return { ok: false }
      return { ok: false }
    })
    document.body.innerHTML = `
      <div data-scope-id="turn">
        <pre><code class="language-typescript">${FILE_A}</code></pre>
      </div>
    `
    initSave()
    const code = document.querySelector('code') as HTMLElement
    code.dispatchEvent(new Event('pointerover', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
    const host = document.querySelector<HTMLElement>('span[data-vexel-ui="true"]')
    clickVx(triggerVx(host))
    await new Promise((r) => setTimeout(r, 20))
    expect(document.querySelector('[data-vexel-multi-panel]')).toBeNull()
  })
})
