/**
 * M60 (milestones/M60.md) — the thread model and the navigation helpers.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M60.md): "100% of turns navigable regardless of
 * virtualization." Scope tasks pinned here (quoted verbatim): "Thread
 * model via `ResponseModel` with stable IDs per turn/block." / "Rail
 * items: prompts, H2/H3, code blocks with filenames; collapsible; search
 * within rail." / "Keyboard navigation (next/prev prompt, next/prev code
 * block)." / "Handles pruned/virtualized turns."
 *
 * The suite fails until features/thread-model.ts exists: the M59 TOC
 * numbered ticks by render index (unstable across rebuilds), listed only
 * prompts, and could not step across detached turns.
 */
import { describe, expect, it } from 'vitest'
import {
  buildThreadModel,
  collapseRail,
  inferCodeFilename,
  nextCodeBlock,
  nextPrompt,
  prevCodeBlock,
  prevPrompt,
  railIds,
  searchThreadItems,
  type ThreadItem,
  type ThreadTurnInput,
} from '../../src/features/thread-model.ts'
import type { ResponseBlock } from '../../src/adapters/response-model.ts'

/** One connected turn's response-model blocks (headings + code + text). */
function answerBlocks(variant: number): ResponseBlock[] {
  const blocks: ResponseBlock[] = [
    { kind: 'text', provenance: 'reconstructed', text: 'Intro paragraph ' + String(variant) },
    { kind: 'heading', provenance: 'reconstructed', text: 'Setup ' + String(variant), level: 2 },
    {
      kind: 'code',
      provenance: 'authoritative',
      text: '// vite.config.ts\nexport default {}',
      language: 'ts',
    },
    { kind: 'heading', provenance: 'reconstructed', text: 'Details', level: 3 },
    { kind: 'heading', provenance: 'reconstructed', text: 'Skipped H4', level: 4 },
  ]
  return blocks
}

function connectedTurn(ordinal: number): ThreadTurnInput {
  return {
    ordinal,
    label: 'question ' + String(ordinal),
    blocks: answerBlocks(ordinal),
    detached: false,
  }
}

/** A detached (virtualized) turn: prompt label from the M59 index, no blocks. */
function detachedTurn(ordinal: number, text: string): ThreadTurnInput {
  return { ordinal, label: text, blocks: [], detached: true }
}

describe('M60 — thread model: stable IDs per turn/block', () => {
  it('ids are stable position names, not render indices', () => {
    const model = buildThreadModel([connectedTurn(0), connectedTurn(1)])
    expect(model.turnCount).toBe(2)
    expect(model.groups[0]?.promptId).toBe('turn:0')
    expect(model.groups[1]?.promptId).toBe('turn:1')
    // The heading block (index 1) and the code block (index 2) carry the
    // block index in the id — a rebuild of the same thread yields the same
    // ids (the active-item tracking contract).
    const first = model.groups[0]!.children
    expect(first.map((item) => item.id)).toEqual([
      'turn:0:block:1',
      'turn:0:block:2',
      'turn:0:block:3',
    ])
    expect(buildThreadModel([connectedTurn(0), connectedTurn(1)]).groups[0]!.children).toEqual(
      first
    )
  })

  it('lists prompts, H2/H3 headings and code blocks — H4+ never surfaces', () => {
    const model = buildThreadModel([connectedTurn(0)])
    const kinds = model.items.map((item) => item.kind)
    expect(kinds).toEqual(['prompt', 'heading', 'code', 'heading'])
    expect(model.items.some((item) => item.kind === 'heading' && item.level === 4)).toBe(false)
    expect(model.items[1]?.label).toBe('Setup 0')
    expect(model.items[1]?.level).toBe(2)
    expect(model.items[3]?.level).toBe(3)
    // The skipped H4 block index (4) must not collide into a wrong id.
    expect(model.items.every((item) => item.id !== 'turn:0:block:4')).toBe(true)
  })

  it('infers code filenames from the leading filename comment', () => {
    expect(inferCodeFilename('// vite.config.ts\nexport default {}', 'ts')).toBe('vite.config.ts')
    expect(inferCodeFilename('# train.py\nimport torch', 'py')).toBe('train.py')
    expect(inferCodeFilename('/* styles.css */\nbody {}', 'css')).toBe('styles.css')
    expect(inferCodeFilename('print("no filename here")', 'py')).toBe(null)
    expect(inferCodeFilename('// not a path with spaces.ts\nx', 'ts')).toBe(null)
    // The rail code item carries the inferred filename.
    const model = buildThreadModel([connectedTurn(0)])
    const code = model.items.find((item) => item.kind === 'code')
    expect(code?.filename).toBe('vite.config.ts')
    expect(code?.language).toBe('ts')
  })

  it('handles pruned/virtualized turns without dropping them', () => {
    const turns: ThreadTurnInput[] = []
    for (let i = 0; i < 40; i++) turns.push(detachedTurn(i, 'old turn ' + String(i)))
    turns.push(connectedTurn(40))
    const model = buildThreadModel(turns)
    expect(model.turnCount).toBe(41)
    // Detached turns still surface a navigable prompt item (marked so).
    expect(model.items.filter((item) => item.detached).length).toBe(40)
    expect(model.items[0]?.anchor).toBeUndefined()
    expect(model.groups[0]!.children).toEqual([])
  })
})

describe('M60 — "100% of turns navigable regardless of virtualization"', () => {
  const turns: ThreadTurnInput[] = []
  for (let i = 0; i < 310; i++) {
    turns.push(i < 300 ? detachedTurn(i, 'turn ' + String(i)) : connectedTurn(i))
  }
  const model = buildThreadModel(turns)

  it('every turn ordinal owns a prompt item', () => {
    const prompts = model.items.filter((item) => item.kind === 'prompt')
    expect(prompts.length).toBe(310)
    expect(prompts.map((p) => p.turnOrdinal)).toEqual(Array.from({ length: 310 }, (_, i) => i))
  })

  it('nextPrompt walks the full 310-turn thread, across the detached head', () => {
    let at: string | undefined = 'turn:0'
    let steps = 0
    while (at !== undefined && steps < 400) {
      const next = nextPrompt(model, at)
      if (next === undefined) break
      at = next
      steps++
    }
    expect(steps).toBe(309)
    expect(at).toBe('turn:309')
  })

  it('prevPrompt walks back from the last connected turn into the detached head', () => {
    let at: string | undefined = 'turn:309'
    let steps = 0
    while (at !== undefined && steps < 400) {
      const prev = prevPrompt(model, at)
      if (prev === undefined) break
      at = prev
      steps++
    }
    expect(steps).toBe(309)
    expect(at).toBe('turn:0')
  })

  it('next/prev code block steps only over code items (headings skipped)', () => {
    const first = nextCodeBlock(model, undefined)
    expect(first).toBe('turn:300:block:2')
    const second = nextCodeBlock(model, first)
    expect(second).toBe('turn:301:block:2')
    expect(prevCodeBlock(model, second)).toBe('turn:300:block:2')
    expect(prevCodeBlock(model, first)).toBeUndefined()
    // No code blocks at all → undefined, never a throw.
    const bare = buildThreadModel([detachedTurn(0, 'only')])
    expect(nextCodeBlock(bare, undefined)).toBeUndefined()
  })

  it('navigation from an unknown id falls back to the first prompt', () => {
    expect(nextPrompt(model, 'turn:not-there')).toBe('turn:0')
    expect(nextPrompt(model, undefined)).toBe('turn:0')
    expect(prevPrompt(model, undefined)).toBe('turn:309')
  })

  it('the flattened id list has no duplicates (stable-key invariant)', () => {
    const ids = railIds(model)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(model.items.length)
  })
})

describe('M60 — collapsible rail and search within rail', () => {
  it('collapseRail hides the children of collapsed turns, keeps prompts', () => {
    const model = buildThreadModel([connectedTurn(0), connectedTurn(1)])
    const collapsed = collapseRail(model, new Set(['turn:0']))
    expect(collapsed.map((node) => node.id)).toEqual([
      'turn:0',
      'turn:1',
      'turn:1:block:1',
      'turn:1:block:2',
      'turn:1:block:3',
    ])
    expect(collapsed[0]?.depth).toBe(1)
    expect(collapsed[1]?.depth).toBe(1)
    expect(collapsed[2]?.depth).toBe(2)
    // Fully collapsed: prompts only.
    const all = collapseRail(model, new Set(['turn:0', 'turn:1']))
    expect(all.map((node) => node.id)).toEqual(['turn:0', 'turn:1'])
  })

  it('searchThreadItems matches labels and filenames case-insensitively, bounded', () => {
    const turns: ThreadTurnInput[] = []
    for (let i = 0; i < 50; i++) turns.push(connectedTurn(i))
    const model = buildThreadModel(turns)
    const hits = searchThreadItems(model, 'VITE.CONFIG', 100)
    expect(hits.length).toBe(50)
    expect(hits.every((hit: ThreadItem) => hit.kind === 'code')).toBe(true)
    // Bounded so a 1-char query over a huge thread cannot flood the rail.
    const flood = searchThreadItems(model, 'question', 5)
    expect(flood.length).toBe(5)
    expect(searchThreadItems(model, '   ')).toEqual([])
  })
})
