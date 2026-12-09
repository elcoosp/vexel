/**
 * M121 example — the citations and sources panel (pure layer).
 *
 * Walks the panel's data path over a realistic cited thread: the M49
 * citation blocks through the M60 turn source, the dedupe by normalized
 * URL (fragments stripped, fragment-only anchors skipped), the domain
 * grouping with the honest quality hints ("domain age not fetched" — no
 * automatic requests), the action decision table (ONLY the explicit
 * reader-view / dead-link actions are network ops) and both export
 * formats (the BibTeX braces stay balanced, the keys are stable ASCII).
 *
 * Run: node examples/citations.mts
 */
import type { ThreadTurnSource } from '../packages/extension/src/features/thread-model.ts'
import {
  citationsToBibtex,
  citationsToMarkdown,
  collectCitations,
  groupCitationsByDomain,
  planCitationAction,
  qualityHint,
} from '../packages/extension/src/features/citations.ts'

// 1. A realistic cited thread (the AI-Mode citation shapes).
const thread: readonly ThreadTurnSource[] = [
  {
    ordinal: 0,
    detached: false,
    prompt: 'How do I debounce a fetch call?',
    blocks: [
      { kind: 'text', text: 'Debounce the input, then fetch.', provenance: 'authoritative' },
      {
        kind: 'citation',
        text: 'MDN — debounce',
        href: 'https://developer.mozilla.org/docs/debounce',
        provenance: 'reconstructed',
      },
      {
        kind: 'citation',
        text: 'MDN — fetch',
        href: 'https://developer.mozilla.org/docs/fetch',
        provenance: 'reconstructed',
      },
      {
        kind: 'citation',
        text: 'MDN — debounce (repeat)',
        href: 'https://developer.mozilla.org/docs/debounce',
        provenance: 'reconstructed',
      },
    ],
  },
  {
    ordinal: 1,
    detached: false,
    prompt: null,
    blocks: [
      {
        kind: 'citation',
        text: 'MDN — fetch (fragment)',
        href: 'https://developer.mozilla.org/docs/fetch#section',
        provenance: 'reconstructed',
      },
      {
        kind: 'citation',
        text: 'insecure blog',
        href: 'http://old-blog.example.net/debounce',
        provenance: 'reconstructed',
      },
      {
        kind: 'citation',
        text: 'fragment anchor',
        href: '#local-anchor',
        provenance: 'reconstructed',
      },
    ],
  },
]

// 2. The extraction: dedupe by normalized URL, count occurrences.
const citations = collectCitations(thread)
console.log('extracted citations (' + String(citations.length) + ' distinct):')
for (const c of citations) {
  console.log('  ' + c.url)
  console.log('    ' + qualityHint(c) + ' · turns ' + c.turnOrdinals.join(','))
}

// 3. The panel's domain groups.
console.log('\ndomain groups:')
for (const g of groupCitationsByDomain(citations)) {
  console.log('  ' + g.domain + ' (' + String(g.citations.length) + ')')
}

// 4. "No automatic network fetching." — the action decision table.
console.log('\naction decision table:')
for (const action of [
  'open',
  'copy',
  'export-markdown',
  'export-bibtex',
  'reader',
  'dead-link',
] as const) {
  const plan = planCitationAction(action)
  console.log(
    '  ' +
      action.padEnd(16) +
      ' network=' +
      String(plan.network) +
      ' permission=' +
      String(plan.permission)
  )
}

// 5. "Export formats valid." — the Markdown bibliography and the BibTeX.
console.log('\nmarkdown bibliography:')
console.log(citationsToMarkdown(citations))
console.log('\nbibtex (first entry):')
console.log(citationsToBibtex(citations).split('\n\n')[0])

let depth = 0
for (const ch of citationsToBibtex(citations)) {
  if (ch === '{') depth += 1
  if (ch === '}') depth -= 1
}
console.log('\nbibTeX braces balanced:', depth === 0)
