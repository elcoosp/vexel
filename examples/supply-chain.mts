/**
 * M22 example — the reproducible supply-chain surface.
 *
 * Walks the three deterministic artifacts M22 adds, without any dependency:
 * 1. two builds of the same "dist tree" are byte-identical (and a shuffled
 *    input order does not change the bytes — sorted entries, fixed epoch);
 * 2. an intentionally unpinned workflow action is caught by the pin gate;
 * 3. a CycloneDX 1.5 SBOM rendered from a small synthetic pnpm-lock v9 graph,
 *    with a stable uuidv5 serialNumber and purl components.
 *
 * Run: node examples/supply-chain.mts
 */
import {
  buildDeterministicZip,
  readZipCentralDirectory,
} from '../packages/testkit/src/supply-chain/deterministic-zip.ts'
import { checkWorkflowPinning } from '../packages/testkit/src/supply-chain/workflow-pin.ts'
import { buildCycloneDxSbom, parsePnpmLockV9 } from '../packages/testkit/src/supply-chain/sbom.ts'

const enc = (text: string): Uint8Array => new TextEncoder().encode(text)

// 1. Deterministic store zip: same tree → same bytes.
const tree = [
  { name: 'manifest.json', data: enc('{"manifest_version":3,"name":"vexel"}') },
  { name: 'background.js', data: enc('export const boot = 1\n') },
  { name: 'chunks/content.js', data: enc('// ' + 'payload '.repeat(64) + '\n') },
]
const first = buildDeterministicZip(tree)
const second = buildDeterministicZip([...tree].reverse())
const identical = Buffer.from(first).equals(Buffer.from(second))
console.log('1. deterministic zip: two builds byte-identical =', identical)
if (!identical) throw new Error('deterministic zip broke: shuffled input changed the bytes')
const listing = readZipCentralDirectory(first).map((e) => e.name)
console.log('   archive entries (sorted, fixed 1980 epoch):', listing.join(', '))

// 2. Workflow pin gate: the unpinned self-test fixture is flagged.
const violations = checkWorkflowPinning([
  {
    path: 'fixture-unpinned.yml',
    content:
      'steps:\n  - uses: actions/checkout@' + 'a'.repeat(40) + '\n  - uses: evil/action@latest\n',
  },
])
console.log(
  '2. workflow pin gate:',
  violations.map((v) => `${v.action}@${v.ref} (${v.reason})`).join('; ')
)
if (violations.length !== 1 || violations[0]?.action !== 'evil/action') {
  throw new Error('pin gate missed the intentionally unpinned action')
}

// 3. CycloneDX SBOM over a synthetic lock graph.
const lockYaml = [
  "lockfileVersion: '9.0'",
  '',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  '      tiny-svg:',
  '        specifier: 3.1.0',
  '        version: 3.1.0',
  '',
  'packages:',
  '',
  '  tiny-svg@3.1.0:',
  '    resolution: {integrity: sha512-def}',
  '    dependencies:',
  '      foo-wm: 0.9.0',
  '',
  '  foo-wm@0.9.0:',
  '    resolution: {integrity: sha512-ghi}',
  '',
].join('\n')
const doc = buildCycloneDxSbom({
  root: { name: 'vexel', version: '0.3.0' },
  workspace: [{ name: '@vexel/extension', version: '0.3.0', path: 'packages/extension' }],
  lock: parsePnpmLockV9(lockYaml),
  licenses: { 'tiny-svg@3.1.0': 'MIT', 'foo-wm@0.9.0': 'Apache-2.0' },
})
console.log('3. CycloneDX SBOM:')
console.log('   serialNumber:', doc.serialNumber)
console.log(
  '   components:',
  doc.components
    .map((c) => c.purl + (c.licenses ? ' [' + c.licenses[0].license.id + ']' : ''))
    .join(', ')
)
const rootDeps = doc.dependencies.find((d) => d.ref === doc.metadata.component.purl)
console.log('   root dependsOn:', rootDeps?.dependsOn.join(', '))
