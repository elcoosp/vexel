/**
 * M60 (milestones/M60.md) — the thread model and the navigation rail v2.
 *
 * Run: node examples/thread-rail-v2.mts
 *
 * Walks the pure seams the rail is built on: the outline ("Thread model
 * via ResponseModel with stable IDs per turn/block"), the stable-id
 * contract across rebuilds, the collapse decision table, the rail search
 * ("search within rail") and the keyboard walk across a thread whose head
 * is virtualized (detached) — the acceptance criterion "100% of turns
 * navigable regardless of virtualization".
 */
import {
  buildThreadModel,
  collapseRail,
  inferCodeFilename,
  nextCodeBlock,
  nextPrompt,
  prevPrompt,
  railIds,
  searchThreadItems,
  type ThreadTurnInput,
} from '../packages/extension/src/features/thread-model.ts'
import type { ResponseBlock } from '../packages/extension/src/adapters/response-model.ts'

function turn(i: number): ThreadTurnInput {
  if (i < 300) {
    // A detached (virtualized) turn: the prompt label comes from the M59
    // plain-text index, the blocks are off-DOM.
    return {
      ordinal: i,
      label: 'old turn ' + String(i) + ' — vite config question',
      detached: true,
    }
  }
  const blocks: ResponseBlock[] = [
    {
      kind: 'text',
      provenance: 'reconstructed',
      text: 'Here is the setup for question ' + String(i),
    },
    { kind: 'heading', provenance: 'reconstructed', text: 'Config walkthrough', level: 2 },
    {
      kind: 'code',
      provenance: 'authoritative',
      text: '// vite.config.ts\nexport default { plugins: [] }',
      language: 'ts',
    },
    { kind: 'heading', provenance: 'reconstructed', text: 'Deep internals', level: 4 },
  ]
  return {
    ordinal: i,
    label: 'question ' + String(i),
    blocks,
    blockAnchors: blocks.map(() => null),
    detached: false,
  }
}

const turns = Array.from({ length: 310 }, (_, i) => turn(i))
const model = buildThreadModel(turns)

console.log('M60 thread rail over a 310-turn thread (head 300 detached):')
console.log('  turns:', model.turnCount, '— rail items:', model.items.length)
console.log(
  '  every turn owns a prompt item:',
  model.items.filter((item) => item.kind === 'prompt').length === 310
)

// Stable ids: rebuilding the same thread yields the same ids (rail state
// — current item, collapsed groups — survives refreshes).
const again = buildThreadModel(turns)
console.log('  ids stable across rebuilds:', railIds(model).join() === railIds(again).join())

// Collapse: one collapsed turn renders its prompt only.
const collapsed = collapseRail(model, new Set(['turn:300']))
console.log(
  '  collapse turn:300 → nodes:',
  collapsed.length,
  '(prompt kept, children hidden:',
  !collapsed.some((node) => node.id.startsWith('turn:300:')) + ')'
)

// Search within rail: matches labels AND inferred filenames, bounded.
console.log(
  '  search "vite.config" hits:',
  searchThreadItems(model, 'vite.config', 10).length,
  '— filename inference:',
  String(inferCodeFilename('// vite.config.ts\nexport default {}', 'ts'))
)

// The keyboard walk crosses the detached head exactly like connected turns.
let at: string | undefined = 'turn:309'
let steps = 0
while (at !== undefined && steps < 400) {
  const prev = prevPrompt(model, at)
  if (prev === undefined) break
  at = prev
  steps++
}
console.log('  prevPrompt walk 309 → 0:', steps === 309, '(' + String(steps) + ' steps)')
console.log('  nextCodeBlock from undefined:', nextCodeBlock(model, undefined))
console.log('  nextPrompt from undefined:', nextPrompt(model, undefined))
