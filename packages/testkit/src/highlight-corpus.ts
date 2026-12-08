/**
 * M52 (milestones/M52.md) — the golden highlight corpus and the accuracy
 * metric.
 *
 * Pinned acceptance criterion (quoted verbatim): "Highlight accuracy
 * matches reference on >= 95% of tokens in the language corpus." The
 * corpus is the reference: per-language golden token sequences (kind +
 * exact text, boundaries derived from the source by construction), and
 * `runHighlightAccuracyCorpus` replays a tokenizer over it and reports
 * per-language rows.
 *
 * This module is data + math only (no DOM, no imports from the extension
 * package): the caller binds the tokenizer under test, exactly like the
 * M51 accuracy corpus binds the repair pipeline. Golden entries carry
 * `kind: null` for plain runs — the tokenizer's plain gaps are first-class
 * tokens so boundary drift (splitting one plain run in two) is caught.
 */

/** Token kinds the semantic highlighter emits (`null` = plain text run). */
export type HighlightGoldenKind =
  | 'keyword'
  | 'string'
  | 'number'
  | 'function'
  | 'type'
  | 'decorator'
  | 'comment'
  | null

export interface HighlightGoldenToken {
  kind: HighlightGoldenKind
  text: string
}

export interface HighlightCorpusEntry {
  id: string
  language: string
  source: string
  expected: HighlightGoldenToken[]
}

/** A flat token span with source-global offsets (the metric's contract). */
export interface HighlightSpan {
  start: number
  end: number
  kind: HighlightGoldenKind
}

export interface HighlightAccuracyMiss {
  entry: string
  index: number
  expected: string
  actual: string | undefined
}

export interface HighlightAccuracyRow {
  language: string
  entries: number
  expectedTokens: number
  matchedTokens: number
  accuracy: number
  misses: HighlightAccuracyMiss[]
}

export interface HighlightAccuracyReport {
  rows: HighlightAccuracyRow[]
  totalExpected: number
  totalMatched: number
  totalAccuracy: number
}

type Pair = [kind: Exclude<HighlightGoldenKind, null> | null, text: string]

interface AuthoredEntry {
  id: string
  language: string
  lines: string[]
  expected: Pair[]
}

function entry(authored: AuthoredEntry): HighlightCorpusEntry {
  const source = authored.lines.join('\n')
  const expected = authored.expected.map(([kind, text]) => ({ kind, text }))
  // Self-check: the golden sequence must tile the source exactly — the
  // boundaries the metric compares against are derived, never hand-kept.
  const joined = expected.map((t) => t.text).join('')
  if (joined !== source) {
    throw new Error(
      'highlight corpus entry ' +
        authored.id +
        ' does not tile its source: golden ' +
        String(joined.length) +
        ' chars vs source ' +
        String(source.length)
    )
  }
  return { id: authored.id, language: authored.language, source, expected }
}

/** The M52 corpus: 14 golden cases over the 12 registry languages. */
export function buildHighlightCorpus(): HighlightCorpusEntry[] {
  return [
    entry({
      id: 'py-dataclass-flow',
      language: 'python',
      lines: [
        'import os',
        '',
        'def run(items: list[int]) -> Result:',
        '    total = 0xff + 1.5e-2',
        '    msg = f"total={total}"',
        '    # done',
        '    return format(total)',
      ],
      expected: [
        ['keyword', 'import'],
        [null, ' os\n\n'],
        ['keyword', 'def'],
        [null, ' '],
        ['function', 'run'],
        [null, '(items: list[int]) -> '],
        ['type', 'Result'],
        [null, ':\n    total = '],
        ['number', '0xff'],
        [null, ' + '],
        ['number', '1.5e-2'],
        [null, '\n    msg = '],
        ['string', 'f"total={total}"'],
        [null, '\n    '],
        ['comment', '# done'],
        [null, '\n    '],
        ['keyword', 'return'],
        [null, ' '],
        ['function', 'format'],
        [null, '(total)'],
      ],
    }),
    entry({
      id: 'py-class-decorator',
      language: 'python',
      lines: ['@dataclass', 'class Engine:', '    state: bool = True'],
      expected: [
        ['decorator', '@dataclass'],
        [null, '\n'],
        ['keyword', 'class'],
        [null, ' '],
        ['type', 'Engine'],
        [null, ':\n    state: bool = '],
        ['keyword', 'True'],
      ],
    }),
    entry({
      id: 'py-raw-string',
      language: 'python',
      lines: ["path = r'C:\\x'"],
      expected: [
        [null, 'path = '],
        ['string', "r'C:\\x'"],
      ],
    }),
    entry({
      id: 'ts-template-greet',
      language: 'typescript',
      lines: [
        'const x = 12;',
        'function greet(name: string) {',
        '  // hi',
        '  return `${name}!`;',
        '}',
      ],
      expected: [
        ['keyword', 'const'],
        [null, ' x = '],
        ['number', '12'],
        [null, ';\n'],
        ['keyword', 'function'],
        [null, ' '],
        ['function', 'greet'],
        [null, '(name: '],
        ['keyword', 'string'],
        [null, ') {\n  '],
        ['comment', '// hi'],
        [null, '\n  '],
        ['keyword', 'return'],
        [null, ' '],
        ['string', '`${name}!`'],
        [null, ';\n}'],
      ],
    }),
    entry({
      id: 'rust-match-arms',
      language: 'rust',
      lines: [
        'pub fn eval(input: &str) -> usize {',
        '    let n = match input {',
        '        "{" => 1,',
        '        _ => 0,',
        '    }',
        '}',
      ],
      expected: [
        ['keyword', 'pub'],
        [null, ' '],
        ['keyword', 'fn'],
        [null, ' '],
        ['function', 'eval'],
        [null, '(input: &str) -> usize {\n    '],
        ['keyword', 'let'],
        [null, ' n = '],
        ['keyword', 'match'],
        [null, ' input {\n        '],
        ['string', '"{"'],
        [null, ' => '],
        ['number', '1'],
        [null, ',\n        _ => '],
        ['number', '0'],
        [null, ',\n    }\n}'],
      ],
    }),
    entry({
      id: 'go-package-main',
      language: 'go',
      lines: ['package main', 'func main() {', '    fmt.Println("hi")', '}'],
      expected: [
        ['keyword', 'package'],
        [null, ' main\n'],
        ['keyword', 'func'],
        [null, ' '],
        ['function', 'main'],
        [null, '() {\n    fmt.'],
        ['function', 'Println'],
        [null, '('],
        ['string', '"hi"'],
        [null, ')\n}'],
      ],
    }),
    entry({
      id: 'java-class-run',
      language: 'java',
      lines: [
        'public class Main {',
        '  static int run(String a) {',
        '    return a.length();',
        '  }',
        '}',
      ],
      expected: [
        ['keyword', 'public'],
        [null, ' '],
        ['keyword', 'class'],
        [null, ' '],
        ['type', 'Main'],
        [null, ' {\n  '],
        ['keyword', 'static'],
        [null, ' '],
        ['keyword', 'int'],
        [null, ' '],
        ['function', 'run'],
        [null, '('],
        ['type', 'String'],
        [null, ' a) {\n    '],
        ['keyword', 'return'],
        [null, ' a.'],
        ['function', 'length'],
        [null, '();\n  }\n}'],
      ],
    }),
    entry({
      id: 'c-printf-main',
      language: 'c',
      lines: [
        '#include <stdio.h>',
        'int main(void) {',
        '    printf("hi"); /* note */',
        '    return 0;',
        '}',
      ],
      expected: [
        [null, '#include <stdio.h>\n'],
        ['keyword', 'int'],
        [null, ' '],
        ['function', 'main'],
        [null, '('],
        ['keyword', 'void'],
        [null, ') {\n    '],
        ['function', 'printf'],
        [null, '('],
        ['string', '"hi"'],
        [null, '); '],
        ['comment', '/* note */'],
        [null, '\n    '],
        ['keyword', 'return'],
        [null, ' '],
        ['number', '0'],
        [null, ';\n}'],
      ],
    }),
    entry({
      id: 'csharp-console-run',
      language: 'csharp',
      lines: [
        'using System;',
        'public sealed class App {',
        '  static void Run(string name) {',
        '    Console.WriteLine($"hi {name}");',
        '  }',
        '}',
      ],
      expected: [
        ['keyword', 'using'],
        [null, ' '],
        ['type', 'System'],
        [null, ';\n'],
        ['keyword', 'public'],
        [null, ' '],
        ['keyword', 'sealed'],
        [null, ' '],
        ['keyword', 'class'],
        [null, ' '],
        ['type', 'App'],
        [null, ' {\n  '],
        ['keyword', 'static'],
        [null, ' '],
        ['keyword', 'void'],
        [null, ' '],
        ['function', 'Run'],
        [null, '('],
        ['keyword', 'string'],
        [null, ' name) {\n    '],
        ['type', 'Console'],
        [null, '.'],
        ['function', 'WriteLine'],
        [null, '('],
        ['string', '$"hi {name}"'],
        [null, ');\n  }\n}'],
      ],
    }),
    entry({
      id: 'css-important-media',
      language: 'css',
      lines: ['@media screen {', '.button {', '  color: #1a73e8 !important;', '}'],
      expected: [
        ['decorator', '@media'],
        [null, ' screen {\n.button {\n  color: #'],
        ['number', '1a73e8'],
        [null, ' !'],
        ['keyword', 'important'],
        [null, ';\n}'],
      ],
    }),
    entry({
      id: 'css-comment-margin',
      language: 'css',
      lines: ['/* fallback */', '.box {', '  margin: 0 auto;', '}'],
      expected: [
        ['comment', '/* fallback */'],
        [null, '\n.box {\n  margin: '],
        ['number', '0'],
        [null, ' auto;\n}'],
      ],
    }),
    entry({
      id: 'json-config',
      language: 'json',
      lines: [
        '{',
        '  "name": "vexel",',
        '  "retries": 3,',
        '  "safe": true,',
        '  "tags": ["a", "b"]',
        '}',
      ],
      expected: [
        [null, '{\n  '],
        ['string', '"name"'],
        [null, ': '],
        ['string', '"vexel"'],
        [null, ',\n  '],
        ['string', '"retries"'],
        [null, ': '],
        ['number', '3'],
        [null, ',\n  '],
        ['string', '"safe"'],
        [null, ': '],
        ['keyword', 'true'],
        [null, ',\n  '],
        ['string', '"tags"'],
        [null, ': ['],
        ['string', '"a"'],
        [null, ', '],
        ['string', '"b"'],
        [null, ']\n}'],
      ],
    }),
    entry({
      id: 'yaml-manifest',
      language: 'yaml',
      lines: ['name: vexel', 'retries: 3', 'safe: true', '# note', 'tags:', '  - a'],
      expected: [
        [null, 'name: vexel\nretries: '],
        ['number', '3'],
        [null, '\nsafe: '],
        ['keyword', 'true'],
        [null, '\n'],
        ['comment', '# note'],
        [null, '\ntags:\n  - a'],
      ],
    }),
    entry({
      id: 'bash-for-loop',
      language: 'bash',
      lines: [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'for f in "$@"; do',
        '  echo "$f"',
        'done',
        '# end',
      ],
      expected: [
        ['comment', '#!/usr/bin/env bash'],
        [null, '\nset -euo pipefail\n'],
        ['keyword', 'for'],
        [null, ' f '],
        ['keyword', 'in'],
        [null, ' '],
        ['string', '"$@"'],
        [null, '; '],
        ['keyword', 'do'],
        [null, '\n  echo '],
        ['string', '"$f"'],
        [null, '\n'],
        ['keyword', 'done'],
        [null, '\n'],
        ['comment', '# end'],
      ],
    }),
    entry({
      id: 'sql-select-users',
      language: 'sql',
      lines: ['SELECT id, name', 'FROM users', 'WHERE id = 42 -- active', 'ORDER BY name;'],
      expected: [
        ['keyword', 'SELECT'],
        [null, ' id, name\n'],
        ['keyword', 'FROM'],
        [null, ' users\n'],
        ['keyword', 'WHERE'],
        [null, ' id = '],
        ['number', '42'],
        [null, ' '],
        ['comment', '-- active'],
        [null, '\n'],
        ['keyword', 'ORDER'],
        [null, ' '],
        ['keyword', 'BY'],
        [null, ' name;'],
      ],
    }),
  ]
}

/**
 * Flatten per-line tokens (line-local offsets, one entry per line) into
 * source-global spans. `lines[i]` covers source line i. The joiner '\n'
 * characters are plain text in the DOM too, and adjacent plain runs merge
 * into one span exactly like the renderer's `plainBuf` accumulates them
 * across lines — golden sequences are authored against that merged view.
 */
export function flattenLineTokens(
  source: string,
  lines: Array<{ tokens: Array<{ start: number; end: number; kind: string }> }>
): HighlightSpan[] {
  const spans: HighlightSpan[] = []
  const lineLengths = source.split('\n').map((l) => l.length)
  let lineStart = 0
  const push = (start: number, end: number, kind: HighlightGoldenKind): void => {
    const last = spans[spans.length - 1]
    if (kind === null && last && last.kind === null && last.end === start) {
      last.end = end
      return
    }
    spans.push({ start, end, kind })
  }
  for (let i = 0; i < lines.length; i += 1) {
    for (const tok of lines[i].tokens) {
      push(lineStart + tok.start, lineStart + tok.end, (tok.kind || null) as HighlightGoldenKind)
    }
    if (i < lines.length - 1) {
      const joinerStart = lineStart + (lineLengths[i] || 0)
      push(joinerStart, joinerStart + 1, null)
    }
    lineStart += (lineLengths[i] || 0) + 1
  }
  return spans
}

/**
 * Replay `tokenize` over the corpus and score token-exact agreement:
 * a golden token matches when an actual span has the same start, end and
 * kind. Plain gaps count as tokens on both sides, so splitting a plain
 * run is a miss (boundary drift is visible).
 */
export function runHighlightAccuracyCorpus(
  tokenize: (source: string, language: string) => HighlightSpan[],
  corpus: HighlightCorpusEntry[] = buildHighlightCorpus()
): HighlightAccuracyReport {
  const byLanguage = new Map<string, HighlightAccuracyRow>()
  let totalExpected = 0
  let totalMatched = 0

  for (const item of corpus) {
    const actual = tokenize(item.source, item.language)
    const expected = spansFromGolden(item)
    let matched = 0
    const misses: HighlightAccuracyMiss[] = []
    for (let i = 0; i < expected.length; i += 1) {
      const want = expected[i]
      const got = actual.find((s) => s.start === want.start && s.end === want.end)
      if (got && (got.kind || null) === want.kind) {
        matched += 1
      } else {
        misses.push({
          entry: item.id,
          index: i,
          expected: kindLabel(want.kind, item.source, want.start, want.end),
          actual: got
            ? kindLabel((got.kind || null) as HighlightGoldenKind, item.source, got.start, got.end)
            : undefined,
        })
      }
    }
    totalExpected += expected.length
    totalMatched += matched
    let row = byLanguage.get(item.language)
    if (!row) {
      row = {
        language: item.language,
        entries: 0,
        expectedTokens: 0,
        matchedTokens: 0,
        accuracy: 1,
        misses: [],
      }
      byLanguage.set(item.language, row)
    }
    row.entries += 1
    row.expectedTokens += expected.length
    row.matchedTokens += matched
    row.misses.push(...misses)
  }

  const rows = [...byLanguage.values()]
  for (const row of rows) {
    row.accuracy = row.expectedTokens === 0 ? 1 : row.matchedTokens / row.expectedTokens
  }
  rows.sort((a, b) => a.language.localeCompare(b.language))
  return {
    rows,
    totalExpected,
    totalMatched,
    totalAccuracy: totalExpected === 0 ? 1 : totalMatched / totalExpected,
  }
}

function spansFromGolden(item: HighlightCorpusEntry): HighlightSpan[] {
  const spans: HighlightSpan[] = []
  let at = 0
  for (const tok of item.expected) {
    spans.push({ start: at, end: at + tok.text.length, kind: tok.kind })
    at += tok.text.length
  }
  return spans
}

function kindLabel(kind: HighlightGoldenKind, source: string, start: number, end: number): string {
  return kind === null ? 'plain' : kind + ' ' + JSON.stringify(source.slice(start, end))
}
