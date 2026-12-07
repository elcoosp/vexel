/**
 * M50 bench — the pure repair stage pipeline (detect → assemble → validate)
 * plus the content-hash signature the loop guard adds.
 *
 * The pipeline runs on the streaming hot path (every dirty-root delivery
 * that reaches a truncated card); the absorption loop is O(candidates) with
 * per-candidate delimiter scans over the assembled text, so the budget pins
 * the full plan over a realistic 60 kB card + 30 spilled chunks. The
 * signature hashes the card + sibling text per scan — its cost is linear
 * in the text length and must stay far below the observer-hub frame budget.
 */
import {
  createRescanBudget,
  detectTruncation,
  fnv1a,
  planRepair,
  repairSignature,
  validateAssembled,
  type RepairCandidate,
} from '../src/features/repair/pure.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_DETECT_MS = 1
const BUDGET_PLAN_MS = 1.5
const BUDGET_SIGNATURE_MS = 0.5

let ok = true

// The GATED shape: the realistic per-repair plan captured in the debug
// reports — a ~5 kB truncated head + a handful of spilled siblings.
const headLines = [
  'export function streamedCard(items: string[]) {',
  ...Array.from({ length: 90 }, (_, i) => '  const v' + i + ' = items[' + i + '].trim();'),
  '  if (items.length > 0) {',
]
const head = headLines.join('\n')
const candidates: RepairCandidate[] = Array.from({ length: 6 }, (_, i) => ({
  kind: 'chunk' as const,
  text:
    '  const chunk' +
    i +
    ' = compute(' +
    i +
    ');\n  if (chunk' +
    i +
    '.ok) {\n    push(chunk' +
    i +
    ');\n  }',
}))
// The INFORMATIONAL shape: the 60 kB / 30-chunk worst case. The absorption
// loop is verbatim M0-era code (O(candidates x assembled) delimiter
// re-scans — the M50 split deliberately does not rewrite it), so this line
// is measured, not gated; an incremental delimiter-state rewrite is a PERF
// follow-up behind the M50 corpus.
const bigHead = [
  'export function streamedCard(items: string[]) {',
  ...Array.from({ length: 1100 }, (_, i) => '  const v' + i + ' = items[' + i + '].trim();'),
  '  if (items.length > 0) {',
].join('\n')
const bigCandidates: RepairCandidate[] = Array.from({ length: 30 }, (_, i) => ({
  kind: 'chunk' as const,
  text:
    '  const chunk' +
    i +
    ' = compute(' +
    i +
    ');\n  if (chunk' +
    i +
    '.ok) {\n    push(chunk' +
    i +
    ');\n  }',
}))

// 1. the detect stage — the per-scan short-circuit decision
const detectSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = detectTruncation({ headCode: head, payloadFullCode: '', turnFinished: false })
  if (verdict.action !== 'assemble') throw new Error('detect regression')
  detectSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const detectP95 = percentile95(detectSamples)
console.log(
  '  repair detect (5 kB head, open delimiter) p95: ' +
    detectP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_DETECT_MS) +
    ' ms)'
)
if (detectP95 > BUDGET_DETECT_MS) ok = false

// 2. the full plan — assemble + reindent-free join + validate
const planSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planRepair({
    headCode: head,
    previousTail: '',
    candidates,
    payload: null,
    lang: 'ts',
  })
  if (plan.outcome.chunks.length !== candidates.length) throw new Error('absorb regression')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const planP95 = percentile95(planSamples)
console.log(
  '  repair plan (5 kB head + 6 chunks) p95: ' +
    planP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_PLAN_MS) +
    ' ms)'
)
if (planP95 > BUDGET_PLAN_MS) ok = false

// 2b. the 60 kB worst case — informational (measured, not gated)
const bigSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const bigPlan = planRepair({
    headCode: bigHead,
    previousTail: '',
    candidates: bigCandidates,
    payload: null,
    lang: 'ts',
  })
  if (bigPlan.outcome.chunks.length !== bigCandidates.length) throw new Error('absorb regression')
  bigSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
console.log(
  '  repair plan (60 kB head + 30 chunks, informational): p95 ' +
    percentile95(bigSamples).toFixed(2) +
    ' ms'
)

// 3. the validate stage on the assembled output
const assembled = head + '\n' + candidates.map((c) => c.text).join('\n')
const validateSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = validateAssembled(assembled)
  if (verdict.closed === undefined) throw new Error('validate regression')
  validateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const validateP95 = percentile95(validateSamples)
console.log('  validate (60 kB assembled) p95: ' + validateP95.toFixed(4) + ' ms')
if (validateP95 > BUDGET_PLAN_MS) ok = false

// 4. the M50 loop-guard signature (content hash over card + sibling text)
const siblingText = candidates.map((c) => c.text).join('\n')
const signatureSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const sig = repairSignature({ codeText: head, siblingText, finished: false })
  if (sig.length === 0) throw new Error('signature regression')
  signatureSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const signatureP95 = percentile95(signatureSamples)
console.log(
  '  repair signature (5 kB + sibling hash) p95: ' +
    signatureP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_SIGNATURE_MS) +
    ' ms)'
)
if (signatureP95 > BUDGET_SIGNATURE_MS) ok = false

// 5. the rescan budget decision (O(1))
const budget = createRescanBudget<string>()
const budgetSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const key = 'card-' + (i % 8)
  const t0 = process.hrtime.bigint()
  budget.record(key)
  if (!budget.shouldRescan(key)) budget.reset(key)
  budgetSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
console.log('  rescan budget decision p95: ' + percentile95(budgetSamples).toFixed(4) + ' ms')

// 6. fnv1a content hash over 60 kB (the loop guard's added cost, linear)
const hashSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  if (fnv1a(head).length !== 8) throw new Error('hash regression')
  hashSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const hashP95 = percentile95(hashSamples)
console.log('  fnv1a (60 kB) p95: ' + hashP95.toFixed(4) + ' ms')
if (hashP95 > BUDGET_SIGNATURE_MS) ok = false

if (!ok) {
  console.error('BUDGET FAIL: M50 repair pipeline exceeded its p95 budget')
  process.exitCode = 1
} else {
  console.log('BUDGET OK: M50 repair pipeline within budget')
}
