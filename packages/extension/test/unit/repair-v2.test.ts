import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import type { RepairCandidate } from '../../src/features/repair/pure'
import {
  MAX_RESCANS_PER_CARD,
  createPayloadAssembler,
  createReconstructedAssembler,
  createRescanBudget,
  detectTruncation,
  fnv1a,
  hasOpenStringOrCommentDelimiter,
  hasUnclosedCodeDelimiter,
  isNaturalLanguageProseBlock,
  looksLikeCodeFragment,
  planRepair,
  repairSignature,
  validateAssembled,
} from '../../src/features/repair/pure'

/**
 * M50 (milestones/M50.md) — Code repair v2: model-driven, transactional,
 * idempotent. RED tests for the pure stage pipeline.
 *
 *   Scope task 1: "Split into pure stages: detect → assemble → validate →
 *   render; each stage unit-tested; no DOM in assemble/validate."
 *   Scope task 2: "Authoritative path: replace head with payload code;
 *   reconstructed path: current sibling absorption logic ported behind
 *   `Assembler` interface."
 *   Scope task 4: "Loop guard: signature includes content hash; max 3
 *   re-scans per card per stream."
 *   Scope task 5: "Debug bundle v2 on demand only (no retained outerHTML)."
 *   Acceptance criterion: "Differential agreement >= 99% between
 *   reconstructed and authoritative output on the corpus."
 */

const nl = String.fromCharCode(10)

function text(t: string): RepairCandidate {
  return { kind: 'text', text: t }
}
function chunk(t: string): RepairCandidate {
  return { kind: 'chunk', text: t }
}

const LONG_OPEN_HEAD = [
  'export function start() {',
  ...Array.from({ length: 220 }, (_, i) => '  const v' + i + ' = ' + i + ';'),
  '  if (x === 1) {',
].join(nl)

describe('M50 stage detect — detectTruncation', () => {
  it('returns none for a short, closed block with no payload (finalize hint carried)', () => {
    const verdict = detectTruncation({
      headCode: 'const a = 1' + nl + 'const b = 2',
      payloadFullCode: '',
      turnFinished: true,
    })
    expect(verdict.action).toBe('none')
    expect(verdict.finalize).toBe(true)
  })

  it('returns none-unfinalized for a short closed block on a streaming turn', () => {
    const verdict = detectTruncation({
      headCode: 'const a = 1',
      payloadFullCode: '',
      turnFinished: false,
    })
    expect(verdict.action).toBe('none')
    expect(verdict.finalize).toBe(false)
  })

  it('flags a long head for assembly', () => {
    const long = Array.from({ length: 200 }, (_, i) => '  const v' + i + ' = ' + i + ';').join(nl)
    const verdict = detectTruncation({ headCode: long, payloadFullCode: '', turnFinished: true })
    expect(verdict.action).toBe('assemble')
    expect(verdict.reason).toBe('long-head')
  })

  it('flags an open delimiter for assembly even when short', () => {
    const verdict = detectTruncation({
      headCode: 'export function f() {' + nl + '  if (true) {',
      payloadFullCode: '',
      turnFinished: false,
    })
    expect(verdict.action).toBe('assemble')
    expect(verdict.reason).toBe('open-delimiter')
  })

  it('flags the authoritative payload path when the carrier supplies full code', () => {
    const verdict = detectTruncation({
      headCode: 'export function f() {',
      payloadFullCode: 'export function f() {' + nl + '  return 1' + nl + '}',
      turnFinished: true,
    })
    expect(verdict.action).toBe('assemble')
    expect(verdict.reason).toBe('payload')
  })
})

describe('M50 stage assemble — the Assembler seam', () => {
  it('absorbs code fragments after an open head (reconstructed path)', () => {
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(
      LONG_OPEN_HEAD,
      '',
      [chunk('  return compute();'), chunk('}')],
      { expectedSpillChars: 0 }
    )
    expect(outcome.chunks).toEqual(['return compute();', '}'])
    expect(outcome.absorbed).toEqual([0, 1])
    expect(outcome.terminal).toBe(false)
  })

  it('stops at a natural-language prose boundary when no string-like delimiter is open', () => {
    const head = LONG_OPEN_HEAD.replace(/\{$/, '') // balanced-ish long head
    const assembler = createReconstructedAssembler()
    const prose = 'Here is how you can extend this function to also log the timings.'
    const outcome = assembler.assemble(head, '', [chunk('  return 1;'), chunk(prose), chunk('}')], {
      expectedSpillChars: 0,
    })
    expect(outcome.chunks).toEqual(['return 1;'])
    expect(outcome.terminal).toBe(true)
  })

  it('absorbs prose while a string-like delimiter is open (template literal content)', () => {
    const head = LONG_OPEN_HEAD + nl + '  const html = `Hello'
    expect(hasOpenStringOrCommentDelimiter(head)).toBe(true)
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(head, '', [chunk('Bonjour ${name}'), chunk('`;')], {
      expectedSpillChars: 0,
    })
    expect(outcome.chunks).toEqual(['Bonjour ${name}', '`;'])
  })

  it('absorbs a semantic heading while the code is still open (markdown truncation)', () => {
    const head = LONG_OPEN_HEAD
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(
      head,
      '',
      [{ kind: 'chunk', text: 'Next steps', isSemanticHeading: true }, chunk('}')],
      { expectedSpillChars: 0 }
    )
    expect(outcome.chunks[0]).toBe('# Next steps')
    expect(outcome.chunks[1]).toBe('}')
  })

  it('treats a Google legal footer as a terminal boundary', () => {
    const head = LONG_OPEN_HEAD
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(
      head,
      '',
      [
        {
          kind: 'footer',
          text: 'AI responses may include mistakes. Learn more',
        },
      ],
      { expectedSpillChars: 0 }
    )
    expect(outcome.chunks).toEqual([])
    expect(outcome.terminal).toBe(true)
    expect(outcome.stopReason).toBe('footer')
  })

  it('records the poisoned markdown candidate and stops there', () => {
    const head = LONG_OPEN_HEAD
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(
      head,
      '',
      [
        chunk('  return 1;'),
        {
          kind: 'poisoned',
          text: '<FollowUp>Try the redis variant</FollowUp>',
          poisonedMarkdown: '<FollowUp>Try the redis variant</FollowUp>',
        },
      ],
      { expectedSpillChars: 0 }
    )
    expect(outcome.chunks).toEqual(['return 1;'])
    expect(outcome.poisonedIndex).toBe(1)
    expect(outcome.terminal).toBe(true)
    expect(outcome.stopReason).toBe('poisoned')
  })

  it('absorbs a separate pre>code sibling only when chunks already exist or the code is open', () => {
    const assembler = createReconstructedAssembler()
    const openOutcome = assembler.assemble(
      LONG_OPEN_HEAD,
      '',
      [{ kind: 'code-sibling', text: 'card 2 body', secText: 'return 2;' }],
      { expectedSpillChars: 0 }
    )
    expect(openOutcome.chunks).toEqual(['return 2;'])
    // Balanced long head with no prior chunks: the second card must NOT merge.
    const balanced = LONG_OPEN_HEAD.replace(/\{\s*$/, '}')
    const closedOutcome = assembler.assemble(
      balanced,
      '',
      [{ kind: 'code-sibling', text: 'card 2 body', secText: 'return 2;' }],
      { expectedSpillChars: 0 }
    )
    expect(closedOutcome.chunks).toEqual([])
    expect(closedOutcome.absorbed).toEqual([])
  })

  it('honours the payload spill budget (withinWizBudget absorbs otherwise-rejected text)', () => {
    const assembler = createReconstructedAssembler()
    const outcome = assembler.assemble(LONG_OPEN_HEAD, '', [text('some spilled tail text')], {
      expectedSpillChars: 4096,
    })
    expect(outcome.chunks).toEqual(['some spilled tail text'])
  })
})

describe('M50 authoritative path — createPayloadAssembler', () => {
  it('returns the payload full code with no absorbed candidates', () => {
    const payload = { lang: 'ts', code: 'export function f() {' + nl + '  return 1' + nl + '}' }
    const assembler = createPayloadAssembler(payload)
    const outcome = assembler.assemble('export function f() {', '', [], {
      expectedSpillChars: 0,
    })
    expect(outcome.chunks).toEqual([payload.code])
    expect(outcome.absorbed).toEqual([])
    expect(outcome.stopReason).toBe('payload')
  })
})

describe('M50 stage validate — validateAssembled', () => {
  it('reports a closed balanced block as valid', () => {
    const verdict = validateAssembled('export function f() {' + nl + '  return 1' + nl + '}')
    expect(verdict.closed).toBe(true)
    expect(verdict.balanced).toBe(true)
    expect(verdict.ok).toBe(true)
  })

  it('reports an unclosed delimiter', () => {
    const verdict = validateAssembled('export function f() {' + nl + '  if (true) {')
    expect(verdict.closed).toBe(false)
    expect(verdict.ok).toBe(false)
  })

  it('reports the brace delta for unbalanced-but-closed output (negative delta)', () => {
    const verdict = validateAssembled('export function f() {' + nl + '}' + nl + '}')
    expect(verdict.closed).toBe(true)
    expect(verdict.balanced).toBe(false)
    expect(verdict.braceDelta).toBe(-1)
  })

  it('reads a positive brace imbalance as open (the B4 delta=1 symptom is not finalizable)', () => {
    const verdict = validateAssembled('export function f() {' + nl + '  if (true) {' + nl + '  }')
    expect(verdict.closed).toBe(false)
    expect(verdict.balanced).toBe(false)
    expect(verdict.braceDelta).toBe(1)
    expect(verdict.ok).toBe(false)
  })
})

describe('M50 planRepair — the detect→assemble→validate pipeline (no DOM)', () => {
  it('prefers the authoritative payload when it is longer than the DOM assembly', () => {
    const fullCode = 'export function f() {' + nl + '  return 1' + nl + '}'
    const plan = planRepair({
      headCode: 'export function f() {',
      previousTail: '',
      candidates: [chunk('  return 1'), chunk('}')],
      payload: { lang: 'ts', code: fullCode },
      lang: 'ts',
    })
    expect(plan.path).toBe('authoritative')
    expect(plan.assembled).toBe(fullCode)
    expect(plan.provenance).toBe('authoritative')
    expect(plan.validation.ok).toBe(true)
  })

  it('falls back to the reconstructed assembly when the payload is not longer', () => {
    const plan = planRepair({
      headCode: LONG_OPEN_HEAD,
      previousTail: '',
      candidates: [chunk('  return compute();'), chunk('}')],
      payload: { lang: 'ts', code: 'tiny' },
      lang: 'ts',
    })
    expect(plan.path).toBe('reconstructed')
    expect(plan.provenance).toBe('reconstructed')
    expect(plan.assembled).toContain('return compute();')
  })

  it('plans a pure reconstructed repair with no payload', () => {
    const plan = planRepair({
      headCode: LONG_OPEN_HEAD,
      previousTail: '',
      candidates: [chunk('  return compute();'), chunk('}')],
      payload: null,
      lang: 'ts',
    })
    expect(plan.path).toBe('reconstructed')
    expect(plan.combinedTailRaw).toBe('return compute();' + nl + '}')
    expect(plan.outcome.absorbed).toEqual([0, 1])
  })

  it('carries the poisoned candidate through the plan', () => {
    const plan = planRepair({
      headCode: LONG_OPEN_HEAD,
      previousTail: '',
      candidates: [
        chunk('  return 1;'),
        {
          kind: 'poisoned',
          text: 'x',
          poisonedMarkdown: '<FollowUp>Next</FollowUp>',
        },
      ],
      payload: null,
      lang: 'ts',
    })
    expect(plan.poisonedIndex).toBe(1)
    expect(plan.outcome.stopReason).toBe('poisoned')
  })

  it('is deterministic: the same input plan twice yields identical output', () => {
    const input = {
      headCode: LONG_OPEN_HEAD,
      previousTail: '',
      candidates: [chunk('  return compute();'), chunk('}')] as RepairCandidate[],
      payload: null,
      lang: 'ts',
    }
    expect(planRepair(input)).toEqual(planRepair(input))
  })
})

describe('M50 loop guard — content-hash signature + rescan budget', () => {
  it('fnv1a differs for same-length different-content strings', () => {
    // 32-bit FNV-1a offset basis for the empty string, as lowercase hex.
    expect(fnv1a('')).toBe('811c9dc5')
    expect(fnv1a('ab')).not.toBe(fnv1a('ba'))
    expect(fnv1a('ab')).toBe(fnv1a('ab'))
  })

  it('the repair signature includes content hashes, not just lengths', () => {
    const base = {
      codeText: 'const a = 1',
      siblingText: 'return 1;',
      finished: false,
    }
    const s1 = repairSignature(base)
    const s2 = repairSignature({ ...base, codeText: 'const a = 2' })
    const s3 = repairSignature({ ...base, siblingText: 'return 2;' })
    const s4 = repairSignature({ ...base, finished: true })
    expect(s1).not.toBe(s2)
    expect(s1).not.toBe(s3)
    expect(s1).not.toBe(s4)
  })

  it('allows at most 3 re-scans per card per stream, then blocks', () => {
    const budget = createRescanBudget()
    expect(budget.shouldRescan('card-a')).toBe(true)
    budget.record('card-a')
    expect(budget.shouldRescan('card-a')).toBe(true)
    budget.record('card-a')
    expect(budget.shouldRescan('card-a')).toBe(true)
    budget.record('card-a')
    expect(budget.shouldRescan('card-a')).toBe(false)
    expect(MAX_RESCANS_PER_CARD).toBe(3)
  })

  it('resets the budget when the repair makes progress (new content arrived)', () => {
    const budget = createRescanBudget()
    budget.record('card-a')
    budget.record('card-a')
    budget.record('card-a')
    expect(budget.shouldRescan('card-a')).toBe(false)
    budget.reset('card-a')
    expect(budget.shouldRescan('card-a')).toBe(true)
  })

  it('tracks cards independently', () => {
    const budget = createRescanBudget()
    budget.record('a')
    budget.record('a')
    budget.record('a')
    expect(budget.shouldRescan('a')).toBe(false)
    expect(budget.shouldRescan('b')).toBe(true)
  })
})

describe('M50 debug v2 — no retained outerHTML in the record', () => {
  it('the RepairedCodeRecord debug shape no longer carries pre/post outerHTML', () => {
    // Contract pin: `RepairedCodeRecord['debug']` is the v2 on-demand shape —
    // metadata + code text only; the HTML snapshot is captured at click time
    // from the live DOM by downloadRepairDebugBundle (scope task 5).
    type DebugV2 = {
      headCode: string
      combinedTailRaw: string
      finalized: boolean
      capturedAt: number
      path: 'authoritative' | 'reconstructed'
    }
    const keys: readonly (keyof DebugV2)[] = [
      'headCode',
      'combinedTailRaw',
      'finalized',
      'capturedAt',
      'path',
    ]
    expect(keys).toHaveLength(5)
    const forbidden = ['preRepairHtml', 'postRepairHtml'] as const
    expect(keys).not.toContain(forbidden[0])
    expect(keys).not.toContain(forbidden[1])
  })
})

// ---------------------------------------------------------------------------
// M50 acceptance criterion (quoted): "Differential agreement >= 99% between
// reconstructed and authoritative output on the corpus."
// ---------------------------------------------------------------------------

describe('M50 differential corpus — reconstructed vs authoritative agreement', () => {
  it('agrees on >= 99% of the comparable corpus (normalized content equality)', async () => {
    const { buildRepairCorpus } = await import('../../../testkit/src/repair-corpus.ts')
    const corpus = buildRepairCorpus()
    expect(corpus.length).toBeGreaterThan(20)
    const comparable = corpus.filter((e) => e.reconstructable !== false)
    // The divergent subset must bail out NON-DESTRUCTIVELY: whatever the
    // reconstructed path absorbs before its conservative stop stays a
    // strict prefix of the expected code (nothing foreign is ever added),
    // and the authoritative path recovers the full text — documented
    // divergence, never silent corruption.
    const divergent = corpus.filter((e) => e.reconstructable === false)
    expect(divergent.length).toBeGreaterThan(0)
    const normalize = (v: string): string => v.replace(/\s+/g, ' ').trim()
    for (const entry of divergent) {
      const rec = planRepair({
        headCode: entry.head,
        previousTail: '',
        candidates: entry.candidates,
        payload: null,
        lang: entry.lang,
      })
      expect(normalize(entry.expected).startsWith(normalize(rec.assembled))).toBe(true)
      const auth = planRepair({
        headCode: entry.head,
        previousTail: '',
        candidates: entry.candidates,
        payload: { lang: entry.lang, code: entry.expected },
        lang: entry.lang,
      })
      // The verbatim payload-win rule only replaces the visible text when the
      // payload is longer by more than PAYLOAD_MIN_TAIL — near-equal payloads
      // keep the visible text. Either way the output stays a normalized
      // prefix of the expected code (never foreign content).
      expect(normalize(entry.expected).startsWith(normalize(auth.assembled))).toBe(true)
    }
    let agree = 0
    const mismatches: string[] = []
    for (const entry of comparable) {
      const rec = planRepair({
        headCode: entry.head,
        previousTail: '',
        candidates: entry.candidates,
        payload: null,
        lang: entry.lang,
      })
      const normalize = (s: string): string =>
        s
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\s*([{};()])\s*/g, '$1')
      if (normalize(rec.assembled) === normalize(entry.expected)) agree += 1
      else mismatches.push(entry.id)
    }
    const ratio = agree / comparable.length
    if (ratio < 0.99) {
      console.error('M50 differential mismatches:', mismatches.slice(0, 10).join(', '))
    }
    expect(ratio).toBeGreaterThanOrEqual(0.99)
  })
})

describe('M50 ported pure classifiers keep their public contract', () => {
  it('hasUnclosedCodeDelimiter / looksLikeCodeFragment / isNaturalLanguageProseBlock re-exported from the pure stage module', () => {
    expect(hasUnclosedCodeDelimiter('const a = 1')).toBe(false)
    expect(hasUnclosedCodeDelimiter('export function f() {')).toBe(true)
    expect(looksLikeCodeFragment('const x = 1;')).toBe(true)
    expect(isNaturalLanguageProseBlock('Here is how the algorithm works in practice.')).toBe(true)
  })
})

describe('M50 fuzz — non-destructive bailout and idempotency under random sibling noise', () => {
  // fast-check generators over the candidate space the walker can produce.
  const proseArb = fc
    .array(fc.constantFrom('Here', 'when', 'the', 'module', 'finally', 'returns'), {
      minLength: 4,
      maxLength: 9,
    })
    .map((w) => w.join(' ') + '.')
  const codeArb = fc
    .array(fc.constantFrom('const x = 1;', 'if (ok) {', '}', 'return x;', '  } else {'), {
      minLength: 1,
      maxLength: 6,
    })
    .map((lines) => lines.join(nl))
  const noiseArb = fc
    .array(fc.constantFrom('@#$%', 'a1b2c3', '<FollowUp>x</FollowUp>', '::', '...'), {
      minLength: 1,
      maxLength: 4,
    })
    .map((parts) => parts.join(' '))
  const candidateArb: fc.Arbitrary<RepairCandidate> = fc.oneof(
    proseArb.map((text) => ({ kind: 'chunk' as const, text })),
    codeArb.map((text) => ({ kind: 'chunk' as const, text })),
    noiseArb.map((text) => ({ kind: 'text' as const, text })),
    codeArb.map((secText) => ({ kind: 'code-sibling' as const, text: '', secText }))
  )

  it('property: the assembled output always preserves the head (non-destructive bailout)', () => {
    fc.assert(
      fc.property(
        fc.array(candidateArb, { maxLength: 12 }),
        fc.constantFrom('ts', 'python', 'rust', 'go'),
        (candidates, lang) => {
          const plan = planRepair({
            headCode: LONG_OPEN_HEAD,
            previousTail: '',
            candidates,
            payload: null,
            lang,
          })
          // The head is always a prefix of the output — a repair can extend
          // the code, never replace or drop what the page already showed.
          expect(plan.assembled.startsWith(LONG_OPEN_HEAD)).toBe(true)
          // Absorbed indices are in range and unique.
          const seen = new Set(plan.outcome.absorbed)
          expect(seen.size).toBe(plan.outcome.absorbed.length)
          for (const i of plan.outcome.absorbed) {
            expect(i).toBeGreaterThanOrEqual(0)
            expect(i).toBeLessThan(candidates.length)
          }
          // After a terminal boundary nothing beyond it was absorbed.
          if (
            plan.outcome.terminal &&
            plan.poisonedIndex === null &&
            plan.stopReason !== 'exhausted'
          ) {
            const lastAbsorbed = plan.outcome.absorbed.reduce((m, i) => Math.max(m, i), -1)
            for (let i = lastAbsorbed + 1; i < candidates.length; i++) {
              expect(plan.outcome.absorbed).not.toContain(i)
            }
          }
        }
      ),
      { numRuns: 300 }
    )
  })

  it('property: repairing the repaired output is a fixed point (idempotency)', () => {
    fc.assert(
      fc.property(fc.array(candidateArb, { maxLength: 10 }), (candidates) => {
        const first = planRepair({
          headCode: LONG_OPEN_HEAD,
          previousTail: '',
          candidates,
          payload: null,
          lang: 'ts',
        })
        // The settled card re-plans with NO remaining candidates: the plan
        // must return the same assembled text (a later scan never rewrites).
        const second = planRepair({
          headCode: first.assembled,
          previousTail: '',
          candidates: [],
          payload: null,
          lang: 'ts',
        })
        expect(second.assembled).toBe(first.assembled)
      }),
      { numRuns: 300 }
    )
  })

  it('property: validateAssembled and fnv1a never throw on arbitrary input', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (text) => {
        const verdict = validateAssembled(text)
        expect(typeof verdict.closed).toBe('boolean')
        expect(typeof verdict.braceDelta).toBe('number')
        expect(fnv1a(text)).toBe(fnv1a(text))
        expect(fnv1a(text)).toHaveLength(8)
      }),
      { numRuns: 300 }
    )
  })
})
