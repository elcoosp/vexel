/**
 * M60 example — the thread model and the navigation rail v2.
 *
 * Walks the pure seams the milestone added, with NO live page and no DOM:
 * 1. the outline — prompts, H2/H3 sections and code blocks with filenames
 *    built from the adapter's M49 response-model turn shape (and, for
 *    detached turns, the M59 plain-text index shape),
 * 2. the stable IDs — `vexel-turn-<n>` / `vexel-turn-<n>-block-<m>` keyed
 *    on the thread ordinal, so rail rows reconcile across refreshes,
 * 3. the "100% of turns navigable" contract — detached turns carry
 *    first-class entries sourced from the turn index,
 * 4. the search-within-rail filter,
 * 5. the keyboard navigation decision table — next/prev prompt and
 *    next/prev code block.
 *
 * The DOM shell that renders this outline lives in
 * packages/extension/src/features/thread-rail.ts (observer-driven, no
 * timers). Run: node examples/thread-rail.mts
 */
import {
  buildThreadOutline,
  resolveRailNavigation,
  searchRail,
  threadBlockId,
  threadTurnId,
  type ThreadTurnSource,
} from '../packages/extension/src/features/thread-model.ts'

function source(partial: Partial<ThreadTurnSource> & { ordinal: number }): ThreadTurnSource {
  return { detached: false, prompt: null, blocks: [], ...partial }
}

// The shape the rail maps from: live turns mirror the adapter's
// `responseModel()` turns; detached turns carry one index-text block.
const turns: ThreadTurnSource[] = [
  source({ ordinal: 0, prompt: 'How do I configure vite?' }),
  source({
    ordinal: 1,
    blocks: [
      { kind: 'text', text: 'Start from the config file.' },
      { kind: 'heading', text: 'Plugins', level: 2 },
      { kind: 'code', text: '// vite.config.ts\nexport default { plugins: [] }', language: 'ts' },
      { kind: 'heading', text: 'Build target', level: 3 },
      { kind: 'code', text: '# scripts/build.py\nprint(1)', language: 'python' },
    ],
  }),
  // A detached turn (the ≥ 300-turn last resort): children off-DOM, text
  // from the M59 plain-text index.
  source({
    ordinal: 2,
    detached: true,
    blocks: [{ kind: 'text', text: 'Old detached turn about the chunk strategy' }],
  }),
  source({
    ordinal: 3,
    prompt: 'Second question',
    blocks: [{ kind: 'text', text: 'Plain answer.' }],
  }),
]

console.log('1. the outline (prompts, H2/H3, code blocks with filenames)')
{
  const outline = buildThreadOutline(turns)
  for (const entry of outline.entries) {
    const depth = entry.blockIndex === null ? 1 : 2
    console.log(
      '   ' +
        '  '.repeat(depth - 1) +
        '[' +
        entry.kind +
        '] ' +
        entry.label +
        '  (id ' +
        entry.id +
        (entry.detached ? ', detached' : '') +
        ')'
    )
  }
  console.log(
    '   turns: ' + String(outline.turnCount) + ', code blocks: ' + String(outline.codeBlockCount)
  )
}

console.log('2. the stable IDs (keyed on the thread ordinal)')
{
  console.log('   turn 1: ' + threadTurnId(1))
  console.log('   turn 1, block 2: ' + threadBlockId(1, 2))
}

console.log('3. 100% of turns navigable (detached turns included)')
{
  const outline = buildThreadOutline(turns)
  const covered = new Set(outline.entries.map((entry) => entry.turnOrdinal))
  console.log(
    '   covered ordinals: ' +
      [...covered].join(', ') +
      ' — detached entry: ' +
      JSON.stringify(outline.entries.find((entry) => entry.detached)?.label)
  )
}

console.log('4. search within rail')
{
  const outline = buildThreadOutline(turns)
  for (const hit of searchRail(outline, 'build')) {
    console.log('   hit: [' + hit.kind + '] ' + hit.label + ' @ ' + hit.id)
  }
}

console.log('5. the keyboard navigation decision table')
{
  const outline = buildThreadOutline(turns)
  let current: string | null = null
  for (const command of ['next', 'next-prompt', 'next-code', 'prev-code', 'next-prompt'] as const) {
    const target = resolveRailNavigation(outline, current, command)
    console.log(
      '   ' +
        command.padEnd(12) +
        ' → ' +
        (target ? target.id + ' (' + target.label + ')' : 'boundary')
    )
    if (target) current = target.id
  }
}

console.log('\nThe DOM shell (features/thread-rail.ts) renders this outline in the')
console.log('page, refreshed by the M10 observer hub — no fixed-delay timers.')
