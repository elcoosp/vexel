/**
 * M102 bench — the parity harness cost per scenario and per matrix build.
 *
 * `pnpm parity` runs on every CI leg and every release cut; the budget
 * pins the per-run cost so the gate stays interactive: building the
 * hostile fixture tree ≤ 0.5 ms p95, running the full fs-backed scenario
 * set ≤ 50 ms p95 (dominated by the long-path fixture creation), and the
 * matrix build + render ≤ 1 ms p95 (the docs-match gate inherits it).
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildHostileTree } from '../src/platform-parity/fixtures.ts'
import {
  buildPlatformMatrix,
  PLATFORM_TARGETS,
  renderPlatformParityMatrix,
} from '../src/platform-parity/matrix.ts'
import { runPlatformScenarios } from '../src/platform-parity/scenarios.ts'

const BUDGET_TREE_MS = 0.5
const BUDGET_SCENARIOS_MS = 50
const BUDGET_MATRIX_MS = 1

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true

const treeSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  buildHostileTree()
  treeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const treeP95 = percentile95(treeSamples)
console.log('  hostile tree build p95: ' + treeP95.toFixed(4) + ' ms')
if (treeP95 > BUDGET_TREE_MS) ok = false

const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-bench-'))
try {
  const scenarioSamples: number[] = []
  for (let i = 0; i < 40; i++) {
    const runRoot = path.join(root, 'run-' + String(i))
    const t0 = process.hrtime.bigint()
    runPlatformScenarios({ platform: 'linux', fsRoot: runRoot })
    scenarioSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const scenarioP95 = percentile95(scenarioSamples)
  console.log('  full scenario set (real fs, linux host) p95: ' + scenarioP95.toFixed(2) + ' ms')
  if (scenarioP95 > BUDGET_SCENARIOS_MS) ok = false
} finally {
  fsSync.rmSync(root, { recursive: true, force: true })
}

const matrixSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
  renderPlatformParityMatrix(matrix)
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const matrixP95 = percentile95(matrixSamples)
console.log('  matrix build + render p95: ' + matrixP95.toFixed(4) + ' ms')
if (matrixP95 > BUDGET_MATRIX_MS) ok = false

if (ok) {
  console.log('BUDGET OK: M102 parity harness within budget')
} else {
  console.error('BUDGET EXCEEDED: M102 parity harness over budget')
  process.exitCode = 1
}
