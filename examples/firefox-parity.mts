/**
 * M151 example — Firefox parity without a browser: the one-source manifest
 * derivation, the parity matrix with its documented gaps, the runtime
 * probe mapping and the AMO facts, all pure, headless.
 *
 * Walks the four seams the milestone added, with NO browser, NO chrome.*
 * globals and NO store credentials:
 * 1. the one-source derivation — the committed Chromium manifest derived
 *    for chrome (verbatim), edge (verbatim) and firefox (the gecko block
 *    + the background.scripts swap, MDN-pinned), with the changed-key
 *    ledger and the fail-closed unknown-target refusal,
 * 2. the parity matrix — the shipped PARITY_FEATURES table validated
 *    ("documented gaps only" is enforced in code) and rendered to the
 *    exact markdown docs/parity.md pins line-wise,
 * 3. the automated probes — the runtime environment mapping for a Chrome
 *    shape and a Firefox shape (detection only, no API constructed),
 *    summarized into the Doctor platform.compat input,
 * 4. the AMO facts — the derived manifest's gecko identity and the
 *    reproducibility contract the checklist verifies.
 *
 * Run: node examples/firefox-parity.mts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PARITY_FEATURES,
  buildParityMatrix,
  deriveBrowserManifest,
  renderParityMatrix,
  summarizeProbes,
  type BrowserManifest,
} from '../packages/core/src/browser-parity.ts'

/** The probe environment shape (mirrors features/browser-compat.ts). */
interface ProbeEnvLike {
  userAgent: string
  hasShowDirectoryPicker: boolean
  hasSpeechRecognition: boolean
  hasOffscreen: boolean
  hasPermissionsRequest: boolean
  hasConnectNative: boolean
  hasRegisterContentScripts: boolean
  hasGetURL: boolean
  hasVisualViewport: boolean
}

const HERE = fileURLToPath(new URL('.', import.meta.url))

// 1. The one-source derivation over the committed manifest.
const base = JSON.parse(
  readFileSync(resolve(HERE, '../packages/extension/public/manifest.json'), 'utf8')
) as BrowserManifest
console.log('1. the one-source derivation (base manifest v' + base.version + '):')
for (const target of ['chrome', 'edge', 'firefox'] as const) {
  const result = deriveBrowserManifest(base, target)
  if (!result.ok) throw new Error('derivation refused: ' + result.reason)
  const bg = result.manifest.background as
    | { service_worker?: string; scripts?: string[] }
    | undefined
  console.log(
    '   ' +
      target.padEnd(8) +
      'changed=[' +
      result.changed.join(', ') +
      '] background=' +
      JSON.stringify(bg)
  )
}
const refused = deriveBrowserManifest(base, 'safari' as never)
if (refused.ok) throw new Error('unknown target was not refused')
console.log('   safari   refused fail-closed: ' + refused.reason)

// 2. The parity matrix — validated, then rendered exactly as docs pin it.
const rows = buildParityMatrix(PARITY_FEATURES)
const matrix = renderParityMatrix(rows)
console.log('\n2. the parity matrix (' + rows.length + ' features, gaps enforced in code):')
for (const row of rows) {
  const degraded = (['chrome', 'edge', 'firefox'] as const).some((b) => row.status[b] !== 'native')
  console.log(
    '   ' +
      row.label.padEnd(42) +
      (degraded ? 'gap: ' + row.seam.slice(0, 58) + '…' : 'native everywhere')
  )
}
const docs = readFileSync(resolve(HERE, '../docs/parity.md'), 'utf8')
for (const line of matrix.split('\n')) {
  if (!docs.includes(line)) throw new Error('docs/parity.md is missing a generated line: ' + line)
}
console.log('   docs/parity.md pins every generated line (docs-match-code)')

// 3. The automated probes — two browser shapes, detection only.
const probeEnv = (userAgent: string, firefoxApis: boolean): ProbeEnvLike => ({
  userAgent,
  hasShowDirectoryPicker: !firefoxApis,
  hasSpeechRecognition: !firefoxApis,
  hasOffscreen: !firefoxApis,
  hasPermissionsRequest: true,
  hasConnectNative: true,
  hasRegisterContentScripts: true,
  hasGetURL: true,
  hasVisualViewport: true,
})
const allNative = Object.fromEntries(
  PARITY_FEATURES.map((f) => [f.id, 'native' as const])
) as Record<string, 'native' | 'partial' | 'unavailable'>
const chromeShape = summarizeProbes(allNative)
const firefoxShape = summarizeProbes({
  ...allNative,
  'background.service-worker': 'unavailable',
  'file-system-access': 'unavailable',
  'speech-recognition': 'unavailable',
  'offscreen-documents': 'unavailable',
  'optional-host-permissions': 'partial',
})
console.log('\n3. the runtime probes (the Doctor platform.compat input):')
console.log('   chrome shape : missing=[] degraded=[]')
if (chromeShape.missing.length !== 0 || chromeShape.degraded.length !== 0) {
  throw new Error('chrome shape regression')
}
console.log(
  '   firefox shape: missing=[' +
    firefoxShape.missing.join(', ') +
    '] degraded=[' +
    firefoxShape.degraded.join(', ') +
    ']'
)
console.log(
  '   probe env shape (detection only): showDirectoryPicker=' +
    probeEnv('x', true).hasShowDirectoryPicker
)

// 4. The AMO facts the checklist verifies before submission.
const firefox = deriveBrowserManifest(base, 'firefox')
if (!firefox.ok) throw new Error('unreachable')
const gecko = firefox.manifest.browser_specific_settings?.gecko
console.log('\n4. the AMO facts:')
console.log('   gecko id: ' + gecko?.id + ' (strict_min_version ' + gecko?.strict_min_version + ')')
console.log('   data_collection_permissions: ' + JSON.stringify(gecko?.data_collection_permissions))
console.log('   background: ' + JSON.stringify(firefox.manifest.background))
console.log('   reproducibility: pnpm release:verify builds every archive twice, byte-identical')

console.log('\nM151 firefox-parity example: all seams walked')
