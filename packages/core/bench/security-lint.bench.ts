/**
 * M120 bench — the security lint under the plan's budget.
 *
 *   M120 (milestones/M120.md): "Runs < 300 ms per block." — the lint is
 *   the page-side gate: every fresh code card and every Apply-drawer
 *   open runs it synchronously, so the whole-block scan must sit far
 *   below the plan's 300 ms ceiling on a realistic shape. Pinned here on
 *   a 2000-line mixed block (three vulnerable shapes spread through it)
 *   plus the full seeded eval corpus (31 samples, the eval runs on every
 *   corpus refresh).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/security-lint.bench.ts`.
 */
import {
  SECURITY_LINT_RULES,
  planSecurityLint,
  runSecurityLintEval,
  securityLintBlockKey,
} from '../src/security-lint.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// 1. A realistic 2000-line mixed TS block (three vulnerable shapes).
const lines: string[] = [
  "import { createHash } from 'node:crypto'",
  'type Handler = (ev: Event) => void',
]
for (let i = 0; i < 1995; i++) {
  lines.push('const out' + String(i) + ': number = ' + String(i % 97) + ' + ' + String(i))
}
lines[500] = 'const apiKey = "sk-live-0123456789abcdef"'
lines[1000] = 'const q = "SELECT * FROM users WHERE id = " + userId'
lines[1500] = 'const token = Math.random().toString(36).slice(2)'
const bigBlock = lines.join('\n')

const lintSamples: number[] = []
let lastFindings = -1
let lastLanguage: string | null = null
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const report = planSecurityLint({ language: 'ts', code: bigBlock })
  if (!report.ok) {
    console.error('FAIL: the bench block refused to lint')
    process.exit(1)
  }
  lastFindings = report.findings.length
  lastLanguage = report.language
  lintSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const keySamples: number[] = []
let lastKey = ''
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  lastKey = securityLintBlockKey({ language: 'ts', code: bigBlock })
  keySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 2. The full seeded corpus eval (runs on every corpus refresh).
const evalSamples: number[] = []
let evalPassed = false
let evalSamplesCount = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const report = runSecurityLintEval()
  evalPassed = report.passed
  evalSamplesCount = report.samples
  evalSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  rules: SECURITY_LINT_RULES.length,
  blockLines: lines.length,
  blockFindings: lastFindings,
  blockLanguage: lastLanguage,
  lintP95Ms: Number(p95(lintSamples).toFixed(3)),
  blockKeyP95Ms: Number(p95(keySamples).toFixed(3)),
  corpusSamples: evalSamplesCount,
  corpusEvalP95Ms: Number(p95(evalSamples).toFixed(3)),
  corpusPassed: evalPassed,
}
console.log(JSON.stringify(result, null, 2))
if (result.lintP95Ms >= 300) {
  console.error('FAIL: lint p95 above the plan budget (300 ms per block)')
  process.exit(1)
}
if (result.blockFindings !== 3 || result.blockLanguage !== 'ts') {
  console.error('FAIL: the bench block should flag exactly the 3 seeded vulnerable shapes')
  process.exit(1)
}
if (result.corpusSamples < 20 || !result.corpusPassed) {
  console.error('FAIL: the seeded corpus eval does not pass the plan gate')
  process.exit(1)
}
if (result.corpusEvalP95Ms >= 100) {
  console.error('FAIL: corpus eval p95 above the 100 ms shape bound')
  process.exit(1)
}
if (!lastKey.startsWith('v1-sec-lint-')) {
  console.error('FAIL: the block key shape is broken')
  process.exit(1)
}
console.log('PASS security-lint shapes (lint < 300 ms/block, corpus eval < 100 ms, 3 seeded hits)')
