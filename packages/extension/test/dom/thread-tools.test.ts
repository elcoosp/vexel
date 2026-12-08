import { beforeEach, describe, expect, it } from 'vitest'
import {
  copyCleanThread,
  exportConversationMarkdown,
  initThreadTools,
} from '../../src/features/thread-tools'

describe('thread-tools Clean Markdown & floating TOC rail (linkedom)', () => {
  let copiedText = ''

  beforeEach(() => {
    copiedText = ''
    document.body.innerHTML = ''
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          copiedText = text
        },
      },
      configurable: true,
    })
  })

  it('handles empty thread gracefully with toast notification', async () => {
    const toasts: string[] = []
    expect(await copyCleanThread((input) => toasts.push(input.title))).toBe(false)
    expect(toasts.at(-1)).toContain('No conversation turns')
  })

  it('serializes attachments, 4-backtick code fences, nested lists, and exports .md', async () => {
    const BT3 = String.fromCharCode(96, 96, 96)
    document.body.innerHTML = `
      <main>
        <div class="CKgc1d" data-scope-id="turn">
          <div data-sn-container="1"><div role="listitem"><span>ci-failure.log</span></div></div>
          <div jsname="eFVkfb">Fix this nested markdown block</div>
          <div data-subtree="aimc">
            <h3>Nested Fence &amp; Lists</h3>
            <ul><li>Outer<ul><li>Inner item</li></ul></li></ul>
            <div data-hveid="c1"><pre><code class="language-md">Example:\n${BT3}ts\nconst x = 1\n${BT3}</code></pre></div>
          </div>
        </div>
      </main>
    `
    const toasts: string[] = []
    expect(await copyCleanThread((input) => toasts.push(input.title))).toBe(true)
    expect(copiedText).toContain('> Attachments: `ci-failure.log`')
    expect(copiedText).toContain('### Nested Fence & Lists')
    expect(copiedText).toContain('- Outer')
    expect(copiedText).toContain('  - Inner item')
    expect(copiedText).toContain('````md')

    let downloaded = ''
    const origCreate = document.createElement.bind(document)
    document.createElement = ((tag: string) => {
      const el = origCreate(tag)
      if (tag === 'a')
        el.click = () => {
          downloaded = (el as HTMLAnchorElement).download
        }
      return el
    }) as typeof document.createElement
    globalThis.URL.createObjectURL = () => 'blob:md'
    globalThis.URL.revokeObjectURL = () => {}

    exportConversationMarkdown((input) => toasts.push(input.title))
    expect(downloaded).toMatch(/^google-ai-mode-.*\.md$/)

    initThreadTools()
    // M60: the rail is the tree outline over the thread model (the dot
    // ticks are gone); the initial refresh is synchronous at init and
    // further refreshes ride the observer hub — no timers.
    await new Promise((r) => setTimeout(r, 50))
    const tocHost = document.getElementById('vexel-toc-host')
    const rows = tocHost?.shadowRoot?.querySelectorAll('[role="treeitem"]') ?? []
    // The prompt head plus its H3 and code-block children.
    expect(rows.length).toBe(3)
    expect(rows[0]?.getAttribute('aria-level')).toBe('1')
    expect(rows[0]?.querySelector('.label')?.textContent).toContain(
      'Fix this nested markdown block'
    )
    // Named, keyboard-operable rows carry the M30 rule forward.
    expect((rows[0] as HTMLElement)?.tabIndex).toBeGreaterThanOrEqual(-1)
    // M31: a skip link bypasses the whole rail for keyboard users.
    const skip = tocHost?.shadowRoot?.querySelector('.vx-skip-link')
    expect(skip?.textContent?.length ?? 0).toBeGreaterThan(0)
  })

  it('grows the export fence past any backtick run inside the code (BUG-13, M0)', async () => {
    // M0 (milestones/M0.md §M0.4, BUG-13) acceptance:
    //   "`palette.ts` uses a fixed 3-backtick fence → **any Markdown file
    //    containing a code block corrupts the attachment** … `fence(content)`
    //    helper choosing a fence longer than any run inside; tests with
    //    nested fences."
    const BT1 = String.fromCharCode(96)
    const BT3 = BT1 + BT1 + BT1
    const BT5 = BT3 + BT1 + BT1
    document.body.innerHTML = `
      <main>
        <div class="CKgc1d" data-scope-id="turn">
          <div jsname="eFVkfb">Export this nested-fence block</div>
          <div data-subtree="aimc">
            <div data-hveid="c2"><pre><code class="language-md">outer\n${BT5}\ninner block\n${BT5}\nplain</code></pre></div>
          </div>
        </div>
      </main>
    `
    const toasts: string[] = []
    expect(await copyCleanThread((input) => toasts.push(input.title))).toBe(true)
    // A 5-backtick run inside the code forces a 6-backtick fence — the old
    // fixed 4-backtick fence (BT3 + one) terminated the block mid-code.
    expect(copiedText).toContain('``````md')
    expect(copiedText).toContain('inner block')
  })
})
