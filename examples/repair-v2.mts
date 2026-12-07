/**
 * M50 example — Code repair v2: the pure stage pipeline.
 *
 *   "Split into pure stages: detect → assemble → validate → render; each
 *    stage unit-tested; no DOM in assemble/validate."
 *   "Authoritative path: replace head with payload code; reconstructed
 *    path: current sibling absorption logic ported behind `Assembler`
 *    interface."
 *
 * Walks the three DOM-free stages over a synthetic truncated card, with NO
 * page and NO DOM walking:
 * 1. detect — the early-bail rule (no payload AND short AND closed),
 * 2. the Assembler seam — the same truncated stream through the
 *    reconstructed assembler (sibling absorption) and the authoritative
 *    payload assembler (the page's own data-layer payload),
 * 3. the differential — both outputs compared on the corpus entry,
 * 4. validate — the finality verdict (closed + balanced),
 * 5. the loop guard — the content-hash signature and the max-3 re-scan
 *    budget.
 *
 * The DOM walker and the transactional renderer live in the extension
 * (packages/extension/src/features/code-repair.ts + repair/transaction.ts);
 * everything shown here is the pure half a headless runner can replay.
 *
 * Run: node examples/repair-v2.mts
 */
import {
  MAX_RESCANS_PER_CARD,
  createPayloadAssembler,
  createReconstructedAssembler,
  createRescanBudget,
  detectTruncation,
  fnv1a,
  planRepair,
  repairSignature,
  validateAssembled,
  type RepairCandidate,
} from '../packages/extension/src/features/repair/pure.ts'

const nl = '\n'

// A streamed card: the visible <pre> was cut mid-construct; the rest of the
// function arrived as two response-chunk siblings (cleaned text).
const FULL_CODE = [
  'export function rotate(items: string[], offset: number): string[] {',
  '  const out: string[] = []',
  '  for (const item of items) {',
  '    const idx = (items.indexOf(item) + offset) % items.length',
  '    out.push(items[idx])',
  '  }',
  '  return out',
  '}',
].join(nl)

const CUT = 4
const head = FULL_CODE.split(nl).slice(0, CUT).join(nl)
const candidates: RepairCandidate[] = [
  { kind: 'chunk', text: FULL_CODE.split(nl).slice(CUT).join(nl) },
]

console.log('1. detect — the early-bail rule (pure)')
{
  const openVerdict = detectTruncation({ headCode: head, payloadFullCode: '', turnFinished: false })
  console.log('   truncated head →', JSON.stringify(openVerdict))
  const closedVerdict = detectTruncation({
    headCode: 'const a = 1\nconst b = 2',
    payloadFullCode: '',
    turnFinished: true,
  })
  console.log('   short + closed head →', JSON.stringify(closedVerdict))
}

console.log('\n2. the Assembler seam over the same truncated stream')
{
  const reconstructed = createReconstructedAssembler().assemble(head, '', candidates, {
    expectedSpillChars: 0,
  })
  console.log('   reconstructed: absorbed ' + reconstructed.absorbed.length + ' chunk(s)')
  console.log('   chunks: ' + JSON.stringify(reconstructed.chunks[0].split(nl)[0]) + ' …')

  const authoritative = createPayloadAssembler({ lang: 'ts', code: FULL_CODE }).assemble(
    head,
    '',
    [],
    { expectedSpillChars: 0 }
  )
  console.log('   authoritative: payload code replaces head + spill (nothing deleted)')
  console.log('   stop reason: ' + authoritative.stopReason)
}

console.log('\n3. the differential — reconstructed vs authoritative (M50 corpus metric)')
{
  const rec = planRepair({
    headCode: head,
    previousTail: '',
    candidates,
    payload: null,
    lang: 'ts',
  })
  const auth = planRepair({
    headCode: head,
    previousTail: '',
    candidates,
    payload: { lang: 'ts', code: FULL_CODE },
    lang: 'ts',
  })
  const same = rec.assembled.replace(/\s+/g, ' ').trim() === FULL_CODE.replace(/\s+/g, ' ').trim()
  console.log('   reconstructed path: ' + rec.path + ' (provenance ' + rec.provenance + ')')
  console.log('   authoritative path: ' + auth.path + ' (provenance ' + auth.provenance + ')')
  console.log('   normalized content agreement: ' + (same ? '100%' : 'MISMATCH'))
  if (!same) throw new Error('differential regression')
}

console.log('\n4. validate — the finality verdict')
{
  const verdict = validateAssembled(FULL_CODE)
  console.log(
    '   full code: closed=' + String(verdict.closed) + ' balanced=' + String(verdict.balanced)
  )
  const truncated = validateAssembled(head)
  console.log(
    '   truncated head: closed=' +
      String(truncated.closed) +
      ' delta=' +
      String(truncated.braceDelta)
  )
}

console.log('\n5. the loop guard — content-hash signature + re-scan budget')
{
  const sigA = repairSignature({ codeText: 'const a = 1', siblingText: 'x', finished: false })
  const sigB = repairSignature({ codeText: 'const a = 2', siblingText: 'x', finished: false })
  console.log('   same length, different content → different signature: ' + String(sigA !== sigB))
  console.log('   fnv1a("const a = 1") = ' + fnv1a('const a = 1'))

  const budget = createRescanBudget<string>()
  for (let i = 0; i < MAX_RESCANS_PER_CARD; i++) {
    budget.record('card')
  }
  console.log(
    '   after ' +
      String(MAX_RESCANS_PER_CARD) +
      ' no-progress re-scans → shouldRescan: ' +
      String(budget.shouldRescan('card')) +
      ' (max ' +
      String(MAX_RESCANS_PER_CARD) +
      ')'
  )
  budget.reset('card')
  console.log('   after progress → shouldRescan: ' + String(budget.shouldRescan('card')))
}
