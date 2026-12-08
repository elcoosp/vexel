/**
 * M59 example — virtualization v2: measured windowing and the turn index.
 *
 * Walks the seams milestones/M59.md added ("only detach DOM as a last
 * resort for ≥ 300 turns"; "Keep a plain-text index of every turn for
 * search, TOC and export independent of DOM state"; "Scroll anchoring on
 * restore"; "Settings: aggressiveness and keep-N turns") over a simulated
 * 310-turn thread: the windowing policy verdict per turn, the detach
 * node-saving arithmetic, a 100%-coverage text index whose search reaches
 * the detached head of the thread, and the scroll compensation for a
 * restore that grows a turn back to its real height.
 *
 * Run: node examples/virtualization-v2.mts
 */
import {
  decideWindowing,
  resolveDetachThreshold,
  OPT_OUT_SELECTORS,
} from '../packages/extension/src/features/windowing-policy.ts'
import {
  buildTurnIndex,
  searchTurnIndex,
  turnTextAt,
  turnIndexStats,
} from '../packages/extension/src/features/turn-index.ts'
import { compensateScroll } from '../packages/extension/src/features/scroll-anchoring.ts'

const TURN_COUNT = 310
const KEEP_RECENT = 8

// 1. The aggressiveness settings (scope: "Settings: aggressiveness and
//    keep-N turns").
for (const level of ['conservative', 'balanced', 'aggressive'] as const) {
  console.log(
    'aggressiveness ' + level + ' → detach from ' + String(resolveDetachThreshold(level)) + ' turns'
  )
}

// 2. One prune pass over a 310-turn thread: policy verdicts per turn.
const texts: string[] = []
let detached = 0
let contained = 0
let keptVisible = 0
for (let i = 0; i < TURN_COUNT; i++) {
  const offscreen = i < TURN_COUNT - KEEP_RECENT - 20
  const verdict = decideWindowing({
    turnCount: TURN_COUNT,
    keepRecentTurns: KEEP_RECENT,
    aggressiveness: 'balanced',
    offscreen,
    isRecent: i >= TURN_COUNT - KEEP_RECENT,
    // A popover anchored inside one turn opts it out (scope task 5).
    containsFixedUI: i === 40,
  })
  texts.push(
    'turn ' + String(i) + ' — the user asks about the vite config and the assistant answers'
  )
  if (verdict.action === 'detach') detached += 1
  else if (verdict.action === 'contain') contained += 1
  else keptVisible += 1
}
console.log(
  'policy: ' +
    String(detached) +
    ' detached, ' +
    String(contained) +
    ' contained (content-visibility), ' +
    String(keptVisible) +
    ' forced visible (recent / popover opt-out)'
)
console.log('opt-out selectors: ' + String(OPT_OUT_SELECTORS.length))

// 3. The index: 100% coverage even though 280 turns are off-DOM.
const index = buildTurnIndex(texts)
console.log('index: ' + JSON.stringify(turnIndexStats(index)))
const hit = searchTurnIndex(index, 'turn 40 —')[0]
console.log(
  'search over the detached head: ordinal ' +
    String(hit?.ordinal) +
    ' → ' +
    (turnTextAt(index, hit?.ordinal ?? 0) ?? '')
)
if (hit === undefined) throw new Error('index search regression')

// 4. Scroll anchoring on restore: a detached turn with a 480 px
//    minHeight placeholder grows back to 1200 px above the reading
//    position — the viewport compensates by the height delta.
const scrollTop = compensateScroll({
  prevScrollTop: 1500,
  prevScrollHeight: 3000,
  nextScrollHeight: 3720,
  anchorOffset: 200,
  viewportHeight: 800,
})
console.log(
  'restore grew the thread by 720 px above the anchor → scrollTop ' +
    String(1500) +
    ' → ' +
    String(scrollTop)
)
if (scrollTop !== 2220) throw new Error('scroll anchoring regression')
console.log('virtualization-v2 example: ok')
