/**
 * M22 budget bench — cost of the supply-chain gates.
 *
 * The gates run on every CI job, so their cost is a budget like any other:
 * - deterministic zip assembly of a representative dist tree (~60 entries),
 * - the CycloneDX SBOM build over a synthetic v9 lockfile graph,
 * - the workflow pin scan over three workflow-shaped files.
 *
 * Budgets (reported, not asserted — CI wall-clock is the enforcement point):
 * zip assembly ≤ 5 ms p95 for 60 entries, SBOM build ≤ 10 ms p95, pin scan
 * ≤ 1 ms p95 for 3 files.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/supply-chain.bench.ts`.
 */
import { buildDeterministicZip } from '../src/supply-chain/deterministic-zip.ts'
import { buildCycloneDxSbom, parsePnpmLockV9 } from '../src/supply-chain/sbom.ts'
import { checkWorkflowPinning } from '../src/supply-chain/workflow-pin.ts'

const ITERATIONS = 400

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function measure(label: string, fn: () => void, budgetMs: number): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? '✓' : '✗ OVER'
  console.log(`${verdict} ${label}: p95 ${p.toFixed(3)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

// Representative dist tree: ~60 JS/CSS/JSON files of varying size.
const entries: { name: string; data: Uint8Array }[] = []
for (let i = 0; i < 60; i++) {
  const body = (
    '/* vexel chunk ' +
    i +
    ' */\n' +
    'export const x' +
    i +
    ' = "' +
    'v'.repeat(220) +
    '";\n'
  ).repeat(4)
  entries.push({
    name: (i % 3 === 0 ? 'assets/chunk-' : 'chunks/part-') + i + '.js',
    data: new TextEncoder().encode(body),
  })
}
entries.push({
  name: 'manifest.json',
  data: new TextEncoder().encode('{"manifest_version":3,"name":"vexel"}'),
})
measure('deterministic zip (61 entries)', () => void buildDeterministicZip(entries), 5)

// Synthetic v9 lockfile: 2 importers, 120 packages in a shallow chain.
const lockLines: string[] = [
  "lockfileVersion: '9.0'",
  '',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
]
for (let i = 0; i < 40; i++) {
  lockLines.push('      pkg-' + i + ':', '        specifier: ^1.0.0', '        version: 1.0.0')
}
lockLines.push('', 'packages:', '')
for (let i = 0; i < 120; i++) {
  lockLines.push(
    '  pkg-' + i + '@1.0.0:',
    '    resolution: {integrity: sha512-fake' + i + '}',
    '    dependencies:'
  )
  lockLines.push('      dep-' + i + ': 2.0.0')
  lockLines.push(
    '',
    '  dep-' + i + '@2.0.0:',
    '    resolution: {integrity: sha512-dep' + i + '}',
    ''
  )
}
const lock = parsePnpmLockV9(lockLines.join('\n'))
const sbomInput = {
  root: { name: 'vexel', version: '0.3.0' },
  workspace: [{ name: '@vexel/extension', version: '0.3.0', path: 'packages/extension' }],
  lock,
  licenses: {},
}
measure('CycloneDX SBOM build (240 keys)', () => void buildCycloneDxSbom(sbomInput), 10)

// Workflow pin scan: three workflow-sized files with pinned + local actions.
const workflow = [
  'jobs:',
  '  test:',
  '    steps:',
  '      - uses: actions/checkout@' + '1'.repeat(40) + ' # v4',
  '      - uses: pnpm/action-setup@' + '2'.repeat(40) + ' # v5',
  '      - uses: ./.github/actions/local',
  '      - run: pnpm test',
].join('\n')
const files = [1, 2, 3].map((n) => ({ path: 'wf' + n + '.yml', content: workflow }))
measure('workflow pin scan (3 files)', () => void checkWorkflowPinning(files), 1)

console.log('M22 supply-chain bench done.')
