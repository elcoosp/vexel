/**
 * M114 budget bench (milestones/M114.md).
 *
 * Acceptance criterion measured here (quoted verbatim): "Lint latency
 * < 100 ms." The linter sits in front of EVERY send, so the whole decision
 * — four rules over a realistic draft with attachments — has to stay far
 * below the acceptance bound: the secrets rule is the M18 engine (its own
 * budget is 5 ms per 100 kB), the missing-context rule reuses the M113
 * clarity checks, the size rule is arithmetic, and the pii rule rides the
 * injected detector (benchmarked separately in M115's pii.bench.ts).
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. lintPrompt over a 3 kB realistic prompt (all four rules active),
 * 2. decidePromptSend over the same draft (the per-send decision),
 * 3. decidePromptSend over a 32 kB worst-case prompt (the engine cap),
 * 4. planLintFix('redact-secrets') over a finding-bearing draft.
 *
 * Budgets: lint ≤ 1 ms p95 at 3 kB, decide ≤ 1 ms p95 at 3 kB, decide
 * ≤ 100 ms p95 at the 32 kB cap (the acceptance bound with the whole
 * margin visible), fix ≤ 5 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/prompt-lint.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  DEFAULT_LINT_CONFIG,
  LINT_MAX_PROMPT_CHARS,
  decidePromptSend,
  lintPrompt,
  planLintFix,
  type LintPiiDetector,
} from '../src/features/prompt-lint.ts'

const ITERATIONS = 300

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

/** A realistic draft: prose + constraints + output cue + one AWS key. */
const REALISTIC_DRAFT = [
  'Deploy the staging worker and check why the retry loop fails.',
  'Constraints: TypeScript, no breaking API changes, must keep the M10 hub semantics.',
  'Expected output: a diff plus a short explanation.',
  'The staging credential is AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 — rotate it after.',
  'Contact jane@example.com if the deploy window moves.',
].join('\n')

/** 32 kB worst case: repeated realistic prose + the finding near the end. */
const FILLER = (REALISTIC_DRAFT.replace('AKIAQZXD4PLNK7ZJBOC2', '') + '\n').repeat(
  Math.ceil(LINT_MAX_PROMPT_CHARS / REALISTIC_DRAFT.length)
)
const WORST_CASE = (FILLER + 'AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2').slice(
  0,
  LINT_MAX_PROMPT_CHARS
)

/** The M115-shaped detector the wiring will install (a realistic cost). */
const PII_DETECTOR: LintPiiDetector = {
  detect: (text: string) => {
    const out: { id: string; kind: string; masked: string; where: string }[] = []
    const re = /[\w.+-]+@[\w-]+\.[\w.]+/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const at = m.index
      out.push({
        id: 'pii-email-' + out.length,
        kind: 'email',
        masked: '••••',
        where: 'line ' + text.slice(0, at).split('\n').length,
      })
    }
    return out
  },
  redact: (text: string) => text,
}

const ATTACHMENTS = [
  { name: 'plan.md', chars: 8192 },
  { name: 'huge.log', chars: 40_000 },
]

// Warm-up (regex tables, JIT).
for (let i = 0; i < 20; i++) {
  lintPrompt(REALISTIC_DRAFT, DEFAULT_LINT_CONFIG, { pii: PII_DETECTOR }, ATTACHMENTS)
  decidePromptSend(WORST_CASE, DEFAULT_LINT_CONFIG, { pii: PII_DETECTOR }, ATTACHMENTS)
  planLintFix('redact-secrets', REALISTIC_DRAFT)
}

const lintSamples: number[] = []
const decideSamples: number[] = []
const worstSamples: number[] = []
const fixSamples: number[] = []
let findings = 0
let blockedFindings = 0
let redactions = 0
for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const res = lintPrompt(REALISTIC_DRAFT, DEFAULT_LINT_CONFIG, { pii: PII_DETECTOR }, ATTACHMENTS)
  lintSamples.push(performance.now() - t0)
  findings = res.findings.length

  t0 = performance.now()
  const decision = decidePromptSend(
    REALISTIC_DRAFT,
    DEFAULT_LINT_CONFIG,
    { pii: PII_DETECTOR },
    ATTACHMENTS
  )
  decideSamples.push(performance.now() - t0)
  blockedFindings = decision.findings.length

  t0 = performance.now()
  decidePromptSend(WORST_CASE, DEFAULT_LINT_CONFIG, { pii: PII_DETECTOR }, ATTACHMENTS)
  worstSamples.push(performance.now() - t0)

  t0 = performance.now()
  const fix = planLintFix('redact-secrets', REALISTIC_DRAFT)
  fixSamples.push(performance.now() - t0)
  redactions = fix === null ? 0 : 1
}

const lintP95 = p95(lintSamples)
const decideP95 = p95(decideSamples)
const worstP95 = p95(worstSamples)
const fixP95 = p95(fixSamples)
console.log('M114 prompt-lint bench (realistic 3 kB draft + 32 kB worst case):')
console.log('  lintPrompt 3 kB p95        :', lintP95.toFixed(4), 'ms  (' + findings + ' findings)')
console.log(
  '  decidePromptSend 3 kB p95  :',
  decideP95.toFixed(4),
  'ms  (' + blockedFindings + ' findings)'
)
console.log('  decidePromptSend 32 kB p95 :', worstP95.toFixed(4), 'ms  (the engine cap)')
console.log('  planLintFix redact p95     :', fixP95.toFixed(4), 'ms  (' + redactions + ' fix)')
console.log('  budgets                    : <= 1 / <= 1 / <= 100 / <= 5 ms p95')

if (lintP95 > 1) throw new Error('lintPrompt p95 exceeded the 1 ms budget: ' + lintP95.toFixed(4))
if (decideP95 > 1)
  throw new Error('decidePromptSend p95 exceeded the 1 ms budget: ' + decideP95.toFixed(4))
// The acceptance criterion, with its whole margin visible at the cap:
if (worstP95 > 100)
  throw new Error(
    'decidePromptSend p95 exceeded the 100 ms acceptance bound at the 32 kB cap: ' +
      worstP95.toFixed(4)
  )
if (fixP95 > 5) throw new Error('planLintFix p95 exceeded the 5 ms budget: ' + fixP95.toFixed(4))
if (findings < 2)
  throw new Error('expected the secrets + pii rules to fire on the bench fixture, got ' + findings)
