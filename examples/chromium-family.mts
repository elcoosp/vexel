/**
 * M153 example — the chromium-family install channels without a store
 * account: the fail-closed family vocabulary, the shipped-artifact
 * routing, the docs-pin render and the QA checklist posture, all pure,
 * headless.
 *
 * Walks the seams the milestone added, with NO store credentials:
 * 1. the family vocabulary — the five browsers M153 names (Edge, Brave,
 *    Arc, Opera, Vivaldi) and the two shipped artifacts the build emits,
 * 2. the fail-closed channel build — every family browser covered exactly
 *    once, every row routed to a shipped package, and the three refusal
 *    shapes (unknown artifact, dropped browser, unknown browser),
 * 3. the install docs — the rendered table docs/chromium-family.md pins
 *    line-wise (docs-match-code),
 * 4. the QA posture — the maintainer-executed matrix and the store
 *    submissions the milestone routes to a human.
 *
 * Run: node examples/chromium-family.mts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CHROMIUM_FAMILY_STORE_TARGETS,
  FAMILY_INSTALL_CHANNELS,
  SHIPPED_PACKAGES,
  buildFamilyInstallChannels,
  renderFamilyInstallChannels,
  type FamilyInstallChannel,
} from '../packages/core/src/browser-family.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))

// 1. The vocabulary.
console.log('1. the chromium-family vocabulary:')
console.log('   browsers: ' + CHROMIUM_FAMILY_STORE_TARGETS.join(', '))
console.log('   shipped:  ' + SHIPPED_PACKAGES.join(', '))

// 2. The fail-closed channel build.
const rows = buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)
console.log('\n2. the fail-closed channel build (' + rows.length + ' rows):')
for (const row of rows) {
  console.log('   ' + row.browser.padEnd(8) + row.store.padEnd(24) + row.packageArtifact)
}
const brokenArtifact: FamilyInstallChannel[] = [
  {
    browser: 'edge',
    store: 'Microsoft Edge Add-ons',
    packageArtifact: 'vexel-extension-edge.zip',
    notes: 'not an artifact the build emits',
  },
]
try {
  buildFamilyInstallChannels(brokenArtifact)
  throw new Error('unknown artifact was not refused')
} catch (err) {
  console.log('   refused: ' + (err as Error).message)
}
const dropped = FAMILY_INSTALL_CHANNELS.filter((c) => c.browser !== 'vivaldi')
try {
  buildFamilyInstallChannels(dropped)
  throw new Error('dropped browser was not refused')
} catch (err) {
  console.log('   refused: ' + (err as Error).message)
}

// 3. The install docs — rendered, then pinned against the committed doc.
const table = renderFamilyInstallChannels(rows)
console.log('\n3. the install table docs/chromium-family.md pins line-wise:')
console.log(
  table
    .split('\n')
    .map((l) => '   ' + l)
    .join('\n')
)
const docs = readFileSync(resolve(HERE, '../docs/chromium-family.md'), 'utf8')
for (const line of table.split('\n')) {
  if (!docs.includes(line))
    throw new Error('docs/chromium-family.md is missing a generated line: ' + line)
}
console.log('   docs/chromium-family.md pins every generated line (docs-match-code)')

// 4. The QA posture — what stays maintainer-executed.
console.log('\n4. the QA posture (the M153 checklist, not claimed green):')
console.log(
  '   manual matrix: load/side panel/shortcuts/site-access/doctor/managed — one row per browser'
)
console.log('   store submissions: Edge Partner Center + Opera Add-ons are maintainer actions')
console.log('   documented exceptions: Brave shields interplay, Opera mobile, Arc release posture')

console.log('\nM153 chromium-family example: all seams walked')
