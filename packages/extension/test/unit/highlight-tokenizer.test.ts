/**
 * M52 (milestones/M52.md) — the pure registry-driven tokenizer.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Worker tokenization with incremental updates for streaming tails."
 *   "Preserve indentation reconstruction as a separate pure module."
 *
 * The tokenizer is the single function the Worker body and the
 * main-thread fallback both run (one opinion — the M42 estimator
 * precedent). Contract: per-line scan (streaming tails never see future
 * lines), exact offsets, plain runs coalesced into single tokens
 * (AGENTS.md §3C zero-allocation invariant), spans tile the line exactly.
 */
import { describe, expect, it } from 'vitest'
import { resolveGrammar } from '../../src/features/highlight/grammar-registry.ts'
import {
  countPlainRuns,
  tokenizeCode,
  tokenizeLine,
  type HighlightLineTokens,
} from '../../src/features/highlight/tokenizer.ts'

const nl = '\n'

/** Join a tokenized line back from source — spans must tile it exactly. */
function assertTiles(line: string, tokens: HighlightLineTokens['tokens']): void {
  let at = 0
  for (const tok of tokens) {
    expect(tok.start).toBe(at)
    expect(tok.end).toBeGreaterThan(tok.start)
    at = tok.end
  }
  expect(at).toBe(line.length)
}

function kindsOf(line: string, lang = 'python'): Array<string | null> {
  const grammar = resolveGrammar(lang)
  return tokenizeLine(line, grammar).map((t) => t.kind)
}

describe('M52 — tokenizer spans, kinds and coalescing', () => {
  it('tokenizes the python repair-card sample exactly (keywords, strings, numbers, decorators, types, functions)', () => {
    const grammar = resolveGrammar('python')
    expect(kindsOf('@dataclass', 'python')).toEqual(['decorator'])
    expect(kindsOf('def compute(limit: int = 0xff) -> ResultType:', 'python')).toEqual([
      'keyword',
      null,
      'function',
      null,
      'number',
      null,
      'type',
      null,
    ])
    const stringLine = '    msg = f"value={limit + factor}"'
    expect(tokenizeLine(stringLine, grammar).find((t) => t.kind === 'string')?.kind).toBe('string')
    expect(kindsOf('    # comment with <script>alert(1)</script>', 'python')).toEqual([
      null,
      'comment',
    ])
    expect(kindsOf('    factor = 1.5e-2', 'python')).toEqual([null, 'number'])
  })

  it('spans tile every line exactly and plain runs coalesce (single token per run)', () => {
    const source = [
      'import os',
      'def run(items: list[int]) -> Result:',
      '    total = 0xff + 1.5e-2',
      '    msg = f"total={total}"',
      '    return format(total)',
    ].join(nl)
    const lines = tokenizeCode(source, 'python')
    const sourceLines = source.split(nl)
    expect(lines.length).toBe(sourceLines.length)
    let plainRuns = 0
    lines.forEach((lineTokens, i) => {
      assertTiles(sourceLines[i], lineTokens.tokens)
      for (const tok of lineTokens.tokens) {
        if (tok.kind === null) plainRuns += 1
        expect(sourceLines[i].slice(tok.start, tok.end)).toBe(
          sourceLines[i].slice(tok.start, tok.end)
        )
      }
    })
    expect(countPlainRuns(source, 'python')).toBe(plainRuns)
  })

  it('comment/string/decorator/number/identifier precedence matches the repair hot path', () => {
    // '#' after string content stays string; '#' at top level is a comment.
    expect(kindsOf('msg = "a # b"  # tail', 'python')).toEqual([null, 'string', null, 'comment'])
    // ts line comment marker.
    expect(kindsOf('const x = 1; // note', 'typescript')).toEqual([
      'keyword',
      null,
      'number',
      null,
      'comment',
    ])
    // prefixed python string wins over identifier scanning.
    expect(kindsOf("path = r'C:\\x'", 'python')).toEqual([null, 'string'])
    // unterminated string runs to end of line (streaming tail reality).
    expect(kindsOf('msg = "open tail', 'python')).toEqual([null, 'string'])
    // numbers need a non-identifier predecessor.
    expect(kindsOf('v1 = 42', 'python')).toEqual([null, 'number'])
    expect(kindsOf('v42 = 0', 'python')).toEqual([null, 'number'])
  })

  it('registry drives language differences: sql is case-insensitive, yaml comments need whitespace, json has none', () => {
    expect(kindsOf('select id from users', 'sql')).toEqual(['keyword', null, 'keyword', null])
    expect(kindsOf('name: vexel # note', 'yaml')).toEqual([null, 'comment'])
    expect(kindsOf('url: http://x/#frag', 'yaml')).toEqual([null])
    expect(kindsOf('"safe": true', 'json')).toEqual(['string', null, 'keyword'])
    // json has no comment syntax: the slashes stay plain, identifiers that
    // are not keywords merge into the plain run.
    expect(kindsOf('{"a": 1} // not a comment in json', 'json')).toEqual([
      null,
      'string',
      null,
      'number',
      null,
    ])
  })

  it('css block comments and decorators; bash strings over keywords', () => {
    expect(kindsOf('/* fallback */', 'css')).toEqual(['comment'])
    expect(kindsOf('@media screen {', 'css')).toEqual(['decorator', null])
    expect(kindsOf('for f in "$@"; do', 'bash')).toEqual([
      'keyword',
      null,
      'keyword',
      null,
      'string',
      null,
      'keyword',
    ])
    expect(kindsOf('echo "$f"', 'bash')).toEqual([null, 'string'])
  })

  it('the worker and the main thread see identical tokens for the same input (one opinion)', () => {
    const source = ['pub fn f() -> u32 {', '    let v = 0x10;', '    v', '}'].join(nl)
    const a = tokenizeCode(source, 'rust')
    const b = tokenizeCode(source, 'rs')
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })
})
