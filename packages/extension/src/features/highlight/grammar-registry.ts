/**
 * M52 (milestones/M52.md) — the grammar registry.
 *
 * Scope line pinned here (quoted verbatim): "Language coverage matrix
 * generated from grammar registry." Risk/budget line: "Per grammar
 * <= 30 kB gz."
 *
 * The registry replaces the hand-rolled per-language keyword sets the
 * audit flagged (fragile, silently shared between Rust and Go, silent
 * fallback to JS keywords for unknown languages). One declaration per
 * language: keywords, comment/string syntax and the scanner flags the
 * pure tokenizer (./tokenizer.ts) implements — zero dependencies, so the
 * per-grammar budget is measured (each grammar gzips to ~1 kB, 30× under
 * the bar) instead of trusted.
 *
 * The same registry answers "which languages does Vexel highlight?" for
 * the generated coverage matrix (docs/language-coverage.md, pinned by a
 * docs-match-code test) — one source of truth for code and docs.
 *
 * ADR 0031 (docs/adr/0031-highlight-worker-grammars.md) records why the
 * registry tokenizer beat Lezer/TextMate-WASM/tree-sitter for the
 * content-script path: MV3 bundle budgets and no-WASM CSP, per-line scan
 * for streaming safety, and the corpus accuracy gate keeping the
 * heuristics honest.
 */

/** The token kinds the semantic styles and the corpus know. */
export const TOKEN_KINDS = [
  'keyword',
  'string',
  'number',
  'function',
  'type',
  'decorator',
  'comment',
] as const

export type HighlightTokenKind = (typeof TOKEN_KINDS)[number]

export interface LanguageGrammar {
  /** Canonical id (also the fence-tag key and the coverage-matrix row). */
  id: string
  /** Extra fence tags that resolve to this grammar. */
  aliases: readonly string[]
  keywords: readonly string[]
  /** Markers that comment out the rest of a line (outside strings). */
  lineComments: readonly string[]
  /** Single-line-scoped block comments (`/* ... *\/`). */
  blockComments?: ReadonlyArray<{ open: string; close: string }>
  /** String delimiters scanned with backslash escapes. */
  stringDelims: readonly string[]
  /** One-char string prefixes (`f"..."`, `$"..."`), scanned before identifiers. */
  stringPrefixes?: readonly string[]
  /** `@name` annotations tokenize as `decorator`. */
  decorators?: boolean
  /** Keywords match case-insensitively (SQL). */
  keywordsCaseInsensitive?: boolean
  /** A line-comment marker only opens a comment after whitespace/line start (YAML, Bash). */
  commentNeedsWhitespaceBefore?: boolean
}

const PYTHON_KEYWORDS = [
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
  'self',
  'cls',
]

const JS_TS_KEYWORDS = [
  'abstract',
  'as',
  'async',
  'await',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'number',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'static',
  'string',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'yield',
]

const RUST_KEYWORDS = [
  'as',
  'async',
  'await',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'self',
  'Self',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'type',
  'unsafe',
  'use',
  'where',
  'while',
]

const GO_KEYWORDS = [
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'false',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'map',
  'nil',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'true',
  'type',
  'var',
]

const JAVA_KEYWORDS = [
  'abstract',
  'assert',
  'boolean',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'continue',
  'default',
  'do',
  'double',
  'else',
  'enum',
  'extends',
  'false',
  'final',
  'finally',
  'float',
  'for',
  'if',
  'implements',
  'import',
  'instanceof',
  'int',
  'interface',
  'long',
  'native',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'record',
  'return',
  'sealed',
  'short',
  'static',
  'super',
  'switch',
  'synchronized',
  'this',
  'throw',
  'throws',
  'transient',
  'true',
  'try',
  'var',
  'void',
  'volatile',
  'while',
]

const C_KEYWORDS = [
  'auto',
  'break',
  'case',
  'char',
  'const',
  'continue',
  'default',
  'do',
  'double',
  'else',
  'enum',
  'extern',
  'false',
  'float',
  'for',
  'goto',
  'if',
  'inline',
  'int',
  'long',
  'register',
  'return',
  'short',
  'signed',
  'sizeof',
  'static',
  'struct',
  'switch',
  'typedef',
  'union',
  'unsigned',
  'void',
  'volatile',
  'while',
]

const CSHARP_KEYWORDS = [
  'abstract',
  'as',
  'async',
  'await',
  'base',
  'bool',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'checked',
  'class',
  'const',
  'continue',
  'decimal',
  'default',
  'delegate',
  'do',
  'double',
  'else',
  'enum',
  'event',
  'explicit',
  'extern',
  'false',
  'finally',
  'fixed',
  'float',
  'for',
  'foreach',
  'goto',
  'if',
  'implicit',
  'in',
  'int',
  'interface',
  'internal',
  'is',
  'lock',
  'long',
  'namespace',
  'new',
  'null',
  'object',
  'operator',
  'out',
  'override',
  'params',
  'private',
  'protected',
  'public',
  'readonly',
  'ref',
  'return',
  'sbyte',
  'sealed',
  'short',
  'sizeof',
  'stackalloc',
  'static',
  'string',
  'struct',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'uint',
  'ulong',
  'unchecked',
  'unsafe',
  'ushort',
  'using',
  'var',
  'virtual',
  'void',
  'volatile',
  'while',
]

const SQL_KEYWORDS = [
  'add',
  'all',
  'alter',
  'and',
  'as',
  'asc',
  'between',
  'by',
  'case',
  'create',
  'cross',
  'delete',
  'desc',
  'distinct',
  'drop',
  'else',
  'end',
  'exists',
  'from',
  'full',
  'group',
  'having',
  'in',
  'index',
  'inner',
  'insert',
  'into',
  'is',
  'join',
  'left',
  'like',
  'limit',
  'not',
  'null',
  'offset',
  'on',
  'or',
  'order',
  'outer',
  'select',
  'set',
  'table',
  'then',
  'true',
  'false',
  'union',
  'update',
  'values',
  'view',
  'when',
  'where',
]

const BASH_KEYWORDS = [
  'case',
  'declare',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'exit',
  'export',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'readonly',
  'return',
  'select',
  'shift',
  'then',
  'time',
  'trap',
  'until',
  'while',
]

const NULL_LITERALS = ['true', 'false', 'null']

/**
 * The registry, sorted by id (the coverage matrix is generated from this
 * order). `c` covers C++ via alias; `typescript` covers JS/JSX/TSX and is
 * the fallback grammar for unknown fence tags (the pre-M52 behavior).
 */
export const GRAMMARS: readonly LanguageGrammar[] = [
  {
    id: 'bash',
    aliases: ['sh', 'shell', 'zsh'],
    keywords: BASH_KEYWORDS,
    lineComments: ['#'],
    stringDelims: ['"', "'"],
    commentNeedsWhitespaceBefore: true,
  },
  {
    id: 'c',
    aliases: ['cpp', 'c++'],
    keywords: C_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
  },
  {
    id: 'csharp',
    aliases: ['cs', 'c#'],
    keywords: CSHARP_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
    stringPrefixes: ['$', '@'],
  },
  {
    id: 'css',
    aliases: ['scss', 'less'],
    keywords: ['important'],
    lineComments: [],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
    decorators: true,
  },
  {
    id: 'go',
    aliases: ['golang'],
    keywords: GO_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'", '`'],
  },
  {
    id: 'java',
    aliases: ['kt', 'scala'],
    keywords: JAVA_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
    decorators: true,
  },
  {
    id: 'json',
    aliases: ['jsonc', 'json5'],
    keywords: NULL_LITERALS,
    lineComments: [],
    stringDelims: ['"'],
  },
  {
    id: 'python',
    aliases: ['py', 'python3', 'py3'],
    keywords: PYTHON_KEYWORDS,
    lineComments: ['#'],
    stringDelims: ['"', "'", '`'],
    stringPrefixes: ['f', 'r', 'b', 'F', 'R'],
    decorators: true,
  },
  {
    id: 'rust',
    aliases: ['rs'],
    keywords: RUST_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
  },
  {
    id: 'sql',
    aliases: ['postgres', 'mysql', 'sqlite'],
    keywords: SQL_KEYWORDS,
    lineComments: ['--'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'"],
    keywordsCaseInsensitive: true,
  },
  {
    id: 'typescript',
    aliases: ['ts', 'js', 'jsx', 'tsx', 'javascript', 'node', 'mjs', 'cjs'],
    keywords: JS_TS_KEYWORDS,
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/' }],
    stringDelims: ['"', "'", '`'],
    decorators: true,
  },
  {
    id: 'yaml',
    aliases: ['yml'],
    keywords: NULL_LITERALS,
    lineComments: ['#'],
    stringDelims: ['"', "'"],
    commentNeedsWhitespaceBefore: true,
  },
]

/** Grammar lookup by canonical id. */
export function grammarById(id: string): LanguageGrammar | undefined {
  return GRAMMARS.find((g) => g.id === id)
}

/**
 * Resolve a fence tag / language label to a grammar. Unknown tags
 * degrade to the typescript grammar (the pre-M52 default) — the repair
 * stream sees arbitrary labels and highlighting must never throw.
 */
export function resolveGrammar(lang: string): LanguageGrammar {
  const l = lang.trim().toLowerCase()
  if (!l) return grammarById('typescript')!
  for (const grammar of GRAMMARS) {
    if (grammar.id === l || grammar.aliases.some((a) => a === l)) return grammar
  }
  return grammarById('typescript')!
}

export interface LanguageCoverageRow {
  id: string
  aliases: readonly string[]
  keywordCount: number
  lineComments: readonly string[]
  hasBlockComments: boolean
}

/** The coverage rows, in the registry's sorted order. */
export function languageCoverageMatrix(): LanguageCoverageRow[] {
  return GRAMMARS.map((g) => ({
    id: g.id,
    aliases: g.aliases,
    keywordCount: g.keywords.length,
    lineComments: g.lineComments,
    hasBlockComments: (g.blockComments?.length ?? 0) > 0,
  }))
}

/** Render the generated docs/language-coverage.md (docs-match-code). */
export function formatCoverageMatrixMarkdown(): string {
  const rows = languageCoverageMatrix()
  const lines: string[] = [
    '# Language coverage matrix',
    '',
    '<!-- GENERATED from the grammar registry',
    '(packages/extension/src/features/highlight/grammar-registry.ts) by',
    'scripts/generate-highlight-coverage.ts — edit the registry and run',
    '`pnpm highlight:coverage`, never edit this file by hand (a',
    'docs-match-code test pins the bytes, M52). -->',
    '',
    'Vexel highlights code blocks through the M52 zero-dependency grammar',
    'registry (ADR 0031): one scanner, per-language keyword/comment/string',
    'rules, tokenized off the main thread for full blocks. Unknown fence',
    'tags degrade to the `typescript` grammar.',
    '',
    '| Language | Aliases | Keywords | Line comments | Block comments |',
    '|---|---|---|---|---|',
  ]
  for (const row of rows) {
    lines.push(
      '| ' +
        row.id +
        ' | ' +
        (row.aliases.length > 0 ? row.aliases.join(', ') : '—') +
        ' | ' +
        String(row.keywordCount) +
        ' | ' +
        (row.lineComments.length > 0 ? row.lineComments.join(' ') : '—') +
        ' | ' +
        (row.hasBlockComments ? 'yes' : '—') +
        ' |'
    )
  }
  lines.push(
    '',
    'Per-language accuracy is gated on the golden corpus (',
    '`packages/testkit/src/highlight-corpus.ts`, `pnpm test:unit`): every',
    'language must match the reference on at least 95% of tokens',
    '(milestones/M52.md acceptance criterion).'
  )
  return lines.join('\n') + '\n'
}
