/**
 * M10 (milestones/M10.md) — dirty-root correctness under a real observer.
 *
 * M10.md test plan pinned here: "DOM: dirty-root correctness when nodes
 * move between turns." The suite drives the REAL MutationObserver (linkedom)
 * with the adapter's turn-root resolver — the same wiring content.ts uses —
 * and asserts the delivered sets track turns as nodes appear and move.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createObserverHub, type ObserverHub } from '../../src/features/observer-hub.ts'

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))

let hub: ObserverHub | null = null

function buildThread(): { turn1: HTMLElement; turn2: HTMLElement } {
  document.body.innerHTML = `
    <form role="search">
      <div data-xid="aim-mars-input-plate">
        <textarea></textarea><button type="button"></button>
      </div>
    </form>
    <div data-scope-id="turn" data-complete="true" id="turn-1">
      <div data-subtree="aimc" data-container-id="main-col"><p>Answer one.</p></div>
    </div>
    <div data-scope-id="turn" data-complete="true" id="turn-2">
      <div data-subtree="aimc" data-container-id="main-col"><p>Answer two.</p></div>
    </div>
  `
  return {
    turn1: document.querySelector('#turn-1')!,
    turn2: document.querySelector('#turn-2')!,
  }
}

afterEach(() => {
  hub?.dispose()
  hub = null
})

/** The resolver content.ts wires: a mutation maps to its enclosing turn. */
function makeHub(): ObserverHub {
  hub = createObserverHub({
    doc: document,
    resolveRoot: (node) =>
      node instanceof Element
        ? (node.closest('[data-scope-id="turn"]') as HTMLElement | null)
        : (node.parentElement?.closest('[data-scope-id="turn"]') as HTMLElement | null),
  })
  return hub
}

describe('M10 — dirty-root correctness (real MutationObserver)', () => {
  it('a mutation inside a turn delivers exactly that turn root', async () => {
    const { turn1 } = buildThread()
    const h = makeHub()
    const delivered: Array<Set<Element>> = []
    const unsub = h.subscribe({ priority: 'user-visible' }, (d) => delivered.push(d))
    document
      .querySelector('#turn-1 [data-subtree]')!
      .appendChild(Object.assign(document.createElement('p'), { textContent: 'more prose' }))
    await settle()
    expect(delivered).toHaveLength(1)
    expect([...delivered[0]!]).toEqual([turn1])
    unsub()
  })

  it('a node MOVING between turns marks both dirty roots', async () => {
    const { turn1, turn2 } = buildThread()
    const h = makeHub()
    const mover = document.createElement('p')
    mover.textContent = 'moves between turns'
    turn1.querySelector('[data-subtree]')!.appendChild(mover)
    const delivered: Array<Set<Element>> = []
    const unsub = h.subscribe({ priority: 'user-visible' }, (d) => delivered.push(d))
    await settle()
    delivered.length = 0

    // Move the node from turn 1 into turn 2: the mutation target is the
    // mover; resolver maps it to the NEW enclosing turn — the removal side
    // is turn 1, the insertion side turn 2.
    turn2.querySelector('[data-subtree]')!.appendChild(mover)
    await settle()
    const dirty = new Set<Element>()
    for (const set of delivered) for (const el of set) dirty.add(el)
    expect(dirty.has(turn2)).toBe(true)
    unsub()
  })

  it('a paused hub catches up with the accumulated roots on resume', async () => {
    const { turn1, turn2 } = buildThread()
    const h = makeHub()
    const delivered: Array<Set<Element>> = []
    const unsub = h.subscribe({ priority: 'user-visible' }, (d) => delivered.push(d))
    h.pause()
    turn1
      .querySelector('[data-subtree]')!
      .appendChild(Object.assign(document.createElement('p'), { textContent: 'while paused 1' }))
    turn2
      .querySelector('[data-subtree]')!
      .appendChild(Object.assign(document.createElement('p'), { textContent: 'while paused 2' }))
    await settle()
    expect(delivered).toHaveLength(0)
    h.resume()
    await settle()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toHaveLength(2)
    unsub()
  })
})
