/**
 * M137 example — the reading decision layer without a browser.
 *
 * Drives the pure tables the reading card shares: the outline builder over
 * the M60 turn sources ("Outline generation from headings/semantic."),
 * the three extractors ("Extractors for TODOs, commands (display only),
 * links."), the TL;DR decision table with the bundled heuristic engine
 * ("Action bar per answer with local summarization." — "Actions work
 * offline."), the reply sanitizer ("Summaries labeled as generated."),
 * the digest export ("Copy/insert results.") and the keyboard table.
 *
 * A real deployment wires the card to the M105 ai.run seam (the on-device
 * tier) with this exact heuristic fallback; this example runs the
 * identical pure path with no tier at all.
 *
 * Run: node examples/reading-mode.mts
 */
import {
  buildReadingOutline,
  buildTldrPrompt,
  collectTldrSource,
  exportReadingMarkdown,
  extractReadingItems,
  heuristicTldr,
  planReadingAction,
  planTldr,
  sanitizeTldrReply,
  type ThreadTurnSource,
} from '../packages/extension/src/features/reading-mode.ts'

const ANSWER: ThreadTurnSource = {
  ordinal: 0,
  detached: false,
  prompt: 'How do I ship the migration?',
  blocks: [
    { kind: 'heading', text: 'Migration plan', level: 2 },
    {
      kind: 'text',
      text:
        'Ship the schema change first, then flip the feature flag. ' +
        'TODO: rotate the signing key before Friday. ' +
        'See https://docs.example/migrations for the rollout order.',
    },
    {
      kind: 'list',
      text: '- [x] Snapshot the database\n- [ ] Run the backfill script\n- [ ] TODO: announce the window',
    },
    {
      kind: 'code',
      text: '# apply the schema change\nvexel migrate apply --plan rollout\n\nvexel migrate status',
      language: 'bash',
    },
    { kind: 'citation', text: 'Vexel migration guide', href: 'https://docs.example/guide' },
  ],
}

// 1. The outline (jump-addressable, code labeled by the M60 rule).
const outline = buildReadingOutline([ANSWER])
console.log('Outline:')
for (const entry of outline.entries) {
  console.log(
    `  [${entry.kind}${entry.kind === 'heading' ? ' h' + String(entry.level ?? 2) : ''}]`,
    entry.label.padEnd(28),
    `turn ${entry.turnOrdinal} block ${entry.blockIndex}`
  )
}

// 2. The three extractors.
const items = extractReadingItems([ANSWER])
console.log('\nExtracted:')
for (const item of items) {
  console.log(
    `  [${item.kind}${item.kind === 'command' ? ' display-only' : ''}]`,
    item.text.padEnd(44),
    item.detail ?? ''
  )
}

// 3. The TL;DR decision table: tier off → the bundled heuristic.
const plan = planTldr(ANSWER, { aiEnabled: false, governorOk: true })
console.log('\nTL;DR plan:', plan.kind)
if (plan.kind === 'heuristic') {
  const verdict = heuristicTldr(plan)
  console.log(`  [generated — ${verdict.engine} engine]`, verdict.text.slice(0, 120) + '…')
}

// 4. The on-device tier's prompt (what ai.run would carry) and the reply
//    sanitizer (the reply never lands raw).
const aiPlan = planTldr(ANSWER, { aiEnabled: true, governorOk: true })
if (aiPlan.kind === 'ai') {
  console.log('\nPrompt head:', buildTldrPrompt(aiPlan.input).split('\n').slice(0, 3).join(' '))
}
const raw =
  'Sure! Here is the summary:\n\n## Summary\n\n- Ship the schema change first.\n- Rotate the signing key.\n\nLet me know!'
console.log('Sanitized reply:', sanitizeTldrReply(raw, 2))

// 5. The digest export.
const md = exportReadingMarkdown({
  turnOrdinal: 0,
  tldr: heuristicTldr({
    kind: 'heuristic',
    input: collectTldrSource(ANSWER),
    maxSentences: 5,
    turnOrdinal: 0,
  }),
  outline,
  items,
})
console.log('\nDigest (head):')
console.log(md.split('\n').slice(0, 10).join('\n'))

// 6. The keyboard table.
console.log('\nKeyboard:')
const state = { tab: 'tldr' as const, itemAt: 0, itemCount: 3 }
for (const key of ['ArrowRight', 'j', 'c', 'Escape', 'x']) {
  console.log('  ' + JSON.stringify(key).padEnd(14), JSON.stringify(planReadingAction(state, key)))
}
