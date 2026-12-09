/**
 * M123 example — the conversation branch tree without a browser.
 *
 * Drives the pure seam the background route, the panel and the tests
 * share: normalizeBranchUrl (the URL-state seam — volatile parameters
 * dropped, the grouping key stable), buildBranchTree over library
 * captures (families, the prompt trie with chain compression, fork
 * points, leaf previews), planBranchNavigation (the keyboard decision
 * table) and planBranchAction (favorite/prune/annotate routed onto the
 * M108 library seams — the library IS the persistence). The budgets are
 * measured by packages/extension/bench/branch-tree.bench.ts.
 *
 * Run: node examples/branch-tree.mts
 */
import {
  buildBranchTree,
  normalizeBranchUrl,
  planBranchAction,
  planBranchNavigation,
  type BranchThreadInput,
} from '../packages/extension/src/features/branch-tree.ts'

// 1. The URL-state seam ("Detect branch points via adapter and URL state.").
console.log('normalizeBranchUrl:')
const urlA = 'https://www.google.com/search?q=locks&udm=50&session=abc#later'
const urlB = 'https://www.google.com/search?udm=50&q=locks'
console.log('  volatile params dropped :', normalizeBranchUrl(urlA))
console.log('  stable across order     :', normalizeBranchUrl(urlA) === normalizeBranchUrl(urlB))
console.log('  non-http fail-closed    :', normalizeBranchUrl('ftp://example.test/file'))

// 2. The captures (the M108 library's shape projected onto BranchThreadInput).
const captures: readonly BranchThreadInput[] = [
  {
    id: 'cap-a',
    title: 'Variant A',
    capturedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    sourceUrl: 'https://www.google.com/search?q=locks&udm=50&session=abc',
    pinned: true,
    turnPrompts: ['Explain locks.', 'Compare mutex and spinlock.', 'Show the spinlock code.'],
    preview: 'The spinlock variant answers with a CAS loop.',
  },
  {
    id: 'cap-b',
    title: 'Variant B',
    capturedAt: 1_700_000_100_000,
    updatedAt: 1_700_000_100_000,
    sourceUrl: 'https://www.google.com/search?udm=50&q=locks',
    pinned: false,
    turnPrompts: ['Explain locks.', 'Compare mutex and spinlock.', 'Show the mutex code.'],
    preview: 'The mutex variant answers with a lock table.',
  },
  {
    id: 'cap-c',
    title: 'Standalone conversation',
    capturedAt: 1_700_000_200_000,
    updatedAt: 1_700_000_200_000,
    sourceUrl: 'https://www.google.com/search?udm=50&q=solo',
    pinned: false,
    turnPrompts: ['Solo conversation.'],
    preview: 'A conversation without forks.',
  },
]

// 3. The tree ("Tree matches actual history on fixtures.").
const tree = buildBranchTree(captures)
console.log(
  '\nTree (' + String(tree.familyCount) + ' families, ' + String(tree.leafCount) + ' leaves):'
)
for (const node of tree.nodes) {
  const indent = '  '.repeat(node.depth + 1)
  const kind = node.kind === 'leaf' ? 'leaf ' : node.kind === 'fork' ? 'fork ' : 'root '
  const favorite = node.favorite ? ' ★' : ''
  console.log(indent + '[' + kind + '] ' + node.label + favorite)
  if (node.preview !== '') console.log(indent + '       ' + node.preview)
}

// 4. The navigation table ("Navigation correct.").
console.log('\nNavigation from the root:')
let current = planBranchNavigation(tree.nodes, null, 'next')
let steps = 0
while (current !== null && steps < 8) {
  console.log(
    '  step ' + String(steps + 1) + ': [' + current.kind + '] ' + current.label.slice(0, 48)
  )
  current = planBranchNavigation(tree.nodes, current.id, 'next')
  steps++
}

// 5. The action routing (favorite/prune/annotate ride `library.act`).
const leaf = tree.nodes.find((node) => node.kind === 'leaf' && node.threadId === 'cap-b')!
console.log('\nActions for the leaf ' + leaf.label + ':')
console.log('  favorite :', JSON.stringify(planBranchAction(leaf, 'favorite')))
console.log('  prune    :', JSON.stringify(planBranchAction(leaf, 'prune')))
console.log('  annotate :', JSON.stringify(planBranchAction(leaf, 'annotate', 'The mutex rewrite')))
console.log('  jump     :', JSON.stringify(planBranchAction(leaf, 'jump')))
