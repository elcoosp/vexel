/**
 * M175 example — the documentation platform: build the versioned site in
 * memory, answer a search query, and run the cookbook.
 *
 * The generator script (`scripts/generate-docs-site.ts`) writes the same
 * build to docs/site/; here it stays in memory to show the seam: live
 * registries → references → site files → search index → recipes.
 *
 * Run: node examples/docs-platform.mts
 */
import { buildCoreSiteInput } from '../packages/testkit/src/docs-platform/compose.ts'
import { buildDocsSite, SITE_BYTE_BUDGET } from '../packages/testkit/src/docs-platform/site.ts'
import { buildSearchIndex, searchIndex } from '../packages/testkit/src/docs-platform/search.ts'
import { runCookbook } from '../packages/testkit/src/docs-platform/cookbook.ts'

const input = buildCoreSiteInput()
console.log('== M175 docs platform ==')
console.log('references (generated from the live registries):')
for (const reference of input.references) {
  console.log(
    '  ' + reference.id + ': ' + reference.entries.length + ' entries from ' + reference.source
  )
}
console.log('archived versions:', input.archived.map((v) => 'v' + v.version).join(', ') || '(none)')

const files = buildDocsSite(input)
let total = 0
for (const content of files.values()) total += new TextEncoder().encode(content).length
console.log('\nsite files (' + files.size + '):')
for (const name of files.keys()) console.log('  /' + name)
console.log('total bytes: ' + total + ' / budget ' + SITE_BYTE_BUDGET)

const index = buildSearchIndex(input.searchDocuments())
const hits = searchIndex(index, 'fs.read', 3)
console.log('\nsearch "fs.read" →')
for (const hit of hits) console.log('  ' + hit.title + ' (score ' + hit.score + ') → ' + hit.url)

console.log('\ncookbook (every recipe runs in CI):')
const report = await runCookbook()
console.log('  ' + report.passed + '/' + report.total + ' recipes executed cleanly')
for (const failure of report.failures) console.log('  FAIL ' + failure.id + ': ' + failure.error)
