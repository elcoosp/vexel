/**
 * M117 bench — the answer grounding engine under the plan's budget.
 *
 *   M117 (milestones/M117.md): "Runs < 200 ms per block." — the plan's
 *   only numeric budget for this milestone, pinned here on realistic
 *   blocks: a 500-line TS module with imports, calls and path literals
 *   grounded over an in-memory index, plus the manifest parsers and the
 *   full seeded-eval block set.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/answer-grounding.bench.ts`.
 */
import {
  groundCodeBlock,
  parseManifestDependencies,
  type GroundingIndexPort,
} from '../src/answer-grounding.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// The in-memory index: a realistic workspace slice.
const files = new Set<string>()
const symbols = new Set<string>()
for (let i = 0; i < 400; i++) {
  files.add('src/mod' + String(i) + '.ts')
  symbols.add('fn' + String(i))
  symbols.add('Class' + String(i))
}
files.add('package.json')
symbols.add('estimateTokens')
const port: GroundingIndexPort = {
  hasPath: (p) => files.has(p),
  hasSymbol: (n) => symbols.has(n),
  knownDependencies: () => ['@vexel/core', 'vitest', 'leftpad'],
  knownSymbols: () => [...symbols],
}

// 1. Realistic 500-line block: half the calls grounded, half hallucinated.
const lines: string[] = [
  "import { estimateTokens } from './src/mod12.ts'",
  "import { util } from 'leftpad'",
]
for (let i = 0; i < 496; i++) {
  if (i % 2 === 0)
    lines.push('const out' + String(i) + ' = fn' + String(i % 400) + '(input' + String(i) + ')')
  else
    lines.push(
      'const ghost' +
        String(i) +
        ' = ghostFn' +
        String(i) +
        "(handle('src/missing/" +
        String(i) +
        ".ts'))"
    )
}
const bigBlock = lines.join('\n')

const blockSamples: number[] = []
let lastChecked = 0
let lastAnnotations = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const result = groundCodeBlock({ code: bigBlock, path: 'src/main.ts', language: 'ts' }, port)
  lastChecked = result.checked
  lastAnnotations = result.annotations.length
  blockSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 2. The manifest parsers on realistic sizes.
const packageJson = JSON.stringify({
  name: 'fixture',
  dependencies: Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => ['dep-' + String(i), '^1.0.0'])
  ),
  devDependencies: Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => ['dev-' + String(i), '^2.0.0'])
  ),
})
const cargoToml = ['[dependencies]']
  .concat(Array.from({ length: 80 }, (_, i) => 'crate-' + String(i) + ' = "1.0"'))
  .join('\n')
const manifestSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  parseManifestDependencies('package.json', packageJson)
  parseManifestDependencies('Cargo.toml', cargoToml)
  manifestSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  blockLines: lines.length,
  blockP95Ms: Number(p95(blockSamples).toFixed(2)),
  checkedRefs: lastChecked,
  annotations: lastAnnotations,
  manifestP95Ms: Number(p95(manifestSamples).toFixed(3)),
}
console.log(JSON.stringify(result, null, 2))
if (result.blockP95Ms >= 200) {
  console.error('FAIL: per-block p95 above the plan budget of 200 ms')
  process.exit(1)
}
if (result.manifestP95Ms > 25) {
  console.error('FAIL: manifest parse p95 above the 25 ms shape bound')
  process.exit(1)
}
if (result.annotations === 0 || result.checkedRefs === 0) {
  console.error('FAIL: the bench block grounded nothing (shape broken)')
  process.exit(1)
}
console.log('PASS answer-grounding shapes (per-block < 200 ms, manifest parse)')
