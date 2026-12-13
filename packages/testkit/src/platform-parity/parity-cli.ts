/**
 * M102 (milestones/M102.md) — the parity CLI (`pnpm parity`).
 *
 * Runs, on the current host: the hostile-fixture scenarios (real fs under
 * a temp root), the docs-match check of the rendered matrix against
 * `docs/platform-parity.md`, the matrix cross-check (a REAL verdict that
 * contradicts the documented expectation fails the run — a degradation the
 * docs do not document is exactly what this milestone exists to catch), and
 * the scripted install matrix with the ≥ 98% bar. Exit code 1 on any fail,
 * contradiction or stale doc.
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import {
  buildPlatformMatrix,
  PLATFORM_TARGETS,
  renderPlatformParityMatrix,
  summarizeScenarioRuns,
  compareVerdictsToMatrix,
} from './matrix.ts'
import { runInstallMatrix } from './install-matrix.ts'
import { runPlatformScenarios, type HostPlatform } from './scenarios.ts'

function hostPlatform(): HostPlatform {
  switch (process.platform) {
    case 'win32':
      return 'win32'
    case 'darwin':
      return 'darwin'
    default:
      return 'linux'
  }
}

export function runParity(opts: { docsPath?: string } = {}): { ok: boolean; report: string[] } {
  const report: string[] = []
  const platform = hostPlatform()
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-parity-'))
  let ok = true
  try {
    const summary = runPlatformScenarios({ platform, fsRoot: root })
    const rollup = summarizeScenarioRuns(summary)
    report.push(
      `scenarios[${platform}]: pass=${rollup.passes} exception=${rollup.exceptions} unsupported=${rollup.unsupported} fail=${rollup.fails}`
    )
    for (const verdict of summary.verdicts) {
      if (verdict.verdict !== 'pass') {
        report.push(
          `  ${verdict.scenarioId}: ${verdict.verdict}` +
            (verdict.gapText ? ' — ' + verdict.gapText : '') +
            (verdict.unsupportedWhy ? ' — ' + verdict.unsupportedWhy : '')
        )
      }
    }
    if (!rollup.green) ok = false

    const matrix = buildPlatformMatrix(PLATFORM_TARGETS)
    const rendered = renderPlatformParityMatrix(matrix)
    const docsPath =
      opts.docsPath ?? path.resolve(import.meta.dirname, '../../../../docs/platform-parity.md')
    const docs = fsSync.readFileSync(docsPath, 'utf8')
    const docLines = docs.split('\n')
    const missing = rendered
      .split('\n')
      .filter((line) => line.startsWith('| `') && !docLines.includes(line))
    if (missing.length > 0) {
      ok = false
      report.push(`docs-match: ${missing.length} matrix lines missing from docs/platform-parity.md`)
      for (const line of missing.slice(0, 5)) report.push('  ' + line)
    } else {
      const pinned = rendered.split('\n').filter((l) => l.startsWith('| `')).length
      report.push(
        'docs-match: all ' + String(pinned) + ' matrix lines pinned in docs/platform-parity.md'
      )
    }

    const mismatches = compareVerdictsToMatrix(matrix, summary)
    if (mismatches.length > 0) {
      ok = false
      report.push(
        'matrix cross-check: ' +
          mismatches.length +
          ' contradictions between the documented matrix and the real host verdicts'
      )
      for (const m of mismatches) {
        report.push(`  ${m.scenarioId}: documented ${m.expected}, observed ${m.actual}`)
      }
    } else {
      report.push('matrix cross-check: the host verdicts agree with the documented matrix')
    }

    const install = runInstallMatrix({ home: os.homedir() })
    report.push(
      `install matrix: ${install.successes}/${install.pairs} pairs valid — success rate ${(install.successRate * 100).toFixed(1)}% (bar ≥ 98%)`
    )
    if (install.successRate < 0.98) ok = false
  } finally {
    fsSync.rmSync(root, { recursive: true, force: true })
  }
  report.unshift(ok ? 'PARITY OK' : 'PARITY FAILED')
  return { ok, report }
}

if (import.meta.url === 'file://' + process.argv[1] || process.argv[1]?.endsWith('parity-cli.ts')) {
  const { ok, report } = runParity()
  for (const line of report) console.log(line)
  if (!ok) process.exitCode = 1
}
