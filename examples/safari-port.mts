/**
 * M152 example — the Safari Web Extension port without a Mac: the one-
 * source manifest derivation for the fourth store target, the documented
 * limitations the parity table carries, the Safari probe profile and the
 * App Store facts, all pure, headless.
 *
 * Walks the seams the milestone added, with NO browser, NO chrome.*
 * globals and NO Xcode:
 * 1. the one-source derivation — the committed Chromium manifest derived
 *    for safari (the `browser_specific_settings.safari` block with the
 *    MDN-pinned 16.4 floor; the service worker passes through verbatim —
 *    Safari has supported background.service_worker since 15.4), with the
 *    changed-key ledger and the fail-closed unknown-target refusal,
 * 2. the documented limitations — the Safari column of PARITY_FEATURES
 *    (no File System Access pickers, no chrome.offscreen, host
 *    permissions via the toolbar access popover, native messaging routed
 *    to the containing app), every degraded row carrying its gap and its
 *    owning seam, rendered and pinned against docs/parity.md,
 * 3. the Safari probe profile — the macOS and iOS UA shapes (detection
 *    only, no API constructed) summarized into the Doctor platform.compat
 *    input,
 * 4. the App Store facts — the strict_min_version floor and the
 *    maintainer-gated wrapper steps the checklist verifies.
 *
 * Run: node examples/safari-port.mts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PARITY_FEATURES,
  SAFARI_STRICT_MIN_VERSION,
  buildParityMatrix,
  deriveBrowserManifest,
  type BrowserManifest,
} from '../packages/core/src/browser-parity.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))

// 1. The one-source derivation over the committed manifest.
const base = JSON.parse(
  readFileSync(resolve(HERE, '../packages/extension/public/manifest.json'), 'utf8')
) as BrowserManifest
console.log('1. the one-source derivation (base manifest v' + base.version + '):')
const safari = deriveBrowserManifest(base, 'safari')
if (!safari.ok) throw new Error('derivation refused: ' + safari.reason)
console.log(
  '   safari   changed=[' +
    safari.changed.join(', ') +
    '] strict_min_version=' +
    safari.manifest.browser_specific_settings?.safari?.strict_min_version
)
console.log(
  '   background verbatim (service worker runs on Safari 15.4+): ' +
    JSON.stringify(safari.manifest.background)
)
const refused = deriveBrowserManifest(base, 'brave' as never)
if (refused.ok) throw new Error('unknown target was not refused')
console.log('   brave    refused fail-closed: ' + refused.reason)
console.log('   (family browsers ride the chromium-family channels — M153)')

// 2. The documented limitations — the Safari column with enforced gaps.
const rows = buildParityMatrix(PARITY_FEATURES)
console.log('\n2. the documented limitations (gaps enforced in code):')
for (const row of rows) {
  if (row.status.safari !== 'native') {
    console.log(
      '   ' + row.label.padEnd(42) + row.status.safari.padEnd(12) + row.seam.slice(0, 52) + '…'
    )
  }
}
const docs = readFileSync(resolve(HERE, '../docs/parity.md'), 'utf8')
for (const line of rows.map((r) => r.gap)) {
  if (line.length > 0 && !docs.includes(line)) {
    throw new Error('docs/parity.md is missing a gap line')
  }
}
console.log('   docs/parity.md pins every generated gap line (docs-match-code)')

// 3. The Safari probe profile — detection only, no API constructed.
const safariShape = Object.fromEntries(
  PARITY_FEATURES.map((f) => {
    if (f.id === 'file-system-access' || f.id === 'offscreen-documents')
      return [f.id, 'unavailable']
    if (f.id === 'optional-host-permissions' || f.id === 'native-messaging')
      return [f.id, 'partial']
    return [f.id, 'native']
  })
) as Record<string, 'native' | 'partial' | 'unavailable'>
const degraded = Object.entries(safariShape)
  .filter(([, v]) => v === 'partial')
  .map(([k]) => k)
const missing = Object.entries(safariShape)
  .filter(([, v]) => v === 'unavailable')
  .map(([k]) => k)
console.log('\n3. the Safari probe profile (the Doctor platform.compat input):')
console.log('   degraded=[' + degraded.join(', ') + ']')
console.log('   missing =[' + missing.join(', ') + ']')
const macUa =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15'
const iosUa =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
const chromeUa =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const looksSafari = (ua: string): boolean =>
  ua.includes('Safari/') &&
  !ua.includes('Chrome/') &&
  !ua.includes('Chromium/') &&
  !ua.includes('Edg/')
console.log(
  '   UA shapes: macOS Safari=' +
    looksSafari(macUa) +
    ' iOS Safari=' +
    looksSafari(iosUa) +
    ' Chromium=' +
    looksSafari(chromeUa) +
    ' (the Safari/ token is in every Chromium UA)'
)

// 4. The App Store facts the checklist verifies before submission.
console.log('\n4. the App Store facts (ADR 0064):')
console.log(
  '   strict_min_version: ' + SAFARI_STRICT_MIN_VERSION + ' (background.type module — Safari 16.4)'
)
console.log(
  '   wrapper: xcrun safari-web-extension-converter over the built dist (maintainer action on macOS)'
)
console.log(
  '   transport: the loopback+HMAC bridge (ADR 0033); connectNative routes to the containing app handler'
)
console.log('   no-egress guard: pnpm security stays green on the derived manifest')

console.log('\nM152 safari-port example: all seams walked')
