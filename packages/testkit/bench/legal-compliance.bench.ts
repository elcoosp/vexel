/**
 * M191 bench — the legal & compliance review pass.
 *
 * The gate re-runs on every push (the CI leg after the ecosystem gate)
 * and before every store submission prep, and the committed summary
 * docs/audits/legal-compliance-report.md is byte-pinned to its output —
 * a maintainer re-running it must stay inside an interactive beat.
 * Budgets: the FULL real-tree review (the pnpm inventory exec is the
 * CLI's job and stays out of here — every other leg runs over the real
 * repo), the source crypto scan (the heaviest leg), the deterministic
 * report render and a notices render over a 76-package inventory.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  measureCryptoUsage,
  renderLegalComplianceMarkdown,
  renderThirdPartyNotices,
  runLegalCompliance,
} from '../src/legal/compliance.ts'
import { ADAPTER_IDS } from '../../extension/src/adapters/types.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function bench(name: string, runs: number, budget: number, fn: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  check(name, percentile95(samples), budget)
}

// The report the gate commits is rendered from a GREEN tree; a red leg
// would mean the bench is measuring a failure, not the beat.
const report = runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
if (!report.passed) {
  console.error('  legal compliance legs FAILED — the bench measures a green tree')
  process.exit(1)
}

// 1. The full review pass over the real repo tree (all real-tree legs).
bench('full review pass (real tree: artifacts+tos+trademark+dco+export)', 30, 400, () => {
  runLegalCompliance({ root: ROOT, adapterIds: ADAPTER_IDS })
})

// 2. The source crypto scan alone (the heaviest leg).
bench('crypto inventory scan (packages/<pkg>/src trees)', 30, 250, () => {
  measureCryptoUsage(ROOT)
})

// 3. The deterministic report render.
bench('report render (checklist + findings + external-pending)', 50, 5, () => {
  renderLegalComplianceMarkdown(report)
})

// 4. The notices render over a 76-package inventory (the write-notices beat).
const entries = Array.from({ length: 76 }, (_, i) => ({
  name: 'pkg-' + String(i),
  version: '1.' + String(i % 10) + '.0',
  license: ['MIT', 'Apache-2.0', 'ISC', 'BSD-3-Clause', 'CC-BY-4.0', 'Unlicense'][i % 6]!,
}))
bench('notices render (76 packages, 6 license expressions)', 50, 10, () => {
  renderThirdPartyNotices(entries)
})

if (!ok) {
  console.error('  legal-compliance bench: a budget FAILED')
  process.exit(1)
}
console.log('  legal-compliance bench: all budgets ok')
