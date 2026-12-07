/**
 * M51 example — Repair verification: the validity oracle and the
 * accuracy corpus.
 *
 *   "Validity oracle: parse success, balanced delimiters, formatter
 *    idempotence; flag disagreement."
 *   "Corpus format: input DOM/payload, expected code, language,
 *    provenance; >= 500 cases across 15 languages."
 *   "CI report: accuracy, false-positive rate, per-language breakdown."
 *
 * Walks the oracle and the corpus runner over the committed corpus — NO
 * live bridge (the heuristic engine is the documented fallback the badge
 * uses when the parser route is unavailable) and NO DOM:
 * 1. the verdict shape — parse/balance/verified per language, and the
 *    flag-disagreement seam (`reasons` names the refusing check),
 * 2. the corpus — provenance, the input contract (head + spill chunks +
 *    payload → expected), size and language coverage,
 * 3. the accuracy metric — per-language accuracy, false positives (0),
 *    and the documented input-side divergences.
 *
 * Run: node examples/repair-verify.mts
 */
import { verifyRepairedCodeSync } from '../packages/extension/src/features/repair/verify.ts'
import { buildRepairCorpus } from '../packages/testkit/src/repair-corpus.ts'
import { runAccuracyCorpus } from '../packages/testkit/src/repair-accuracy.ts'

const nl = '\n'

console.log('1. the validity oracle — verdicts and the flag-disagreement seam')
{
  const cases: Array<[string, string]> = [
    ['ts', 'export function f() {' + nl + '  return 1' + nl + '}'],
    ['python', 'def f(x):' + nl + '    return x + 1'],
    ['rust', 'pub fn f(x: u32) -> u32 {' + nl + '    x + 1' + nl + '}'],
    ['bash', 'echo hi' + nl + 'exit 0'],
  ]
  for (const [lang, code] of cases) {
    const verdict = verifyRepairedCodeSync(code, lang)
    console.log(
      '   ' +
        lang +
        ': verified=' +
        String(verdict.verified) +
        ' parseOk=' +
        String(verdict.parseOk) +
        ' balanced=' +
        String(verdict.balanced) +
        ' (engine ' +
        verdict.engine +
        ')'
    )
  }
  const broken = verifyRepairedCodeSync('export function f() {' + nl + '  if (x) {', 'ts')
  console.log(
    '   broken ts: verified=' +
      String(broken.verified) +
      ' reasons=' +
      JSON.stringify(broken.reasons)
  )
  const disagreement = verifyRepairedCodeSync('const s = `never closed', 'ts')
  console.log(
    '   unclosed template literal: balanced=' +
      String(disagreement.balanced) +
      ' refused by=' +
      JSON.stringify(disagreement.reasons)
  )
}

console.log('\n2. the corpus — provenance and the input contract')
{
  const corpus = buildRepairCorpus()
  const languages = new Set(corpus.map((e) => e.lang))
  const byProvenance = new Map<string, number>()
  for (const e of corpus) byProvenance.set(e.provenance, (byProvenance.get(e.provenance) ?? 0) + 1)
  console.log(
    '   entries: ' + String(corpus.length) + ' across ' + String(languages.size) + ' languages'
  )
  for (const [provenance, count] of [...byProvenance.entries()].sort()) {
    console.log('   ' + provenance + ': ' + String(count))
  }
  const sample = corpus.find((e) => e.payload !== undefined) ?? corpus[0]
  if (!sample) throw new Error('corpus regression')
  console.log('   sample ' + sample.id + ' (' + sample.lang + ', ' + sample.provenance + ')')
  console.log('   head lines: ' + String(sample.head.split(nl).length))
  console.log('   spill chunks: ' + String(sample.candidates.length))
  console.log('   payload-backed: ' + String(sample.payload !== undefined))
}

console.log('\n3. the accuracy metric — per-language breakdown (FP must be 0)')
{
  const report = runAccuracyCorpus(buildRepairCorpus())
  console.log(
    '   accuracy: ' +
      (report.accuracy * 100).toFixed(2) +
      '% over ' +
      String(report.comparable) +
      ' comparable entries (false positives ' +
      String(report.falsePositives) +
      ')'
  )
  const divergentByReason = new Map<string, number>()
  for (const d of report.divergent) {
    divergentByReason.set(d.reason, (divergentByReason.get(d.reason) ?? 0) + 1)
  }
  for (const [reason, count] of [...divergentByReason.entries()].sort((a, b) => b[1] - a[1])) {
    console.log('   divergence (' + String(count) + '): ' + reason)
  }
  const floor = 0.99
  if (report.accuracy < floor || report.falsePositives !== 0) {
    throw new Error('accuracy gate regression')
  }
  console.log('   gate: accuracy >= ' + String(floor * 100) + '% and FP = 0 → PASS')
}
