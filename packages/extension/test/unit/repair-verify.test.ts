import { describe, expect, it } from 'vitest'

import {
  createHeuristicRepairOracle,
  verifyRepairedCodeSync,
  type RepairVerification,
} from '../../src/features/repair/verify'

/**
 * M51 (milestones/M51.md) — Repair verification: parser-backed validity and
 * the public accuracy corpus. RED tests for the oracle, the corpus format
 * and the accuracy report metric.
 *
 *   Scope task 1: "Corpus format: input DOM/payload, expected code,
 *   language, provenance; >= 500 cases across 15 languages."
 *   Scope task 2: "Validity oracle: parse success, balanced delimiters,
 *   formatter idempotence; flag disagreement."
 *   Scope task 3: "CI report: accuracy, false-positive rate, per-language
 *   breakdown."
 *   Scope task 5: "Badge on pill (`verified-syntax`) when parse passes."
 *   Acceptance criterion: "Repair accuracy >= 99% and false positives 0 on
 *   the corpus."
 */

const nl = String.fromCharCode(10)

describe('M51 corpus — format, size and language coverage', () => {
  it('ships >= 500 cases across >= 15 languages with provenance and expected code', async () => {
    const { buildRepairCorpus } = await import('../../../testkit/src/repair-corpus.ts')
    const corpus = buildRepairCorpus()
    expect(corpus.length).toBeGreaterThanOrEqual(500)
    const languages = new Set(corpus.map((e) => e.lang))
    expect(languages.size).toBeGreaterThanOrEqual(15)
    for (const entry of corpus) {
      expect(entry.id).toBeTruthy()
      expect(entry.lang).toBeTruthy()
      expect(['capture-fixture', 'authored', 'derived']).toContain(entry.provenance)
      expect(entry.expected.length).toBeGreaterThan(0)
      expect(entry.head.length).toBeGreaterThan(0)
      expect(entry.candidates.length).toBeGreaterThan(0)
      // The M51 input contract: the reconstructed path's input is the
      // truncated DOM stream (head + sibling chunks); the payload text (the
      // page's own data layer) is carried separately and backs `expected`.
      if (entry.payload !== undefined) expect(entry.expected).toBe(entry.payload)
    }
  })

  it('is deterministic — building twice yields identical corpora', async () => {
    const { buildRepairCorpus } = await import('../../../testkit/src/repair-corpus.ts')
    expect(buildRepairCorpus()).toEqual(buildRepairCorpus())
  })
})

describe('M51 heuristic validity oracle — per-language verdicts', () => {
  const oracle = createHeuristicRepairOracle()

  it('verifies balanced, closed code for the seeded languages', async () => {
    const cases: Array<[string, string]> = [
      ['ts', 'export function f() {' + nl + '  return 1' + nl + '}'],
      ['python', 'def f(x):' + nl + '    return x + 1'],
      ['rust', 'pub fn f(x: u32) -> u32 {' + nl + '    x + 1' + nl + '}'],
      ['go', 'func f(x int) int {' + nl + '\treturn x + 1' + nl + '}'],
      ['sql', 'SELECT 1 FROM t WHERE x = 2;'],
      ['bash', 'echo hi' + nl + 'exit 0'],
      ['json', '{"a": 1, "b": [2, 3]}'],
      ['css', '.a { color: red; }'],
    ]
    for (const [lang, code] of cases) {
      const verdict = await oracle.verify(code, lang)
      expect(verdict.engine).toBe('heuristic')
      expect(verdict.parseOk).toBe(true)
      expect(verdict.balanced).toBe(true)
      expect(verdict.verified).toBe(true)
    }
  })

  it('refuses broken code (unclosed delimiter / unbalanced braces)', async () => {
    const broken = await oracle.verify('export function f() {' + nl + '  if (x) {', 'ts')
    expect(broken.verified).toBe(false)
    expect(broken.balanced).toBe(false)
    const unbalanced = await oracle.verify('export function f() {' + nl + '}' + nl + '}', 'ts')
    expect(unbalanced.verified).toBe(false)
  })

  it('abstains (parseOk=false, verified=false) on empty input instead of guessing', async () => {
    const verdict = await oracle.verify('', 'ts')
    expect(verdict.verified).toBe(false)
    expect(verdict.parseOk).toBe(false)
  })

  it('records which check disagreed (the flag-disagreement seam)', async () => {
    // Balanced braces but an unclosed string: the balance check passes, the
    // delimiter check fails — the verdict must say WHICH check refused.
    const verdict = await oracle.verify('const s = `never closed', 'ts')
    expect(verdict.verified).toBe(false)
    expect(verdict.reasons).toContain('delimiter')
    expect(verdict.reasons).not.toContain('balance')
  })

  it('verifyRepairedCodeSync mirrors the async oracle for pure call sites', () => {
    const verdict: RepairVerification = verifyRepairedCodeSync(
      'export function f() {' + nl + '  return 1' + nl + '}',
      'ts'
    )
    expect(verdict.verified).toBe(true)
  })
})

describe('M51 accuracy report metric — >= 99% accuracy, 0 false positives', () => {
  it('runs the corpus through the repair pipeline and reports per-language accuracy', async () => {
    const { buildRepairCorpus } = await import('../../../testkit/src/repair-corpus.ts')
    const { runAccuracyCorpus } = await import('../../../testkit/src/repair-accuracy.ts')
    const report = runAccuracyCorpus(buildRepairCorpus())
    expect(report.total).toBeGreaterThanOrEqual(500)
    expect(report.accuracy).toBeGreaterThanOrEqual(0.99)
    expect(report.falsePositives).toBe(0)
    expect(report.perLanguage.length).toBeGreaterThanOrEqual(15)
    for (const row of report.perLanguage) {
      expect(row.total).toBeGreaterThan(0)
      expect(row.accuracy).toBeGreaterThanOrEqual(0.99)
    }
  })
})
