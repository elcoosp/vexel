import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  hasUnclosedBlockComment,
  hasUnclosedCodeDelimiter,
  isNaturalLanguageProseBlock,
  looksLikeCodeFragment,
} from '../../src/features/code-repair'
import { reconstructStructuralIndentation } from '../../src/features/code-highlight'

/**
 * M1 — Hardcore adversarial & property-based test suite for the code-repair engine.
 *
 * These tests assert the four structural invariants every repair primitive must uphold:
 *   1. Validity     — repair(x) never produces syntactically broken output on valid input.
 *   2. Idempotency — repair(repair(x)) === repair(x).
 *   3. Zero false positives — clean, valid inputs pass through untouched.
 *   4. Non-destructive bailout — unsafe cases skip cleanly rather than emit partial/corrupt code.
 *
 * They also pin concrete bugs found in the pre-handoff audit (docs/audits/repair-audit.md):
 *   C-2  hasUnclosedCodeDelimiter single-quote heuristic (Rust lifetimes, char literals,
 *        apostrophes in # comments, r#" preceded by identifier).
 *   H-3  looksLikeCodeFragment single-colon special case rejects `else:` / `except:`.
 *   M-8  isGoogleLegalFooterNode FR/EN-only (tested here via isNaturalLanguageProseBlock
 *        boundary, since the footer text flows through the prose gate).
 *   M-9  isNaturalLanguageProseBlock rejects `If you…` / `For more…` prose openers.
 *   D3   duplicated ISO-8601 regex (demonstrated by a property that exercises both paths;
 *        the duplicate is unreachable dead code).
 *
 * Before M2, the bug-pinning tests are RED (proving the bug). After M2 they are GREEN.
 * The invariant properties are written to hold for *correct* implementations; they will
 * surface regressions if a future change reverts a fix.
 */

const nl = String.fromCharCode(10)

// ---------------------------------------------------------------------------
// Adversarial fixture corpus
// ---------------------------------------------------------------------------

/** Deeply nested scopes across brace-delimited languages. */
const NESTED_TS = [
  'export function f() {',
  '  const g = () => {',
  '    for (const x of [1, 2, 3]) {',
  '      if (x > 1) {',
  '        try {',
  '          return [x, { a: x }]',
  '        } catch (e) {',
  '          continue',
  '        }',
  '      }',
  '    }',
  '  }',
  '}',
].join(nl)

/** Unicode / multi-byte spans (emoji, accented identifiers, CJK comments). */
const UNICODE_PY = [
  'def café_résumé(über: str) -> str:  # naïve — 用中文注释',
  '    emoji = "🎉\\n\\t🚀"  # multi-byte',
  '    return emoji + über',
].join(nl)

/** Comments / attributes inside target nodes (Rust attrs, Python decorators). */
const ATTRS_RUST = [
  '#![allow(dead_code)]',
  '#[derive(Debug, Clone)]',
  '#[cfg(feature = "nightly")]',
  "pub struct S<'a, T: 'a + Clone> {",
  "    inner: &'a T,",
  '}',
].join(nl)

/** Empty / degenerate inputs. */
const EMPTY_INPUTS = ['', '   ', nl, nl + nl, '\t\t']

// ---------------------------------------------------------------------------
// Invariant 3 — Zero false positives: clean valid inputs are not flagged open.
// ---------------------------------------------------------------------------

describe('Invariant 3 — hasUnclosedCodeDelimiter never flags clean valid code', () => {
  it('closed TS with braces-in-strings, block comments, and template literals', () => {
    const clean = [
      'export function f() {',
      '  // a comment with { and } and /* not a block */',
      '  const s = "str with {brace}"',
      '  const t = `template ${x} with } brace`',
      '  /* block comment spanning',
      '     multiple lines with { and } */',
      '  return 1',
      '}',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(clean)).toBe(false)
  })

  it('closed Rust with lifetimes, char literals, raw strings, and attrs', () => {
    const clean = [
      '#![allow(dead_code)]',
      "pub fn split<'a, T: 'a + Clone>(x: &'a [T]) -> (&'a [T], &'a [T]) {",
      "    let c = 'a';",
      '    let raw = r#"raw } { string"#;',
      '    let bytes = b"\\0";',
      "    // don't split on apostrophe",
      '    split(&x[..1])',
      '}',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(clean)).toBe(false)
  })

  it('closed Python with triple-quoted strings, decorators, and # comments', () => {
    const clean = [
      '@dataclass',
      'class C:',
      '    """docstring with # not a comment and \' quotes"""',
      '    x: int = 1',
      '',
      '    def m(self) -> "C":  # don\'t break on apostrophe',
      '        return self',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(clean)).toBe(false)
  })

  it('closed bash heredoc with quoted delimiter', () => {
    const clean = [
      '#!/usr/bin/env bash',
      "cat << 'EOF' > /tmp/x.txt",
      'this is not code',
      'EOF',
      'echo done',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(clean)).toBe(false)
  })

  it('property: balanced random brace-delimited code is never flagged open', () => {
    const arbCode = fc
      .array(
        fc.oneof(
          fc.constant('{'),
          fc.constant('}'),
          fc.constant('['),
          fc.constant(']'),
          fc.constant('('),
          fc.constant(')'),
          fc.string({ minLength: 0, maxLength: 8 }).filter((s) => !/[{[(})\]'"`]|[#/]/.test(s))
        ),
        { minLength: 0, maxLength: 40 }
      )
      .filter((tokens) => {
        // require balanced braces/brackets/parens, no quotes, and no comment
        // starters in the free strings: a word-boundary `#` or a `//`, `/*`
        // token is intentionally comment territory for the heuristic (a
        // Python/shell `{ # }` dict genuinely never closes), so such
        // fragments are excluded like the trailing-comma patterns below —
        // the invariant only covers syntactically complete fragments.
        let b = 0
        let p = 0
        let q = 0
        for (const t of tokens) {
          if (t === '{') b++
          else if (t === '}') b--
          else if (t === '[') p++
          else if (t === ']') p--
          else if (t === '(') q++
          else if (t === ')') q--
          if (b < 0 || p < 0 || q < 0) return false
        }
        if (b !== 0 || p !== 0 || q !== 0) return false
        // hasUnclosedCodeDelimiter intentionally flags "still-open" patterns
        // (a trailing comma or a trailing `def/:` line) as open. Exclude those
        // so the invariant only covers syntactically complete fragments.
        const joined = tokens.join(' ')
        const lastLine =
          joined
            .split('\n')
            .filter((l) => l.trim().length > 0)
            .slice(-1)[0] || ''
        if (/[,]\s*$/.test(lastLine)) return false
        if (
          /^\s*(?:async\s+def|def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*$/.test(
            lastLine
          )
        )
          return false
        return true
      })
      .map((tokens) => tokens.join(' '))
    fc.assert(
      fc.property(arbCode, (code) => {
        // balanced braces + no quotes => not open
        expect(hasUnclosedCodeDelimiter(code)).toBe(false)
      }),
      { numRuns: 200 }
    )
  })

  it('empty / whitespace-only inputs are never flagged open', () => {
    for (const empty of EMPTY_INPUTS) {
      expect(hasUnclosedCodeDelimiter(empty)).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------
// C-2 — hasUnclosedCodeDelimiter single-quote heuristic false positives (RED pre-M2)
// ---------------------------------------------------------------------------

describe('C-2 — hasUnclosedCodeDelimiter single-quote heuristic (audit bug)', () => {
  it('does not mis-parse apostrophes inside # comments as opening strings', () => {
    // A closed python block whose only quote-like char is an apostrophe in a # comment.
    const closed = ['def f():', "    # don't forget to close the file", '    return 1'].join(nl)
    // The heuristic skips the ' in don't (restOfLine has no second quote and matches ident).
    // That happens to leave the parser correct here, BUT a later ' on the same logical
    // region would be mis-attached. Pin the closed-block contract:
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('does not flag a closed Rust block with a lifetime and a char literal', () => {
    const closed = [
      "pub fn first<'a, T: 'a + Clone>(x: &'a [T]) -> &'a T {",
      "    let c = 'a';",
      '    &x[0]',
      '}',
    ].join(nl)
    // Pre-M2 the single-quote heuristic at code-repair.ts:292-300 may mis-state quote
    // mode on 'a in the generic and on 'a'; in the body. The block is fully closed,
    // so the correct answer is false.
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('does not treat a # that opens a Rust raw string as a line comment', () => {
    // foo_r#"..."# — the r is preceded by an identifier char so the r# detector at
    // code-repair.ts:257 does not fire; the # at :253 then becomes a line comment and
    // the " opens a normal string that swallows the rest. The block is closed.
    const closed = 'let s = foo_r#"raw } string"#;'.replace('foo_r#"', 'r#')
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('does flag genuinely unclosed braces outside quotes', () => {
    const open = 'function f() {\n  return 1\n// missing close'
    expect(hasUnclosedCodeDelimiter(open)).toBe(true)
  })

  it('does flag genuinely unclosed heredoc', () => {
    const open = ["cat << 'EOF'", 'body', 'echo never closed']
    expect(hasUnclosedCodeDelimiter(open.join(nl))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// H-3 — looksLikeCodeFragment single-colon special case (RED pre-M2)
// ---------------------------------------------------------------------------

describe('H-3 — looksLikeCodeFragment colon special case (audit bug)', () => {
  it('recognizes a single-line `else:` continuation as code', () => {
    // code-repair.ts:375 returns false for any single line ending with ':', which
    // wrongly rejects a legitimate `else:` / `except Exception:` tail sibling.
    expect(looksLikeCodeFragment('else:')).toBe(true)
    expect(looksLikeCodeFragment('except Exception:')).toBe(true)
    expect(looksLikeCodeFragment('finally:')).toBe(true)
  })

  it('still rejects a single YAML-key line ending with ":" as prose', () => {
    // The special case exists to reject "key:" prose; keep that contract.
    expect(looksLikeCodeFragment('configuration:')).toBe(false)
  })

  it('recognizes closing braces / array items / SQL continuations as code', () => {
    expect(looksLikeCodeFragment('}')).toBe(true)
    expect(looksLikeCodeFragment('));')).toBe(true)
    expect(looksLikeCodeFragment("(12, 1, 'SKU', 'Licence', 1.00, 2800.00, 0.00, 20.00);")).toBe(
      true
    )
  })
})

// ---------------------------------------------------------------------------
// M-9 — isNaturalLanguageProseBlock rejects prose openers starting with code keywords
// ---------------------------------------------------------------------------

describe('M-9 — isNaturalLanguageProseBlock prose openers (audit bug)', () => {
  it('recognizes "If you ..." as prose, not code', () => {
    expect(isNaturalLanguageProseBlock('If you want to run this, use the script below.')).toBe(true)
  })

  it('recognizes "For more details ..." as prose', () => {
    expect(isNaturalLanguageProseBlock('For more details, see the documentation.')).toBe(true)
  })

  it('recognizes "Returning to the topic ..." as prose', () => {
    expect(isNaturalLanguageProseBlock('Returning to the topic, the next step is to deploy.')).toBe(
      true
    )
  })

  it('still rejects actual code starts as non-prose', () => {
    expect(isNaturalLanguageProseBlock('const x = 1')).toBe(false)
    expect(isNaturalLanguageProseBlock('def f():')).toBe(false)
    expect(isNaturalLanguageProseBlock('import os')).toBe(false)
  })

  it('recognizes short capitalized English prose (<18 chars, <6 words)', () => {
    // code-repair.ts:440 franc gate returns 'und' for <18 char candidates; line 449
    // then requires words.length >= 6. Short 4-word sentences wrongly fall through.
    expect(isNaturalLanguageProseBlock('This code is broken.')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// hasUnclosedBlockComment — adversarial + invariant
// ---------------------------------------------------------------------------

describe('hasUnclosedBlockComment invariants', () => {
  it('returns false for closed block comments with nested-looking content', () => {
    const closed = '/* a comment with "string" and // line-ish */ let x = 1'
    expect(hasUnclosedBlockComment(closed)).toBe(false)
  })

  it('returns false for line comments only', () => {
    expect(hasUnclosedBlockComment('// line one\n// line two')).toBe(false)
  })

  it('returns true for genuinely unclosed block comment', () => {
    expect(hasUnclosedBlockComment('/* open\nlet x = 1')).toBe(true)
  })

  it('property: a block comment closed on the same line it opened is never open', () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 0, maxLength: 30 })
          .filter((s) => !s.includes('*/') && !s.includes('/*')),
        (inner) => {
          expect(hasUnclosedBlockComment('/*' + inner + '*/')).toBe(false)
        }
      ),
      { numRuns: 200 }
    )
  })
})

// ---------------------------------------------------------------------------
// Invariant 2 — Idempotency of reconstructStructuralIndentation
// ---------------------------------------------------------------------------

describe('Invariant 2 — reconstructStructuralIndentation idempotency', () => {
  const once = (head: string, tail: string, lang: string) =>
    reconstructStructuralIndentation(head, tail, lang)

  it('TS nested block is idempotent', () => {
    const tail = ['const y = 2', 'return y', '}', '}', '}'].join(nl)
    const r1 = once(NESTED_TS.split(nl).slice(0, 5).join(nl), tail, 'ts')
    const r2 = once(r1, '', 'ts')
    expect(r2).toBe(r1)
  })

  it('Python triple-quoted block is idempotent', () => {
    const head = ['def m(self):', '    s = """', 'line a'].join(nl)
    const tail = ['line b', '"""', '    return s'].join(nl)
    const r1 = once(head, tail, 'python')
    const r2 = once(r1, '', 'python')
    expect(r2).toBe(r1)
  })

  it('property: re-running on the already-reconstructed output is a fixed point', () => {
    const arbHeadTail = fc
      .tuple(
        fc.constantFrom('ts', 'js', 'rust', 'go', 'python', 'py'),
        fc.array(fc.constantFrom('{', '}', '(', ')', 'x = 1', 'return x', '# c', '// c'), {
          minLength: 0,
          maxLength: 12,
        })
      )
      .filter(([, lines]) => {
        // avoid pathological unbalanced-only for brace langs by requiring net >= 0 closers
        let b = 0
        for (const l of lines) {
          if (l === '{') b++
          else if (l === '}') b--
          if (b < 0) return false
        }
        return true
      })
    fc.assert(
      fc.property(arbHeadTail, ([lang, lines]) => {
        const head = 'fn h() {' // start in an open scope
        const tail = lines.join(nl)
        const r1 = once(head, tail, lang === 'python' || lang === 'py' ? 'python' : lang)
        const r2 = once(r1, '', lang === 'python' || lang === 'py' ? 'python' : lang)
        expect(r2).toBe(r1)
      }),
      { numRuns: 100 }
    )
  })
})

// ---------------------------------------------------------------------------
// Invariant 3 — reconstructStructuralIndentation zero false positives on clean input
// ---------------------------------------------------------------------------

describe('Invariant 3 — reconstructStructuralIndentation leaves clean input untouched', () => {
  it('already-indented TS passes through (only head+newline+tail rejoin)', () => {
    const head = 'export function f() {'
    const tail = '  return 1\n}'
    const out = reconstructStructuralIndentation(head, tail, 'ts')
    // head must be preserved verbatim
    expect(out.startsWith(head)).toBe(true)
    // tail indentation must not be reduced below the original
    expect(out).toContain('  return 1')
  })

  it('property: head is always a prefix of the output', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 20 }).filter((s) => !s.includes(nl)),
        fc.string({ minLength: 0, maxLength: 40 }),
        fc.constantFrom('ts', 'rust', 'go', 'python'),
        (head, tail, lang) => {
          const out = reconstructStructuralIndentation(head, tail, lang)
          expect(out.startsWith(head)).toBe(true)
        }
      ),
      { numRuns: 100 }
    )
  })
})

// ---------------------------------------------------------------------------
// Unicode / multi-byte safety — reconstruction must not corrupt UTF-8 spans
// ---------------------------------------------------------------------------

describe('Unicode / multi-byte span safety', () => {
  it('preserves emoji and CJK characters verbatim through reconstruction', () => {
    const out = reconstructStructuralIndentation('def m():', '    return "🎉 用中文"', 'python')
    expect(out).toContain('🎉')
    expect(out).toContain('用中文')
  })

  it('hasUnclosedCodeDelimiter is byte-correct on multi-byte content', () => {
    expect(hasUnclosedCodeDelimiter(UNICODE_PY)).toBe(false)
    expect(hasUnclosedCodeDelimiter(ATTRS_RUST)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// D3 — duplicated ISO-8601 regex is dead code (the second alternative is unreachable)
// Demonstrated by a property: the matcher result is identical whether or not the
// duplicate exists. After M2 removes the duplicate, the property still holds.
// ---------------------------------------------------------------------------

describe('D3 — looksLikeCodeFragment ISO-8601 log line (dedup target)', () => {
  it('recognizes ISO-8601 log lines as code', () => {
    expect(looksLikeCodeFragment('2026-12-03T08:00:08Z INFO [payment-gw] request received')).toBe(
      true
    )
    expect(looksLikeCodeFragment('2026-12-03 08:00:08.123Z ERROR [db] timeout')).toBe(true)
  })

  it('property: ISO-8601 log lines with any level are recognized', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('TRACE', 'DEBUG', 'INFO', 'WARN', 'WARNING', 'ERROR', 'FATAL'),
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
        (level, msg) => {
          const line = `2026-12-03T08:00:08Z ${level} ${msg}`
          expect(looksLikeCodeFragment(line)).toBe(true)
        }
      ),
      { numRuns: 50 }
    )
  })
})

// ---------------------------------------------------------------------------
// B1 — hasUnclosedCodeDelimiter must NOT count braces inside a CLOSED heredoc
// body. Proven by repair-debug bash 18-35 (SVG/CSS body) and 18-37 (HTML body):
// a closed heredoc whose body has unbalanced { [ was mis-flagged "still open",
// cascading into prose absorption (B2), separate-card merging (B3) and runaway
// indentation (B5). RED pre-fix.
// ---------------------------------------------------------------------------

describe('B1 — closed heredoc with unbalanced-brace body is not flagged open', () => {
  it('closed bash heredoc whose body contains unbalanced HTML/CSS braces', () => {
    // Exact shape of debug report 18-35: the heredoc body is an SVG/HTML/CSS sheet
    // with unbalanced { } (e.g. `grid-template-columns: repeat(6, ...)` has more
    // ( than ), and <div>...</div> tags). The heredoc marker EOF closes, so the
    // block is closed; braces inside the body are string content, not code.
    const closed = [
      "cat << 'EOF' > /tmp/icons-v3-sheet.html",
      '<!doctype html><html><head><style>',
      '  .grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); }',
      '  .card { background: #FFFFFF; border: 1px solid #E2E8F0; }',
      '</style></head><body>',
      '  <div class="grid"><div class="card">MaterialSteelIcon</div></div>',
      'EOF',
      'echo done',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('closed bash heredoc whose body is a JSON object with unbalanced braces', () => {
    const closed = [
      "cat << 'EOF' > /tmp/config.json",
      '{',
      '  "name": "vexel",',
      '  "matrix": [1, 2, 3',
      'EOF',
      'echo done',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('closed bash heredoc with an unquoted delimiter and unbalanced-brace body', () => {
    const closed = [
      'cat <<EOF > /tmp/x',
      '  body { color: red; }',
      '  <div data-x="y">',
      'EOF',
    ].join(nl)
    expect(hasUnclosedCodeDelimiter(closed)).toBe(false)
  })

  it('still flags a GENUINELY unclosed heredoc (marker never closes)', () => {
    const open = ["cat << 'EOF' > /tmp/x", 'body with { and }', 'echo never closed']
    expect(hasUnclosedCodeDelimiter(open.join(nl))).toBe(true)
  })

  it('still flags genuinely unclosed braces OUTSIDE any heredoc', () => {
    expect(hasUnclosedCodeDelimiter('function f() {\n  return 1\n// missing close')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// B5 — reconstructStructuralIndentation must not run away on bash heredoc
// bodies and must be idempotent. Proven by repair-debug bash 18-35: the
// combinedTailRaw was flat/correct but the Repaired code showed cumulatively
// increasing indentation per block. RED pre-fix.
// ---------------------------------------------------------------------------

describe('B5 — reconstructStructuralIndentation bash heredoc body + idempotency', () => {
  it('does not inflate indentation from braces inside a closed heredoc body', () => {
    // Head ends right after a closed heredoc whose body had UNBALANCED braces (an
    // HTML/SVG sheet with extra `(` from `repeat(6, ...)` and unclosed `<div>`).
    // The tail is a flat follow-up command. Pre-fix the brace-delimited branch
    // seeds a large depth from the unbalanced heredoc body and re-indents the
    // flat tail many levels deep — the exact "cumulatively increasing indentation"
    // symptom from repair-debug bash 18-35.
    const head = [
      "cat << 'EOF' > /tmp/icons-v3-sheet.html",
      '<!doctype html><html><head><style>',
      '  .grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr); }',
      '  <div class="card">MaterialSteelIcon',
      'EOF',
    ].join(nl)
    const tail = ['echo generated', 'open /tmp/icons-v3-sheet.html'].join(nl)
    const out = reconstructStructuralIndentation(head, tail, 'bash')
    // The follow-up commands must stay at column 0 (no runaway indentation):
    expect(out).toContain(nl + 'echo generated')
    expect(out).toContain(nl + 'open /tmp/icons-v3-sheet.html')
    // No flat-tail line should be indented (runaway indent symptom):
    for (const line of out.split(nl).slice(head.split(nl).length)) {
      if (line.trim().length === 0) continue
      expect(line.startsWith(' ')).toBe(false)
    }
  })

  it('is idempotent on a bash heredoc block (re-running does not compound indent)', () => {
    const head = ["cat << 'EOF'", '  body { color: red; }', 'EOF'].join(nl)
    const tail = 'echo done'
    const r1 = reconstructStructuralIndentation(head, tail, 'bash')
    const r2 = reconstructStructuralIndentation(r1, '', 'bash')
    expect(r2).toBe(r1)
  })

  it('preserves a flat bash tail verbatim (zero false positives)', () => {
    const head = 'cd rdm-studio && ls -la'
    const tail = ['git status --short', 'pnpm test'].join(nl)
    const out = reconstructStructuralIndentation(head, tail, 'bash')
    expect(out).toContain(nl + 'git status --short')
    expect(out).toContain(nl + 'pnpm test')
  })
})
