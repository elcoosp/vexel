/**
 * M9 example — the adapter's turn-state machine (`adapter.turnState`).
 *
 * The per-turn lifecycle state combines, in priority order: the completion
 * anchors (`data-complete`, the following-response marker), the adaptive
 * mutation-quiescence window (250–600 ms), the composer's stop/send
 * affordance (role + position — the plate's action-button count, never
 * label text) and the page's network-activity signal ("network idle from
 * the observer hub" — the injected `networkIdle` accessor; production wires
 * the observer hub's accessor over the shared resource-timing tracker).
 * Every decision is logged debug-level so false positives are diagnosable
 * from the diagnostics bundle.
 *
 * Run: node examples/turn-state.mts
 */
import { parseHTML } from 'linkedom'
import { createGoogleAiModeAdapter } from '../packages/extension/src/adapters/google-ai-mode/index.ts'

/** Deterministic clock so the replay is reproducible. */
let clock = 1_000
const now = (): number => clock

const html = `<!doctype html><html><body>
  <form role="search">
    <div data-xid="aim-mars-input-plate">
      <textarea aria-label="Composer"></textarea>
      <button type="button"></button>
    </div>
  </form>
  <div data-scope-id="turn">
    <div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>
    <div data-subtree="aimc" data-container-id="main-col"><p>Run the pack command…</p></div>
  </div>
</body></html>`

const decisions: string[] = []
const { document } = parseHTML(html)
const adapter = createGoogleAiModeAdapter({
  doc: document,
  now,
  logger: {
    debug: (_scope, _msg, data) => {
      decisions.push(`${data?.reason} → ${data?.state}`)
    },
  },
})
adapter.detect()
const turn = adapter.turns()[0]!

console.log('Turn-state replay (chunks arrive every 120 ms):')
for (const gap of [0, 120, 120, 120]) {
  clock += gap
  adapter.markActivity()
  console.log(`  t=${clock} ms  chunk → turnState = ${adapter.turnState(turn)}`)
}

console.log('\nA 1 s network stall (no mutation):')
clock += 1_000
console.log(
  `  t=${clock} ms  turnState = ${adapter.turnState(turn)}  (adaptive window learned the cadence)`
)

// The fourth signal — "network idle from the observer hub". The same stall
// with the network still in flight (the model pauses between chunks) stays
// streaming: the accessor is injected, absent → the signal abstains.
const networkedAdapter = createGoogleAiModeAdapter({
  doc: document,
  now,
  networkIdle: () => false,
})
networkedAdapter.detect()
const networkedTurn = networkedAdapter.turns()[0]!
console.log('\nThe same stall with the page network still in flight (hub accessor wired):')
console.log(`  t=${clock} ms  turnState = ${networkedAdapter.turnState(networkedTurn)}`)

console.log('\nThe host stamps completion (authoritative):')
turn.root.setAttribute('data-complete', 'true')
console.log(`  t=${clock} ms  turnState = ${adapter.turnState(turn)}`)

console.log('\nDecision log (debug-level, diagnostics-facing):')
for (const d of decisions) console.log('  -', d)

console.log('\nturn:complete event:')
adapter.onTurnComplete(() => console.log('  turn:complete fired (turn finalized)'))
adapter.markActivity()

adapter.dispose()
