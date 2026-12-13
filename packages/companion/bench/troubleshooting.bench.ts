/**
 * M103 budget bench — the doctor→doc-link seam and the doc renderers.
 *
 * M103 (milestones/M103.md) wires the troubleshooting link lookup into
 * every doctor finding render (CLI + the generated docs), and the per-OS
 * sheet renderer regenerates docs on demand — both ride hot enough paths
 * to be measured, not assumed.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/troubleshooting.bench.ts`.
 */
import { DOCTOR_CHECK_IDS } from '../src/doctor.ts'
import {
  renderTroubleshootingMarkdown,
  troubleshootingLinkForFinding,
} from '../src/troubleshooting.ts'
import { renderOsInstallDocs } from '../src/install/os-docs.ts'
import { renderSecurityModelMarkdown } from '../src/security-doc.ts'

const ITERATIONS = 500

// 1 — the doctor link lookup per finding (the CLI renders 12 of these).
const linkSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (const id of DOCTOR_CHECK_IDS) {
    troubleshootingLinkForFinding({ id, status: 'fail', reason: 'probe', fix: 'none' })
  }
  linkSamples.push(performance.now() - t0)
}
const linkSorted = [...linkSamples].sort((a, b) => a - b)
const linkP95 = linkSorted[Math.floor(linkSorted.length * 0.95)] ?? 0
console.log('M103 doctor→doc links (12 findings) p95 :', linkP95.toFixed(4), 'ms  (budget 0.05 ms)')

// 2 — the troubleshooting doc render (regeneration path).
const renderSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  renderTroubleshootingMarkdown('en')
  renderSamples.push(performance.now() - t0)
}
const renderSorted = [...renderSamples].sort((a, b) => a - b)
const renderP95 = renderSorted[Math.floor(renderSorted.length * 0.95)] ?? 0
console.log('M103 troubleshooting render p95          :', renderP95.toFixed(4), 'ms  (budget 5 ms)')

// 3 — the per-OS install sheet render (derivation-backed).
const osSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  renderOsInstallDocs()
  osSamples.push(performance.now() - t0)
}
const osSorted = [...osSamples].sort((a, b) => a - b)
const osP95 = osSorted[Math.floor(osSorted.length * 0.95)] ?? 0
console.log('M103 install-os sheet render p95         :', osP95.toFixed(4), 'ms  (budget 5 ms)')

// 4 — the security-model render (core-table backed).
const secSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  renderSecurityModelMarkdown()
  secSamples.push(performance.now() - t0)
}
const secSorted = [...secSamples].sort((a, b) => a - b)
const secP95 = secSorted[Math.floor(secSorted.length * 0.95)] ?? 0
console.log('M103 security-model render p95           :', secP95.toFixed(4), 'ms  (budget 5 ms)')

if (linkP95 > 0.05)
  throw new Error('doctor→doc links p95 exceeded the 0.05 ms budget: ' + linkP95.toFixed(4))
if (renderP95 > 5)
  throw new Error('troubleshooting render p95 exceeded the 5 ms budget: ' + renderP95.toFixed(4))
if (osP95 > 5)
  throw new Error('install-os render p95 exceeded the 5 ms budget: ' + osP95.toFixed(4))
if (secP95 > 5)
  throw new Error('security-model render p95 exceeded the 5 ms budget: ' + secP95.toFixed(4))
