/**
 * M10 example — the observer hub under plain node.
 *
 * ONE MutationObserver for the whole page, dirty turn roots coalesced per
 * animation frame, three priority lanes (user-visible / idle / lazy),
 * hidden-page pause with one catch-up pass, Google events as accelerator
 * hints only, and perf counters for the lab.
 *
 * Run: node examples/observer-hub.mts
 */
import { parseHTML } from 'linkedom'
import {
  createObserverHub,
  type ObserverHubPorts,
} from '../packages/extension/src/features/observer-hub.ts'

/** Synthetic conversation: two turns. */
const html = `<!doctype html><html><body>
  <div data-scope-id="turn" data-complete="true" id="t1">
    <div data-subtree="aimc"><p>Answer one.</p></div>
  </div>
  <div data-scope-id="turn" id="t2">
    <div data-subtree="aimc"><p>Answer two…</p></div>
  </div>
</body></html>`

const { document, MutationObserver } = parseHTML(html)

/** Fake rAF: frames flush when the example pumps them. */
const frames: Array<() => void> = []
const ports: ObserverHubPorts = {
  doc: document,
  observerCtor: MutationObserver as unknown as typeof MutationObserver,
  requestFrame: (cb) => frames.push(cb),
  cancelFrame: () => undefined,
  scheduleIdle: (cb) => setTimeout(cb, 0),
  cancelIdle: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  resolveRoot: (node) =>
    node.nodeType === 1 ? (node as Element).closest('[data-scope-id="turn"]') : null,
}

const hub = createObserverHub(ports)
const seen: string[][] = []
const unsub = hub.subscribe({ priority: 'user-visible', label: 'example' }, (dirty) => {
  seen.push([...dirty].map((el) => el.id ?? el.tagName))
})

console.log('Two chunks stream into turn #t2 within one frame:')
const t2 = document.querySelector('#t2 [data-subtree]')!
t2.appendChild(Object.assign(document.createElement('p'), { textContent: 'chunk 1' }))
t2.appendChild(Object.assign(document.createElement('p'), { textContent: 'chunk 2' }))
// The real MutationObserver delivers asynchronously; pump one frame.
await new Promise((r) => setTimeout(r, 10))
if (frames.length > 0) frames.shift()!()
console.log('  deliveries:', JSON.stringify(seen), '(coalesced per frame, deduped roots)')

console.log('\nHint accelerator with nothing pending:')
const before = hub.stats().deliveries
hub.hint()
console.log('  deliveries before/after hint:', before, '→', hub.stats().deliveries, '(no-op)')

console.log('\nPerf counters (the lab hook payload):')
console.log(' ', hub.stats())

unsub()
hub.dispose()
console.log('\nUnsubscribed: the single observer disconnects (idle page = 0 callbacks/s).')
