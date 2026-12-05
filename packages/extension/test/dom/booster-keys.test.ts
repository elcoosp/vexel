/**
 * M0.3 (milestones/M0.md, BUG-07) — Alt+ArrowDown must not fight the user.
 *
 * M0.md BUG-07 pins:
 *   "`Alt+ArrowDown` is `preventDefault`-ed globally, including inside text
 *   fields; on macOS this is **Option+Down** (move to end of paragraph). The
 *   initial auto-scroll is cancelled by wheel/touch/pointer only — not by
 *   keyboard (Space/PageUp/Home/arrows) — and runs 4 times in 2.4 s."
 *   → "Ignore when focus is editable or `isComposing`; cancel on keydown;
 *   scroll once."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { initDomBooster } from '../../src/features/dom-booster'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('M0.3 BUG-07 — Alt+ArrowDown respects editable focus and the keyboard', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = `
      <div data-scope-id="turn"><div jsname="eFVkfb">First</div></div>
      <div data-scope-id="turn" data-last-turn="true"><div jsname="eFVkfb">Second</div></div>
      <textarea id="prompt">hello</textarea>
    `
  })

  it('does not preventDefault or scroll when typing inside an editable field', () => {
    const dispose = initDomBooster()
    let scrolled = 0
    // scrollToLastUserPrompt scrolls the inner prompt element (jsname), not
    // the turn container.
    const stub = () => {
      scrolled++
    }
    const lastTurn = document.querySelector('[data-last-turn="true"]') as HTMLElement
    ;(lastTurn.querySelector('[jsname="eFVkfb"]') as HTMLElement).scrollIntoView = stub
    lastTurn.scrollIntoView = stub

    const ta = document.getElementById('prompt') as HTMLTextAreaElement
    const ev = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    ta.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(scrolled).toBe(0)
    dispose()
  })

  it('still jumps to the last prompt when the focus is not editable', () => {
    const dispose = initDomBooster()
    let scrolled = 0
    // scrollToLastUserPrompt scrolls the inner prompt element (jsname), not
    // the turn container.
    const stub = () => {
      scrolled++
    }
    const lastTurn = document.querySelector('[data-last-turn="true"]') as HTMLElement
    ;(lastTurn.querySelector('[jsname="eFVkfb"]') as HTMLElement).scrollIntoView = stub
    lastTurn.scrollIntoView = stub
    const ev = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(scrolled).toBe(1)
    dispose()
  })

  it('initial auto-scroll: keyboard cancels it and it runs exactly once', async () => {
    const dispose = initDomBooster()
    let scrolled = 0
    // scrollToLastUserPrompt scrolls the inner prompt element (jsname), not
    // the turn container.
    const stub = () => {
      scrolled++
    }
    const lastTurn = document.querySelector('[data-last-turn="true"]') as HTMLElement
    ;(lastTurn.querySelector('[jsname="eFVkfb"]') as HTMLElement).scrollIntoView = stub
    lastTurn.scrollIntoView = stub

    // A reading key (Space) cancels the pending auto-scroll.
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    )
    await wait(2600)
    expect(scrolled).toBe(0)
    dispose()
  })

  it('initial auto-scroll attempts exactly one scroll, not four', async () => {
    const dispose = initDomBooster()
    let scrolled = 0
    // scrollToLastUserPrompt scrolls the inner prompt element (jsname), not
    // the turn container.
    const stub = () => {
      scrolled++
    }
    const lastTurn = document.querySelector('[data-last-turn="true"]') as HTMLElement
    ;(lastTurn.querySelector('[jsname="eFVkfb"]') as HTMLElement).scrollIntoView = stub
    lastTurn.scrollIntoView = stub
    await wait(2600)
    expect(scrolled).toBe(1)
    dispose()
  })
})
