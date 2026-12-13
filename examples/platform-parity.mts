/**
 * M102 example — cross-platform parity QA and ARM support.
 *
 * Walks the seam M102 adds, dependency-free: the table-driven hostile
 * fixture tree (Unicode, > 260-char paths, case collisions, Windows
 * reserved device names, trailing dots/spaces, Win32-illegal chars), the
 * scenario runner that executes the fixtures against the real filesystem
 * and answers a typed verdict for every scenario (pass /
 * documented-exception with the gap text and owning seam /
 * unsupported-on-host — never a silent skip), the OS/arch matrix with the
 * code-enforced documented-gap discipline, and the scripted install matrix
 * over the real M67 registration derivations with the ≥ 98% bar.
 *
 * Run: node examples/platform-parity.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  buildHostileTree,
  buildPlatformMatrix,
  PLATFORM_TARGETS,
  runInstallMatrix,
  runPlatformScenarios,
  summarizeScenarioRuns,
} from '../packages/testkit/src/platform-parity/index.ts'

// 1. The hostile fixture tree — one table-driven case per class.
for (const entry of buildHostileTree()) {
  console.log(
    `fixture ${entry.id}: "${entry.relPath.slice(0, 48)}${entry.relPath.length > 48 ? '…' : ''}" (${entry.label})`
  )
}

// 2. The scenario runner on THIS host — real fs, typed verdicts.
const platform =
  os.platform() === 'win32' ? 'win32' : os.platform() === 'darwin' ? 'darwin' : 'linux'
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m102-example-'))
try {
  const summary = runPlatformScenarios({ platform, fsRoot: scratch })
  const rollup = summarizeScenarioRuns(summary)
  console.log(
    `\nscenarios[${platform}]: pass=${rollup.passes} exception=${rollup.exceptions} unsupported=${rollup.unsupported} fail=${rollup.fails}`
  )
  for (const verdict of summary.verdicts) {
    if (verdict.verdict === 'documented-exception') {
      console.log(`  ${verdict.scenarioId}: documented-exception — ${verdict.gapText}`)
    } else if (verdict.verdict === 'unsupported-on-host') {
      console.log(`  ${verdict.scenarioId}: unsupported-on-host — ${verdict.unsupportedWhy}`)
    }
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}

// 3. The OS/arch matrix — the builder refuses a degraded row without the
//    gap text and the owning seam ("documented exceptions only", in code).
const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
console.log(
  `\nmatrix: ${matrix.rows.length} platform rows × ${matrix.scenarioIds.length} scenarios`
)
for (const row of matrix.rows) {
  const exceptions = row.cells.filter((c) => c.expected === 'documented-exception').length
  console.log(`  ${row.label} (runner: ${row.runner}): ${exceptions} documented exceptions`)
}

// 4. The scripted install matrix — the ≥ 98% bar over the real M67 derivations.
const install = runInstallMatrix({ home: os.homedir() })
console.log(
  `\ninstall matrix: ${install.successes}/${install.pairs} pairs valid — success rate ${(install.successRate * 100).toFixed(1)}% (bar ≥ 98%)`
)
