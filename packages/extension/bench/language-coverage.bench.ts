/**
 * M58 bench — the expanded language registry and the capability matrix.
 *
 * Budgets (milestones/M58.md scope: "Grammar mapping for highlighter;
 * fallback tiers documented" and the generated matrix): fence-tag
 * resolution must stay O(registry) cheap as the registry grows 12 → 42
 * canonical grammars (≤ 0.05 ms p95 per resolve — the same bar the M11
 * loader gate and the M32 preset resolve use), tokenizing one block per
 * new language must stay in the M52 per-block envelope (≤ 15 ms per
 * 1k-line block is the M52 budget; here a representative multi-language
 * sweep is bounded at ≤ 60 ms p95), and the generated capability matrix
 * must build in ≤ 1 ms p95 so `pnpm highlight:coverage` stays instant.
 */
import {
  resolveGrammar,
  fallbackTier,
  GRAMMARS,
} from '../src/features/highlight/grammar-registry.ts'
import { tokenizeCode } from '../src/features/highlight/tokenizer.ts'
import { formatterCoverageMatrix, installHintFor } from '../../bridge/src/formatter.ts'
import { buildCapabilityMatrixMarkdown } from '../../../scripts/capability-matrix.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_RESOLVE_MS = 0.05
const BUDGET_POLYGLOT_SWEEP_MS = 60
const BUDGET_MATRIX_MS = 1

let ok = true

// 1. fence-tag resolution over every id and alias (the hot path in
//    tokenizeCode's first line) — every declared tag must resolve to the
//    grammar that declares it (no silent typescript fallback).
const declared = new Map<string, string>()
for (const grammar of GRAMMARS) {
  declared.set(grammar.id, grammar.id)
  for (const alias of grammar.aliases) declared.set(alias, grammar.id)
}
const resolveSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  for (const [tag, expectedId] of declared) {
    if (resolveGrammar(tag).id !== expectedId) {
      throw new Error('alias regression: ' + tag + ' → ' + resolveGrammar(tag).id)
    }
    fallbackTier(tag)
  }
  resolveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const resolveP95 = percentile95(resolveSamples) / declared.size
console.log(
  'M58 language-coverage bench: ' +
    String(declared.size) +
    ' fence tags, ' +
    String(GRAMMARS.length) +
    ' grammars'
)
console.log(
  '  resolve+tier p95 per tag: ' +
    resolveP95.toFixed(5) +
    ' ms (budget ' +
    String(BUDGET_RESOLVE_MS) +
    ' ms)'
)
if (resolveP95 > BUDGET_RESOLVE_MS) ok = false

// 2. a polyglot sweep: one representative block per grammar.
function polyglotBlock(lang: string): string {
  const grammar = resolveGrammar(lang)
  return [
    grammar.lineComments[0] ? grammar.lineComments[0] + ' comment' : 'plain ' + lang,
    grammar.keywords[0] ? grammar.keywords[0] + ' demo = ' : 'demo = ',
    '"string literal"',
    grammar.keywords[0] ?? lang,
  ].join('\n')
}
const sweepSamples: number[] = []
for (let i = 0; i < 40; i++) {
  const t0 = process.hrtime.bigint()
  for (const grammar of GRAMMARS) {
    const lines = tokenizeCode(polyglotBlock(grammar.id), grammar.id)
    if (lines.length !== 4) throw new Error('sweep regression on ' + grammar.id)
  }
  sweepSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const sweepP95 = percentile95(sweepSamples)
console.log(
  '  polyglot sweep (one block x ' +
    String(GRAMMARS.length) +
    ' grammars) p95: ' +
    sweepP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_POLYGLOT_SWEEP_MS) +
    ' ms)'
)
if (sweepP95 > BUDGET_POLYGLOT_SWEEP_MS) ok = false

// 3. the generated capability matrix (docs-match-code renderer).
const matrixSamples: number[] = []
const rows = formatterCoverageMatrix()
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const md = buildCapabilityMatrixMarkdown({
    grammars: GRAMMARS,
    formatterRows: rows,
    installHintFor,
    fallbackTier,
  })
  if (!md.includes('Language capability matrix')) throw new Error('matrix regression')
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const matrixP95 = percentile95(matrixSamples)
console.log(
  '  capability matrix build p95: ' +
    matrixP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_MATRIX_MS) +
    ' ms)'
)
if (matrixP95 > BUDGET_MATRIX_MS) ok = false

if (!ok) {
  console.error('language-coverage bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('language-coverage bench: ok')
