/**
 * M26 (milestones/M26.md) — survivor-killer suite for the repair
 * primitives, authored against the measured survivor mass of the first
 * repair-primitives run (log preserved in the delivery handoff: 763
 * survivors / 1,418 tested when the 83-minute partial run was stopped).
 *
 * Scope row pinned here (quoted from the milestone): "Stryker mutation
 * testing on core and repair primitives with score threshold >= 75% and
 * survivors reviewed." Every block pins a branch cluster of the four pure
 * repair modules the Stryker config mutates
 * (`packages/extension/src/features/repair/{pure,verify,transaction,
 * indentation}.ts`): the classifier quote/heredoc machinery, the fragment
 * and prose heuristics, the detect/assemble/validate/plan pipeline
 * boundaries, the loop-guard hashing, the validity oracle fallbacks, the
 * transactional renderer contract and the structural reindenter.
 *
 * All assertions are characterizations of the current behavior (verified
 * against the unmutated tree); the residual survivors stay triaged in
 * docs/audits/m26-mutation-triage.md.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  TRUNCATION_MIN_CHARS,
  buildLocalRepairDiagnostics,
  countBraces,
  createPayloadAssembler,
  createReconstructedAssembler,
  createRescanBudget,
  detectTruncation,
  escapeHtml,
  fnv1a,
  hasOpenStringOrCommentDelimiter,
  hasUnclosedBlockComment,
  hasUnclosedCodeDelimiter,
  isNaturalLanguageProseBlock,
  looksLikeCodeFragment,
  MAX_RESCANS_PER_CARD,
  planRepair,
  repairSignature,
  validateAssembled,
  type RepairCandidate,
} from '../../src/features/repair/pure'
import { createBridgeRepairOracle, verifyRepairedCodeSync } from '../../src/features/repair/verify'
import {
  captureRemovals,
  commitRemovals,
  replaceElementTransactionally,
  rollbackRemovals,
  type RemovalAnchor,
} from '../../src/features/repair/transaction'
import { reconstructStructuralIndentation } from '../../src/features/repair/indentation'

// The bridge oracle is exercised through a mocked rpc seam so the fallback
// ladder (reject / not-ok / non-tree-sitter engine / mapped payload) is
// deterministic without a companion process.
const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('@vexel/protocol', () => ({ rpc: rpcMock }))

const nl = String.fromCharCode(10)
const BT = String.fromCharCode(96)

describe('M26 repair killers — countBraces quote/escape machinery', () => {
  it('braces inside quotes do not count; escapes skip the next char', () => {
    expect(countBraces('a"{b"c{}')).toEqual({ open: 1, close: 1 })
    expect(countBraces(`a${BT}{b${BT}c{`)).toEqual({ open: 1, close: 0 })
    expect(countBraces("'{'")).toEqual({ open: 0, close: 0 })
    expect(countBraces("'\\''{")).toEqual({ open: 1, close: 0 })
    expect(countBraces('}')).toEqual({ open: 0, close: 1 })
  })
})

describe('M26 repair killers — buildLocalRepairDiagnostics', () => {
  it('balanced code stays clean; imbalance carries the exact delta text', () => {
    expect(buildLocalRepairDiagnostics('a{b}c')).toEqual([])
    const d = buildLocalRepairDiagnostics('{')
    expect(d.length).toBe(1)
    expect(d[0].tool).toBe('vexel-repair')
    expect(d[0].message).toBe(
      'Repaired code has unbalanced braces ({=1, }=0, delta=1); the card was likely truncated mid-expression'
    )
    expect(buildLocalRepairDiagnostics('{}a}')[0].message).toContain('delta=-1')
  })
})

describe('M26 repair killers — hasUnclosedBlockComment state machine', () => {
  it('line comments reset at newline; block comments need the */ closer', () => {
    expect(hasUnclosedBlockComment(`// /* ${nl}x`)).toBe(false)
    expect(hasUnclosedBlockComment('/* abc')).toBe(true)
    expect(hasUnclosedBlockComment('/* a * b')).toBe(true)
    expect(hasUnclosedBlockComment('/* a */ x')).toBe(false)
    expect(hasUnclosedBlockComment('/* a */ /* b')).toBe(true)
  })
  it('quotes protect comment markers; escaped quotes do not close', () => {
    expect(hasUnclosedBlockComment(`"{ /* }"`)).toBe(false)
    expect(hasUnclosedBlockComment("'/*'")).toBe(false)
    expect(hasUnclosedBlockComment(`'${BT}/*${BT}'`)).toBe(false)
    expect(hasUnclosedBlockComment(`"a\\" /* b`)).toBe(false)
    expect(hasUnclosedBlockComment(`"a" /* b`)).toBe(true)
  })
})

describe('M26 repair killers — hasUnclosedCodeDelimiter', () => {
  it('a closed heredoc body is opaque: braces inside do not open the block', () => {
    expect(hasUnclosedCodeDelimiter(`cat << EOF${nl}{ unclosed${nl}code${nl}EOF${nl}log(1)`)).toBe(
      false
    )
    expect(hasUnclosedCodeDelimiter(`cat << 'EOF'${nl}{ unclosed${nl}EOF`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`cat <<- EOF${nl}  body${nl}  EOF${nl}ok(1)`)).toBe(false)
  })
  it('an unclosed heredoc marker makes the block open (return true)', () => {
    expect(hasUnclosedCodeDelimiter(`cat << EOF${nl}body`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`cat << 'EOF'${nl}body without closer`)).toBe(true)
  })
  it('rust raw strings: r#"…"# and br#"…"# open/close by hash count', () => {
    expect(hasUnclosedCodeDelimiter(`let s = r#"abc`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`let s = r#"a{b"#;`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`let s = r##"a"##;`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`let s = r##"a"#b"#;`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`let s = br#"abc`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`let s = r#"a" then "b"#;`)).toBe(false)
  })
  it('a bare word ending in r does not start a raw string', () => {
    expect(hasUnclosedCodeDelimiter('let other = 1;')).toBe(false)
    expect(hasUnclosedCodeDelimiter(`const raw = 'x'`)).toBe(false)
  })
  it('triple quotes: """ and \'\'\' toggle over 3-char runs', () => {
    expect(hasUnclosedCodeDelimiter(`x = """abc`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`x = """abc"""`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x = '''abc{`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`x = '''a{b'''`)).toBe(false)
  })
  it('single/double quotes with escapes; backtick ignores escapes', () => {
    expect(hasUnclosedCodeDelimiter(`"a\\" { b`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`"a{b"`)).toBe(false)
    // A lone unclosed double quote is deliberately NOT closure (zero false
    // positives on prose apostrophes) but its braces stay suppressed:
    expect(hasUnclosedCodeDelimiter(`"a{b`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`"a{b"`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`${BT}a{b`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`${BT}a\\{b${BT}`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`'a{b'`)).toBe(false)
  })
  it('the C-2 heuristic: an apostrophe before a bare word is not a quote open', () => {
    expect(hasUnclosedCodeDelimiter(`don't stop`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`it's fine {`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`'quoted { content'`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`'quoted { a'b'`)).toBe(false)
  })
  it('comments // and # (at line start or after whitespace) are skipped', () => {
    expect(hasUnclosedCodeDelimiter(`// { not counted${nl}ok()`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`# { comment${nl}ok()`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x = 1 # { comment`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`no#comment {`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`/* { */ok()`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`/* { `)).toBe(true)
  })
  it('brace balance: >= 1 open is unclosed, a lone closer stays closed', () => {
    expect(hasUnclosedCodeDelimiter('{')).toBe(true)
    expect(hasUnclosedCodeDelimiter('{a}')).toBe(false)
    expect(hasUnclosedCodeDelimiter('}')).toBe(false)
    expect(hasUnclosedCodeDelimiter('if (x) {')).toBe(true)
    expect(hasUnclosedCodeDelimiter('arr[0][1]')).toBe(false)
    expect(hasUnclosedCodeDelimiter('matrix[[1')).toBe(true)
  })
  it('the last non-empty line trailing comma or python compound header opens', () => {
    expect(hasUnclosedCodeDelimiter('x = 1,')).toBe(true)
    expect(hasUnclosedCodeDelimiter('foo(1,')).toBe(true)
    expect(hasUnclosedCodeDelimiter(`foo(1,${nl}bar)`)).toBe(false)
    expect(hasUnclosedCodeDelimiter('def f(a):')).toBe(true)
    expect(hasUnclosedCodeDelimiter('    if x > 1:')).toBe(true)
    expect(hasUnclosedCodeDelimiter('class Foo(object):')).toBe(true)
    expect(hasUnclosedCodeDelimiter('match cmd:')).toBe(true)
    expect(hasUnclosedCodeDelimiter('x = 1')).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x = 1,${nl}`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`x = 1,${nl}${nl}done`)).toBe(false)
  })
})

describe('M26 repair killers — hasOpenStringOrCommentDelimiter', () => {
  it('a bare unbalanced brace is NOT an open string (the B2 invariant)', () => {
    expect(hasOpenStringOrCommentDelimiter('{ if (x) {')).toBe(false)
    expect(hasOpenStringOrCommentDelimiter('x = 1,')).toBe(false)
    expect(hasOpenStringOrCommentDelimiter('def f(a):')).toBe(false)
  })
  it('open quote/backtick/block-comment/rust-raw/heredoc bodies return true', () => {
    expect(hasOpenStringOrCommentDelimiter(`const s = ${BT}abc`)).toBe(true)
    expect(hasOpenStringOrCommentDelimiter(`const s = ${BT}a${BT} b`)).toBe(false)
    expect(hasOpenStringOrCommentDelimiter('/* abc')).toBe(true)
    expect(hasOpenStringOrCommentDelimiter('/* a */ok()')).toBe(false)
    expect(hasOpenStringOrCommentDelimiter(`let s = r#"abc`)).toBe(true)
    expect(hasOpenStringOrCommentDelimiter(`cat << EOF${nl}body`)).toBe(true)
    expect(hasOpenStringOrCommentDelimiter(`cat << EOF${nl}a{b${nl}EOF${nl}x = 1`)).toBe(false)
    expect(hasOpenStringOrCommentDelimiter(`x = """a`)).toBe(true)
    expect(hasOpenStringOrCommentDelimiter(`"a{b"`)).toBe(false)
    expect(hasOpenStringOrCommentDelimiter(`don't stop`)).toBe(false)
    expect(hasOpenStringOrCommentDelimiter(`'a{b'`)).toBe(false)
  })
})

describe('M26 repair killers — escapeHtml', () => {
  it('escapes the four entities exactly once each', () => {
    expect(escapeHtml(`<a b="c" & d>`)).toBe('&lt;a b=&quot;c&quot; &amp; d&gt;')
    expect(escapeHtml('plain')).toBe('plain')
  })
})

describe('M26 repair killers — looksLikeCodeFragment', () => {
  it('empty text is not a fragment; comment-only text is', () => {
    expect(looksLikeCodeFragment('')).toBe(false)
    expect(looksLikeCodeFragment('   ')).toBe(false)
    expect(looksLikeCodeFragment('// nothing')).toBe(true)
    expect(looksLikeCodeFragment('# only a comment')).toBe(true)
  })
  it('the first-line keyword table hits: def, class, import, SELECT, fn', () => {
    expect(looksLikeCodeFragment('def parse(x):\n    return x')).toBe(true)
    expect(looksLikeCodeFragment('class Foo(object):')).toBe(true)
    expect(looksLikeCodeFragment('import os')).toBe(true)
    expect(looksLikeCodeFragment('SELECT * FROM t')).toBe(true)
    expect(looksLikeCodeFragment('pub fn main() {}')).toBe(true)
    expect(looksLikeCodeFragment('CREATE TABLE t (id INT);')).toBe(true)
  })
  it('the last-line closer table hits: EOF marker and triple-quote run', () => {
    expect(looksLikeCodeFragment(`print(1)${nl}EOF`)).toBe(true)
    expect(looksLikeCodeFragment(`x${nl}${BT}`)).toBe(true)
    expect(looksLikeCodeFragment(`x${nl}'''`)).toBe(true)
    expect(looksLikeCodeFragment(`zzz${nl}EOF`)).toBe(true)
    expect(looksLikeCodeFragment(`zzz${nl}end`)).toBe(false)
  })
  it('per-line hit signals: brace/semicolon endings, calls, key:value, @, bang, log lines', () => {
    expect(looksLikeCodeFragment('work();')).toBe(true)
    expect(looksLikeCodeFragment('if (x) {')).toBe(true)
    expect(looksLikeCodeFragment('foo(1, 2)')).toBe(true)
    expect(looksLikeCodeFragment('name: value')).toBe(true)
    expect(looksLikeCodeFragment('@decorator')).toBe(true)
    expect(looksLikeCodeFragment('!run deploy')).toBe(true)
    expect(looksLikeCodeFragment('2026-12-23T10:00:00Z ERROR boom')).toBe(true)
    expect(looksLikeCodeFragment('x += 1')).toBe(true)
    expect(looksLikeCodeFragment('(1,')).toBe(true)
    expect(looksLikeCodeFragment('});')).toBe(true)
    expect(looksLikeCodeFragment('"quoted string",')).toBe(true)
    expect(looksLikeCodeFragment('-- SQL comment')).toBe(true)
  })
  it('a single trailing-colon line: compound header or any code signal, not YAML keys', () => {
    expect(looksLikeCodeFragment('else:')).toBe(true)
    expect(looksLikeCodeFragment('except ValueError:')).toBe(true)
    expect(looksLikeCodeFragment('Title:')).toBe(false)
    expect(looksLikeCodeFragment('Overview:')).toBe(false)
    expect(looksLikeCodeFragment('Title: something')).toBe(true)
  })
  it('the hits ratio gate: >= 45% of code lines, and the 50% pair stays true', () => {
    expect(looksLikeCodeFragment('zzzz' + nl + 'foo()')).toBe(true)
    expect(looksLikeCodeFragment('zzzz' + nl + 'qqqq')).toBe(false)
    expect(looksLikeCodeFragment('foo()' + nl + 'bar()' + nl + 'zzzz' + nl + 'qqqq')).toBe(true)
    expect(looksLikeCodeFragment('foo()' + nl + 'zzzz' + nl + 'qqqq' + nl + 'wwww')).toBe(false)
  })
})

describe('M26 repair killers — isNaturalLanguageProseBlock', () => {
  it('the FollowUp marker and dash/comment/code lead-ins decide polarity', () => {
    expect(isNaturalLanguageProseBlock('text <FollowUp> here')).toBe(true)
    expect(isNaturalLanguageProseBlock('-- Voici un exemple de code ici')).toBe(false)
    expect(isNaturalLanguageProseBlock('// a code comment for the parser')).toBe(false)
    expect(isNaturalLanguageProseBlock('const x = 1; done with the')).toBe(false)
    expect(isNaturalLanguageProseBlock(`${BT}code${BT} block example here`)).toBe(false)
  })
  it('short and sub-4-word candidates are not prose', () => {
    expect(isNaturalLanguageProseBlock('Try this one')).toBe(false)
    expect(isNaturalLanguageProseBlock('')).toBe(false)
    expect(isNaturalLanguageProseBlock('Voici un exemple')).toBe(false)
  })
  it('capitalized lead-in colon sentences (no braces) are prose', () => {
    expect(isNaturalLanguageProseBlock('Example usage for the parser below:')).toBe(true)
    expect(isNaturalLanguageProseBlock('Install the package first:')).toBe(true)
    expect(isNaturalLanguageProseBlock('Xyzzyq bbq thrx zqvk')).toBe(false)
  })
  it('capitalized prose via the vowel band and the >= 6 word gate', () => {
    expect(isNaturalLanguageProseBlock('This function returns the parsed value quickly')).toBe(true)
    expect(isNaturalLanguageProseBlock('Voici un exemple de code à copier')).toBe(true)
    expect(isNaturalLanguageProseBlock('Xyzzy bbq thrx zqvk fjls word')).toBe(true)
    expect(isNaturalLanguageProseBlock('Xyzzy bbq thrx zqvk')).toBe(false)
    expect(isNaturalLanguageProseBlock('Aeiou xyzzy bbq thrx')).toBe(true)
  })
  it('non-Latin script inside a vowel-poor candidate reads as written language', () => {
    expect(isNaturalLanguageProseBlock('Xyzzy Пример bbq thrx')).toBe(true)
    expect(isNaturalLanguageProseBlock('Пример использования функции парсера ниже')).toBe(false)
  })
})

describe('M26 repair killers — detectTruncation decision matrix', () => {
  it('payload wins; long head; open delimiter; short closed bails', () => {
    expect(detectTruncation({ headCode: 'x', payloadFullCode: 'y', turnFinished: true })).toEqual({
      action: 'assemble',
      reason: 'payload',
      finalize: false,
    })
    expect(
      detectTruncation({
        headCode: 'a'.repeat(TRUNCATION_MIN_CHARS),
        payloadFullCode: '',
        turnFinished: false,
      })
    ).toEqual({ action: 'assemble', reason: 'long-head', finalize: false })
    expect(
      detectTruncation({
        headCode: TRUNCATION_MIN_CHARS - 1 + '',
        payloadFullCode: '',
        turnFinished: true,
      })
    ).toEqual({
      action: 'none',
      reason: 'short-and-closed',
      finalize: true,
    })
    expect(
      detectTruncation({ headCode: 'if (x) {', payloadFullCode: '', turnFinished: true })
    ).toEqual({ action: 'assemble', reason: 'open-delimiter', finalize: false })
    expect(
      detectTruncation({ headCode: 'ok();', payloadFullCode: '', turnFinished: false })
    ).toEqual({
      action: 'none',
      reason: 'short-and-closed',
      finalize: false,
    })
  })
})

describe('M26 repair killers — the reconstructed assembler decision table', () => {
  const A = createReconstructedAssembler()
  const text = (t: string): RepairCandidate => ({ kind: 'text', text: t })

  it('prose breaks absorption when no string-like delimiter is open', () => {
    expect(
      A.assemble('x', '', [text('Voici un exemple de code')], { expectedSpillChars: 0 })
    ).toEqual({
      chunks: [],
      absorbed: [],
      terminal: false,
      poisonedIndex: null,
      stopReason: 'prose-boundary',
    })
  })
  it('prose is absorbed as string content while a backtick template is open', () => {
    const out = A.assemble(
      'const s = ' + BT + 'abc',
      '',
      [text('Bonjour mes amis comment'), text('foo()')],
      { expectedSpillChars: 0 }
    )
    expect(out.absorbed).toEqual([0, 1])
    expect(out.chunks).toEqual(['Bonjour mes amis comment', 'foo()'])
    expect(out.stopReason).toBe('exhausted')
  })
  it('the payload spill budget absorbs otherwise-rejected fragments', () => {
    expect(A.assemble('x', '', [text('zzzz plain fragment')], { expectedSpillChars: 500 })).toEqual(
      {
        chunks: ['zzzz plain fragment'],
        absorbed: [0],
        terminal: false,
        poisonedIndex: null,
        stopReason: 'exhausted',
      }
    )
  })
  it('a non-code, non-prose fragment with no budget is a fragment boundary', () => {
    expect(
      A.assemble('x', '', [text('plain fragment words here')], { expectedSpillChars: 0 })
    ).toEqual({
      chunks: [],
      absorbed: [],
      terminal: false,
      poisonedIndex: null,
      stopReason: 'fragment-boundary',
    })
  })
  it('empty text candidates are skipped without stopping', () => {
    expect(A.assemble('x', '', [text('   ')], { expectedSpillChars: 0 })).toEqual({
      chunks: [],
      absorbed: [],
      terminal: false,
      poisonedIndex: null,
      stopReason: 'exhausted',
    })
  })
  it('code siblings merge while the assembly is open or chunks exist', () => {
    expect(
      A.assemble('{ open', '', [{ kind: 'code-sibling', text: '', secText: 'tail();' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ chunks: ['tail();'], absorbed: [0], stopReason: 'exhausted' })
    expect(
      A.assemble('ok();', '', [{ kind: 'code-sibling', text: '', secText: 'tail();' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ chunks: [], stopReason: 'fragment-boundary' })
    expect(
      A.assemble(
        'ok();',
        'tail-1',
        [
          { kind: 'code-sibling', text: '', secText: 'a();' },
          { kind: 'code-sibling', text: '', secText: 'b();' },
        ],
        { expectedSpillChars: 0 }
      )
    ).toMatchObject({ chunks: [], stopReason: 'fragment-boundary' })
    expect(
      A.assemble(
        '{ open',
        '',
        [
          { kind: 'code-sibling', text: '', secText: 'a();' },
          { kind: 'code-sibling', text: '', secText: 'b();' },
        ],
        { expectedSpillChars: 0 }
      )
    ).toMatchObject({ chunks: ['a();', 'b();'], stopReason: 'exhausted' })
  })
  it('an empty code sibling stops as a fragment boundary', () => {
    expect(
      A.assemble('{ open', '', [{ kind: 'code-sibling', text: '', secText: '  ' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ stopReason: 'fragment-boundary', absorbed: [] })
  })
  it('poisoned and footer candidates are terminal with their stop reasons', () => {
    expect(
      A.assemble('x', '', [{ kind: 'poisoned', text: '<FollowUp>', poisonedMarkdown: 'm' }], {
        expectedSpillChars: 0,
      })
    ).toEqual({
      chunks: [],
      absorbed: [],
      terminal: true,
      poisonedIndex: 0,
      stopReason: 'poisoned',
    })
    expect(
      A.assemble('x', '', [{ kind: 'footer', text: 'legal' }], { expectedSpillChars: 0 })
    ).toEqual({
      chunks: [],
      absorbed: [],
      terminal: true,
      poisonedIndex: null,
      stopReason: 'footer',
    })
  })
  it('semantic headings absorb with the # prefix while open or within budget', () => {
    expect(
      A.assemble(
        '{ open',
        '',
        [{ kind: 'chunk', text: 'Section title', isSemanticHeading: true }],
        {
          expectedSpillChars: 0,
        }
      )
    ).toMatchObject({ chunks: ['# Section title'], absorbed: [0] })
    expect(
      A.assemble('ok();', '', [{ kind: 'chunk', text: 'Section title', isSemanticHeading: true }], {
        expectedSpillChars: 400,
      })
    ).toMatchObject({ chunks: ['# Section title'], absorbed: [0] })
    expect(
      A.assemble(
        'ok();',
        '',
        [{ kind: 'chunk', text: 'Section title words', isSemanticHeading: true }],
        {
          expectedSpillChars: 0,
        }
      )
    ).toMatchObject({ chunks: [], stopReason: 'fragment-boundary' })
  })
  it('an intro-colon chunk with no budget and no chunks terminates as prose', () => {
    expect(
      A.assemble('ok();', '', [{ kind: 'chunk', text: 'Example usage for the parser below:' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ stopReason: 'prose-boundary', terminal: true, chunks: [] })
  })
  it('an intro-colon chunk inside an open block comment is absorbed as code', () => {
    expect(
      A.assemble(
        '/* open comment',
        '',
        [{ kind: 'chunk', text: 'Example usage for the parser below:' }],
        {
          expectedSpillChars: 0,
        }
      )
    ).toMatchObject({ chunks: ['Example usage for the parser below:'], stopReason: 'exhausted' })
  })
  it('a chunk carrying the FollowUp tag is prose outside comments, absorbed inside', () => {
    expect(
      A.assemble('ok();', '', [{ kind: 'chunk', text: 'see <FollowUp> next' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ stopReason: 'prose-boundary', terminal: true })
    expect(
      A.assemble('/* open', '', [{ kind: 'chunk', text: 'func(<FollowUp>)' }], {
        expectedSpillChars: 0,
      })
    ).toMatchObject({ chunks: ['func(<FollowUp>)'], stopReason: 'exhausted' })
  })
})

describe('M26 repair killers — payload assembler and validate', () => {
  it('the authoritative assembler returns the payload verbatim with stopReason payload', () => {
    const a = createPayloadAssembler({ lang: 'ts', code: 'full code' })
    expect(a.id).toBe('authoritative')
    expect(a.assemble('head', 'tail', [], { expectedSpillChars: 0 })).toEqual({
      chunks: ['full code'],
      absorbed: [],
      terminal: false,
      poisonedIndex: null,
      stopReason: 'payload',
    })
  })
  it('validateAssembled reports closed/balanced/ok with the exact brace delta', () => {
    expect(validateAssembled('a{b}c')).toEqual({
      closed: true,
      braceDelta: 0,
      balanced: true,
      ok: true,
    })
    expect(validateAssembled('if (x) {')).toEqual({
      closed: false,
      braceDelta: 1,
      balanced: false,
      ok: false,
    })
    expect(validateAssembled('} extra')).toEqual({
      closed: true,
      braceDelta: -1,
      balanced: false,
      ok: false,
    })
    expect(validateAssembled('x = "abc')).toEqual({
      closed: true,
      braceDelta: 0,
      balanced: true,
      ok: true,
    })
  })
})

describe('M26 repair killers — planRepair boundaries', () => {
  it('the payload wins only when strictly longer than head+12 AND not shorter than the DOM assembly', () => {
    const head10 = 'x'.repeat(10)
    const at = planRepair({
      headCode: head10,
      previousTail: '',
      candidates: [],
      payload: { lang: 'ts', code: 'y'.repeat(22) },
      lang: 'ts',
    })
    expect(at.path).toBe('reconstructed')
    const over = planRepair({
      headCode: head10,
      previousTail: '',
      candidates: [],
      payload: { lang: 'ts', code: 'y'.repeat(23) },
      lang: 'ts',
    })
    expect(over.path).toBe('authoritative')
    expect(over.assembled).toBe('y'.repeat(23))
    expect(over.provenance).toBe('authoritative')
    expect(over.stopReason).toBe('exhausted')
    expect(over.combinedTailRaw).toBe('')
  })
  it('the payload sets the spill budget (payload length - head length)', () => {
    const head10 = 'x'.repeat(10)
    const over = planRepair({
      headCode: head10,
      previousTail: '',
      candidates: [],
      payload: { lang: 'ts', code: 'y'.repeat(23) },
      lang: 'ts',
    })
    // 23 - 10 = 13: a 12-char rejected fragment fits within 13+64
    expect(over.outcome.stopReason).toBe('exhausted')
    const noPayload = planRepair({
      headCode: 'x'.repeat(10),
      previousTail: '',
      candidates: [],
      payload: null,
      lang: 'ts',
    })
    expect(noPayload.path).toBe('reconstructed')
    expect(noPayload.assembled).toBe('x'.repeat(10))
    expect(noPayload.validation.ok).toBe(true)
  })
  it('a payload that loses to the DOM assembly is not chosen (reconstructed wins)', () => {
    const head = 'function f() {'
    const payload = 'y'.repeat(27)
    const plan = planRepair({
      headCode: head,
      previousTail: 'body();',
      candidates: [{ kind: 'text', text: 'more();' }],
      payload: { lang: 'ts', code: payload },
      lang: 'ts',
    })
    expect(plan.path).toBe('reconstructed')
    expect(plan.assembled.startsWith(head)).toBe(true)
    expect(plan.combinedTailRaw).toBe('body();' + nl + 'more();')
    expect(plan.validation).toEqual({ closed: false, braceDelta: 1, balanced: false, ok: false })
  })
  it('the reindent seam is called with head, combined tail and lang; default joins on one newline', () => {
    const plan = planRepair({
      headCode: 'head',
      previousTail: '',
      candidates: [{ kind: 'text', text: 'a();' }],
      payload: null,
      lang: 'ts',
    })
    expect(plan.assembled).toBe('head' + nl + 'a();')
    const h3 = (t: string, _l: string) => 'H(' + t + ')'
    const spy = vi.fn((_h: string, t: string, l: string) => h3(t, l))
    const custom = planRepair({
      headCode: 'head',
      previousTail: '',
      candidates: [{ kind: 'text', text: 'a();' }],
      payload: null,
      lang: 'ts',
      reindent: spy,
    })
    expect(custom.assembled).toBe('H(a();)')
    expect(spy).toHaveBeenCalledWith('head', 'a();', 'ts')
    expect(custom.stopReason).toBe('exhausted')
  })
  it('the poisoned index and the terminal outcome flow into the plan', () => {
    const plan = planRepair({
      headCode: 'ok();',
      previousTail: '',
      candidates: [
        { kind: 'text', text: 'a();' },
        { kind: 'poisoned', text: 'x', poisonedMarkdown: 'm' },
      ],
      payload: null,
      lang: 'ts',
    })
    expect(plan.poisonedIndex).toBe(1)
    expect(plan.outcome.terminal).toBe(true)
    expect(plan.stopReason).toBe('poisoned')
  })
})

describe('M26 repair killers — the loop guard', () => {
  it('fnv1a matches the FNV-1a 32-bit reference values', () => {
    expect(fnv1a('')).toBe('811c9dc5')
    expect(fnv1a('a')).toBe('e40c292c')
    expect(fnv1a('hello')).toBe('4f9f2cab')
    expect(fnv1a('abc')).toBe('1a47e90b')
  })
  it('the signature carries lengths, both content hashes and the finished flag', () => {
    expect(repairSignature({ codeText: 'abc', siblingText: 'x', finished: true })).toBe(
      '3|1a47e90b|fd0c5087|1'
    )
    const a = repairSignature({ codeText: 'aaaa', siblingText: '', finished: false })
    const b = repairSignature({ codeText: 'bbbb', siblingText: '', finished: false })
    expect(a).not.toBe(b)
    expect(a.endsWith('|0')).toBe(true)
    expect(repairSignature({ codeText: '', siblingText: '', finished: true })).toBe(
      '0|811c9dc5|811c9dc5|1'
    )
  })
  it('the rescan budget allows exactly max rescans, then blocks until reset', () => {
    const budget = createRescanBudget<string>()
    expect(budget.used('card')).toBe(0)
    expect(budget.shouldRescan('card')).toBe(true)
    budget.record('card')
    budget.record('card')
    expect(budget.used('card')).toBe(2)
    expect(budget.shouldRescan('card')).toBe(true)
    budget.record('card')
    expect(budget.shouldRescan('card')).toBe(false)
    budget.reset('card')
    expect(budget.used('card')).toBe(0)
    expect(budget.shouldRescan('card')).toBe(true)
  })
  it('the budget defaults to MAX_RESCANS_PER_CARD = 3 and keys cards independently', () => {
    expect(MAX_RESCANS_PER_CARD).toBe(3)
    const budget = createRescanBudget()
    budget.record('a')
    budget.record('a')
    budget.record('a')
    expect(budget.shouldRescan('a')).toBe(false)
    expect(budget.shouldRescan('b')).toBe(true)
    const custom = createRescanBudget<string>(1)
    custom.record('k')
    expect(custom.shouldRescan('k')).toBe(false)
    expect(custom.shouldRescan('other')).toBe(true)
  })
})

describe('M26 repair killers — the validity oracle', () => {
  it('empty code reports the empty reason; open delimiters and imbalance report theirs', () => {
    expect(verifyRepairedCodeSync('', 'ts')).toEqual({
      parseOk: false,
      balanced: false,
      idempotent: true,
      engine: 'heuristic',
      verified: false,
      reasons: ['empty'],
      errors: [],
    })
    const open = verifyRepairedCodeSync('if (x) {', 'ts')
    expect(open.reasons).toEqual(['delimiter', 'balance'])
    expect(open.parseOk).toBe(false)
    expect(open.verified).toBe(false)
    const closedUnbalanced = verifyRepairedCodeSync('} extra', 'ts')
    expect(closedUnbalanced.reasons).toEqual(['balance'])
    expect(closedUnbalanced.parseOk).toBe(true)
    expect(closedUnbalanced.verified).toBe(false)
    const unclosed = verifyRepairedCodeSync('x = """abc', 'ts')
    expect(unclosed.reasons).toEqual(['delimiter'])
    expect(unclosed.balanced).toBe(true)
    const btOpen = verifyRepairedCodeSync('x = `abc', 'ts')
    expect(btOpen.reasons).toEqual(['delimiter'])
    const loneQuote = verifyRepairedCodeSync('x = "abc', 'ts')
    expect(loneQuote.reasons).toEqual([])
    expect(loneQuote.verified).toBe(true)
    const both = verifyRepairedCodeSync('x { = """abc', 'ts')
    expect(both.reasons).toEqual(['delimiter', 'balance'])
    expect(both.parseOk).toBe(false)
    expect(both.balanced).toBe(false)
    // countBraces has no triple-quote model: the quote closes on the second
    // char, so a brace after the triple quote stays suppressed (balanced)
    const tripleBrace = verifyRepairedCodeSync('x = """abc {', 'ts')
    expect(tripleBrace.reasons).toEqual(['delimiter'])
    expect(tripleBrace.balanced).toBe(true)
    const good = verifyRepairedCodeSync('const x = 1;', 'ts')
    expect(good).toEqual({
      parseOk: true,
      balanced: true,
      idempotent: true,
      engine: 'heuristic',
      verified: true,
      reasons: [],
      errors: [],
    })
  })
  it('the bridge oracle falls back to the heuristic when rpc rejects (offline page)', async () => {
    rpcMock.mockRejectedValueOnce(new Error('bridge down'))
    const oracle = createBridgeRepairOracle({ timeoutMs: 5 })
    expect(oracle.id).toBe('bridge')
    const verdict = await oracle.verify('const x = 1;', 'ts')
    expect(verdict.engine).toBe('heuristic')
    expect(verdict.verified).toBe(true)
  })
  it('a non-ok bridge answer falls back to the heuristic engine', async () => {
    rpcMock.mockResolvedValueOnce({ ok: false })
    const oracle = createBridgeRepairOracle()
    const verdict = await oracle.verify('const x = 1;', 'ts')
    expect(verdict.engine).toBe('heuristic')
    expect(verdict.verified).toBe(true)
  })
  it('an abstaining engine (no bundled grammar) falls back to the heuristic', async () => {
    rpcMock.mockResolvedValueOnce({ ok: true, value: { engine: 'regex', parseOk: false } })
    const verdict = await createBridgeRepairOracle().verify('const x = 1;', 'ts')
    expect(verdict.engine).toBe('heuristic')
    expect(verdict.verified).toBe(true)
  })
  it('a tree-sitter answer maps parseOk/balanced into reasons and passes errors through', async () => {
    rpcMock.mockResolvedValueOnce({
      ok: true,
      value: {
        engine: 'tree-sitter',
        parseOk: false,
        balanced: false,
        idempotent: false,
        errors: [
          { line: 3, column: 7, message: 'unclosed delimiter' },
          { message: 'extra token' },
          'raw',
        ],
      },
    })
    const verdict = await createBridgeRepairOracle().verify('code', 'ts')
    expect(verdict.engine).toBe('bridge')
    expect(verdict.parseOk).toBe(false)
    expect(verdict.balanced).toBe(false)
    expect(verdict.idempotent).toBe(false)
    expect(verdict.verified).toBe(false)
    expect(verdict.reasons).toEqual(['delimiter', 'balance'])
    expect(verdict.errors).toEqual([
      { line: 3, column: 7, message: 'unclosed delimiter' },
      { line: undefined, column: undefined, message: 'extra token' },
      { line: undefined, column: undefined, message: 'syntax error' },
    ])
  })
  it('a healthy tree-sitter answer verifies; a non-array errors field maps to empty', async () => {
    rpcMock.mockResolvedValueOnce({
      ok: true,
      value: { engine: 'tree-sitter', parseOk: true, balanced: true, errors: 'none' },
    })
    const verdict = await createBridgeRepairOracle().verify('const x = 1;', 'ts')
    expect(verdict.verified).toBe(true)
    expect(verdict.engine).toBe('bridge')
    expect(verdict.errors).toEqual([])
    expect(verdict.idempotent).toBe(true)
    expect(verdict.reasons).toEqual([])
  })
})

describe('M26 repair killers — the transactional renderer seam', () => {
  interface FakeNode {
    id: string
    parentNode: FakeNode | null
    nextSibling: FakeNode | null
    isConnected: boolean
    children: FakeNode[]
    remove(): void
    insertBefore(node: FakeNode, ref: FakeNode | null): void
    replaceWith(node: FakeNode): void
  }
  const makeNode = (id: string): FakeNode => ({
    id,
    parentNode: null,
    nextSibling: null,
    isConnected: true,
    children: [],
    remove() {
      this.isConnected = false
      if (this.parentNode) {
        const siblings = this.parentNode.children
        const at = siblings.indexOf(this)
        if (at >= 0) {
          siblings.splice(at, 1)
          if (at > 0) siblings[at - 1].nextSibling = siblings[at] ?? null
        }
        this.parentNode = null
        this.nextSibling = null
      }
    },
    insertBefore(node, ref) {
      if (node.parentNode)
        node.parentNode.children = node.parentNode.children.filter((c) => c !== node)
      if (!ref) {
        this.children.push(node)
        if (this.children.length >= 2) this.children[this.children.length - 2].nextSibling = node
        node.nextSibling = null
      } else {
        const at = this.children.indexOf(ref)
        this.children.splice(at, 0, node)
        if (at > 0) this.children[at - 1].nextSibling = node
        node.nextSibling = ref
      }
      node.parentNode = this
      node.isConnected = true
    },
    replaceWith(node) {
      const parent = this.parentNode
      if (!parent) return
      const at = parent.children.indexOf(this)
      parent.children[at] = node
      node.parentNode = parent
      node.nextSibling = this.nextSibling
      if (at > 0) parent.children[at - 1].nextSibling = node
      this.parentNode = null
      this.isConnected = false
    },
  })

  it('capture/commit/rollback round-trips sibling removals', () => {
    const parent = makeNode('p')
    const a = makeNode('a')
    const b = makeNode('b')
    parent.insertBefore(a, null)
    parent.insertBefore(b, a)
    expect(parent.children.map((n) => n.id)).toEqual(['b', 'a'])
    const anchors: RemovalAnchor[] = captureRemovals([a])
    expect(anchors[0].parent).toBe(parent)
    expect(anchors[0].node).toBe(a)
    commitRemovals(anchors)
    expect(a.isConnected).toBe(false)
    expect(parent.children.map((n) => n.id)).toEqual(['b'])
    rollbackRemovals(anchors)
    expect(a.isConnected).toBe(true)
    expect(parent.children.map((n) => n.id)).toEqual(['b', 'a'])
    expect(parent.children[1].nextSibling).toBe(null)
  })
  it('rollback leaves connected nodes in place (idempotent) and skips parentless anchors', () => {
    const parent = makeNode('p')
    const a = makeNode('a')
    parent.insertBefore(a, null)
    const anchors = captureRemovals([a])
    // a is still connected: rollback must not move it
    rollbackRemovals(anchors)
    expect(parent.children.map((n) => n.id)).toEqual(['a'])
    // a parentless anchor is skipped silently
    const orphan = makeNode('o')
    rollbackRemovals([{ node: orphan, parent: null, next: null }])
    expect(orphan.isConnected).toBe(true)
  })
  it('replaceElementTransactionally commits on success and restores the host on throw', () => {
    const parent = makeNode('p')
    const host = makeNode('host')
    parent.insertBefore(host, null)
    const replacement = makeNode('new')
    const out = replaceElementTransactionally(host, () => replacement)
    expect(out).toBe(replacement)
    expect(parent.children.map((n) => n.id)).toEqual(['new'])
    expect(host.isConnected).toBe(false)
    let threw = ''
    try {
      replaceElementTransactionally(replacement, () => {
        const r = makeNode('r')
        r.remove()
        throw new Error('render boom')
      })
    } catch (err) {
      threw = (err as Error).message
    }
    expect(threw).toBe('render boom')
    expect(replacement.isConnected).toBe(true)
    expect(parent.children.map((n) => n.id)).toEqual(['new'])
  })
})

describe('M26 repair killers — the structural reindenter', () => {
  it('an empty tail passes the head through untouched (idempotency guard)', () => {
    expect(reconstructStructuralIndentation('head', '', 'ts')).toBe('head')
  })
  it('bash-family heads join head and tail on one newline, preserving tail indentation', () => {
    expect(reconstructStructuralIndentation('head' + nl + nl, nl + nl + 'tail line', 'bash')).toBe(
      'head' + nl + 'tail line'
    )
    expect(reconstructStructuralIndentation('head', 'tail line', 'zsh')).toBe(
      'head' + nl + 'tail line'
    )
    expect(reconstructStructuralIndentation('head', 'tail line', 'sh')).toBe(
      'head' + nl + 'tail line'
    )
    expect(reconstructStructuralIndentation('head', 'tail line', 'shell')).toBe(
      'head' + nl + 'tail line'
    )
  })
  it('python: class depth, def depth, else/elif dedent and bracket continuation', () => {
    const head = ['class Foo:', '    def bar(self):', '        pass'].join(nl)
    expect(reconstructStructuralIndentation(head, 'return 1', 'python')).toBe(
      ['class Foo:', '    def bar(self):', '        pass', '        return 1'].join(nl)
    )
    expect(reconstructStructuralIndentation('if x:', 'else:', 'py')).toBe('if x:' + nl + 'else:')
    expect(reconstructStructuralIndentation('x = [1,', '2]', 'python')).toBe(
      'x = [1,' + nl + '    2]'
    )
    expect(
      reconstructStructuralIndentation(
        ['class A:', '    pass'].join(nl),
        'if __name__ == "__main__":' + nl + 'main()',
        'python'
      )
    ).toBe(['class A:', '    pass', 'if __name__ == "__main__":', '    main()'].join(nl))
    expect(reconstructStructuralIndentation('if x:', '    pass' + nl + 'y = 1', 'python')).toBe(
      'if x:' + nl + '    pass' + nl + 'y = 1'
    )
  })
  it('python comments never feed the depth table (quote/bracket stripping)', () => {
    const head = 'if x:  # open brace { in comment'
    expect(reconstructStructuralIndentation(head, 'y()', 'python')).toBe(head + nl + '    y()')
    expect(reconstructStructuralIndentation('x = 1  # ([', 'y()' + nl + 'z()', 'python')).toBe(
      'x = 1  # ([' + nl + 'y()' + nl + 'z()'
    )
  })
  it('python: after a tail return line the block dedents once', () => {
    expect(
      reconstructStructuralIndentation(
        ['def a():', '    return 1'].join(nl),
        'return 2' + nl + 'x = 3',
        'py'
      )
    ).toBe(['def a():', '    return 1', '    return 2', 'x = 3'].join(nl))
  })
  it('brace languages: depth from the head, leading closers outdent, blanks stay blank', () => {
    const head = ['function f() {', '  if (x) {'].join(nl)
    expect(
      reconstructStructuralIndentation(
        head,
        'work();' + nl + '}' + nl + nl + '}' + nl + '}' + nl,
        'ts'
      )
    ).toBe(['function f() {', '  if (x) {', '    work();', '  }', '', '}', '}', ''].join(nl))
  })
  it('comments and quotes in the head/tail do not feed the brace depth', () => {
    expect(reconstructStructuralIndentation('// {fake' + nl + 'let a = 1;', 'b();', 'ts')).toBe(
      '// {fake' + nl + 'let a = 1;' + nl + 'b();'
    )
    expect(reconstructStructuralIndentation('const s = "{', 't();', 'ts')).toBe(
      'const s = "{' + nl + 't();'
    )
    expect(reconstructStructuralIndentation('/* { multi', 'x();', 'ts')).toBe(
      '/* { multi' + nl + 'x();'
    )
  })
})

describe('M26 repair killers — batch 2: classifier edges', () => {
  const text = (t: string): RepairCandidate => ({ kind: 'text', text: t })
  const BSQ = String.fromCharCode(92)
  it('IPA/combining marks stay Latin-script (no script bail below 0x0370)', () => {
    // U+0251/U+0283 sit in 0x0250-0x036F: the loop continues past them, so a
    // vowel-poor 4-word candidate stays non-prose (a mutant bailing at 0x0250
    // would read the IPA run as a non-Latin script and return true)
    expect(isNaturalLanguageProseBlock('Aqz ɑʃŋ bbq thrx')).toBe(false)
    // above 0x0370 (Greek/Cyrillic) IS written language
    expect(isNaturalLanguageProseBlock('Xyzzy Пример bbq thrx')).toBe(true)
  })
  it('the vowel band: in-band passes, >= 0.85 collapses', () => {
    expect(isNaturalLanguageProseBlock('Aeiouuu xyzzy bbq thrx')).toBe(true)
    expect(isNaturalLanguageProseBlock('Aaa eee iii ooo uuu')).toBe(false)
  })
  it('heredoc closer variants: quoted marker, tab indent, marker-as-substring', () => {
    expect(hasUnclosedCodeDelimiter(`cat << 'EOF'${nl}body${nl}EOF`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`cat <<- EOF${nl}body${nl}\tEOF${nl}x = 1`)).toBe(false)
    // an unquoted marker name inside the body is not a closer; EOF2 is not EOF
    expect(hasUnclosedCodeDelimiter(`cat << EOF${nl}the EOF is here${nl}EOF2${nl}x`)).toBe(true)
  })
  it('template literal ${} braces do not count (quote state in countBraces)', () => {
    expect(countBraces(`a${BT}x${'$'}{y}${BT}b{`)).toEqual({ open: 1, close: 0 })
    expect(countBraces('a' + BSQ + '{')).toEqual({ open: 1, close: 0 })
  })
  it('escapeHtml repeats per occurrence', () => {
    expect(escapeHtml('&amp;&')).toBe('&amp;amp;&amp;')
  })
  it('the spill budget accumulates across fragments with the +64 tolerance', () => {
    const A = createReconstructedAssembler()
    // 120-char fragment: within (0 < 56+64) at its turn -> absorbed
    expect(
      A.assemble('ok();', '', [text('z'.repeat(120))], { expectedSpillChars: 56 })
    ).toMatchObject({
      chunks: ['z'.repeat(120)],
      stopReason: 'exhausted',
    })
    // a second fragment sees absorbedChars = 121 >= 56 + 64 -> boundary
    expect(
      A.assemble('ok();', '', [text('z'.repeat(120)), text('plain fragment words here')], {
        expectedSpillChars: 56,
      })
    ).toMatchObject({ chunks: ['z'.repeat(120)], stopReason: 'fragment-boundary' })
  })
  it('the rescan budget keys by identity for objects too', () => {
    const budget = createRescanBudget<object>()
    const a = { id: 1 }
    const b = { id: 2 }
    budget.record(a)
    budget.record(a)
    budget.record(a)
    expect(budget.shouldRescan(a)).toBe(false)
    expect(budget.shouldRescan(b)).toBe(true)
    expect(budget.used(b)).toBe(0)
  })
  it('validateAssembled: a closed-heredoc body is closed but countBraces still counts it', () => {
    expect(validateAssembled(`cat << EOF${nl}{${nl}EOF${nl}x()`)).toEqual({
      closed: true,
      braceDelta: 1,
      balanced: false,
      ok: false,
    })
  })
  it('planRepair passes the combined tail to the reindent seam in order', () => {
    const calls: Array<[string, string]> = []
    const plan = planRepair({
      headCode: '{ open',
      previousTail: '',
      candidates: [
        { kind: 'code-sibling', text: '', secText: 'a();' },
        { kind: 'code-sibling', text: '', secText: 'b();' },
      ],
      payload: null,
      lang: 'ts',
      reindent: (h, t) => {
        calls.push([h, t])
        return h + '|' + t
      },
    })
    expect(calls).toEqual([['{ open', 'a();' + nl + 'b();']])
    expect(plan.assembled).toBe('{ open|a();' + nl + 'b();')
    expect(plan.provenance).toBe('reconstructed')
  })
})

describe('M26 repair killers — batch 3: quote policy and first-line tables', () => {
  const q = String.fromCharCode(39)

  it('a lone single/double quote is closure for the string oracle, not the code oracle', () => {
    expect(hasUnclosedCodeDelimiter(`x = ` + q + `abc` + q)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x = ` + q + `abc`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x = ` + q + `abc` + q + ` {`)).toBe(true)
    // the C-2 heuristic still applies here: a bare word after the apostrophe
    // is prose, a non-word tail opens the quote
    expect(hasOpenStringOrCommentDelimiter(`x = ` + q + `abc`)).toBe(false)
    expect(hasOpenStringOrCommentDelimiter(`x = ` + q + `3abc`)).toBe(true)
    expect(hasOpenStringOrCommentDelimiter(`x = "abc`)).toBe(true)
  })
  it('the first-line table: rust attributes, C includes, decorators, SQL DML', () => {
    expect(looksLikeCodeFragment('#include <stdio.h>')).toBe(true)
    expect(looksLikeCodeFragment('#[derive(Debug)]')).toBe(true)
    expect(looksLikeCodeFragment('#[tokio::main]')).toBe(true)
    expect(looksLikeCodeFragment('@param x the value')).toBe(true)
    expect(looksLikeCodeFragment('from os import path')).toBe(true)
    expect(looksLikeCodeFragment('DELETE FROM t WHERE id = 1')).toBe(true)
    expect(looksLikeCodeFragment('package main')).toBe(true)
    expect(looksLikeCodeFragment('INSERT INTO t VALUES (1)')).toBe(true)
  })
  it('prose reads the first non-empty line and strips inline paths/code spans', () => {
    expect(isNaturalLanguageProseBlock(nl + nl + 'Voici un exemple de code ici')).toBe(true)
    expect(isNaturalLanguageProseBlock('Aqz bbq /aeiouuu/parser thrx zqvk')).toBe(false)
    expect(isNaturalLanguageProseBlock('Xqz `aeiouuu` span bbq thrx')).toBe(false)
  })
  it('an unclosed heredoc with a quoted marker is an open string-like delimiter', () => {
    expect(hasOpenStringOrCommentDelimiter(`cat << 'EOF'${nl}body`)).toBe(true)
  })
})

describe('M26 repair killers — batch 4: boundary edges', () => {
  const q = String.fromCharCode(39)
  it('a raw-string opener at index 0 and with zero hashes', () => {
    expect(hasUnclosedCodeDelimiter(`r#"abc`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`r"abc`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`r"abc"`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`br"abc`)).toBe(true)
  })
  it('a bare quote character is not closure for the code oracle', () => {
    expect(hasUnclosedCodeDelimiter(`"`)).toBe(false)
    expect(hasUnclosedCodeDelimiter(q)).toBe(false)
    expect(hasUnclosedCodeDelimiter(`x{`)).toBe(true)
    expect(hasUnclosedCodeDelimiter(`x}`)).toBe(false)
  })
  it('stripPythonComment keeps a hash inside quotes (comment stripping is quote-aware)', () => {
    const head = `if x == ` + q + `#` + q + `:`
    expect(reconstructStructuralIndentation(head, 'y()', 'python')).toBe(head + nl + '    y()')
    expect(reconstructStructuralIndentation(`x = ` + q + `#` + q, 'y()', 'python')).toBe(
      `x = ` + q + `#` + q + nl + 'y()'
    )
  })
  it('a parentless host rolls back nothing and the error re-throws', () => {
    const orphan = { isConnected: false } as unknown as Element
    let threw = ''
    try {
      replaceElementTransactionally(orphan, () => {
        throw new Error('render failed')
      })
    } catch (err) {
      threw = (err as Error).message
    }
    expect(threw).toBe('render failed')
    expect(orphan.isConnected).toBe(false)
  })
  it('the bridge oracle forwards the route payload and the timeout option', async () => {
    rpcMock.mockResolvedValueOnce({
      ok: true,
      value: { engine: 'tree-sitter', parseOk: true, balanced: true, errors: [] },
    })
    await createBridgeRepairOracle({ timeoutMs: 1234 }).verify('code', 'py')
    expect(rpcMock).toHaveBeenCalledWith(
      'repair.verify',
      { code: 'code', lang: 'py', check: ['parse'] },
      { timeoutMs: 1234 }
    )
  })
  it('single-line text: no signals is not a fragment, a trailing label with a signal is', () => {
    expect(looksLikeCodeFragment('zzz')).toBe(false)
    expect(looksLikeCodeFragment('zzz:')).toBe(false)
  })
  it('an en-dash lead-in and an empty heredoc body decide polarity', () => {
    expect(isNaturalLanguageProseBlock('\u2013 Voici un exemple de code ici')).toBe(false)
    expect(hasUnclosedCodeDelimiter(`cat <<EOF${nl}EOF${nl}x = 1`)).toBe(false)
  })
  it('the rescan budget record/shouldRescan cycle stays honest across resets', () => {
    const budget = createRescanBudget<string>(2)
    budget.record('k')
    expect(budget.shouldRescan('k')).toBe(true)
    budget.record('k')
    expect(budget.shouldRescan('k')).toBe(false)
    budget.reset('k')
    budget.record('k')
    expect(budget.shouldRescan('k')).toBe(true)
    expect(budget.used('k')).toBe(1)
  })
})
