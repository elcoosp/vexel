/**
 * M58 (milestones/M58.md) — the generated language capability matrix.
 *
 * Scope task pinned here (quoted verbatim): "Generate docs/languages.md
 * from registries; docs-match-code test." The matrix merges BOTH
 * registries — the M52 highlight grammar registry and the M57 formatter
 * chain — so one table answers "which languages does Vexel highlight
 * and/or format?" with the M58 fallback tiers and the install hint for
 * every formatter engine.
 *
 * Pure rendering only: inputs come from the caller (the generator script
 * and the docs-match test both feed the live registries), so the bytes
 * the docs-match test pins cannot drift from what the code would render.
 */
import type { LanguageGrammar } from '../packages/extension/src/features/highlight/grammar-registry.ts'

export interface FormatterCoverageRow {
  language: string
  ext: string
  engines: readonly string[]
}

/**
 * Grammar-side alias → formatter-language reconciliation. The two
 * registries canonicalize differently (the formatter chain covers
 * languages the M58 registry highlights but nobody formats — scala,
 * ocaml, julia… have no established native formatter in the chain — and
 * the formatter chain covers typescript where the grammar id is
 * typescript too). Grammar ids absent from the table highlight only;
 * formatter languages absent from the registry are listed by
 * formatterCoverageMatrix() on its own (docs cells stay '—').
 */
const FORMATTER_LANGUAGE_BY_GRAMMAR: Record<string, string> = {
  bash: 'bash',
  c: 'c',
  clojure: 'clojure',
  csharp: 'csharp',
  css: 'css',
  dart: 'dart',
  go: 'go',
  graphql: 'graphql',
  haskell: 'haskell',
  html: 'html',
  ini: 'ini',
  java: 'java',
  json: 'json',
  kotlin: 'kotlin',
  lua: 'lua',
  markdown: 'markdown',
  nix: 'nix',
  objc: 'objc',
  perl: 'perl',
  php: 'php',
  protobuf: 'protobuf',
  python: 'python',
  ruby: 'ruby',
  rust: 'rust',
  sql: 'sql',
  swift: 'swift',
  terraform: 'terraform',
  toml: 'toml',
  typescript: 'typescript',
  xml: 'xml',
  yaml: 'yaml',
  zig: 'zig',
}

export interface CapabilityMatrixInput {
  grammars: readonly LanguageGrammar[]
  formatterRows: readonly FormatterCoverageRow[]
  installHintFor: (engine: string) => string
  fallbackTier: (lang: string) => 'exact' | 'alias' | 'default'
}

/** Render the generated docs/languages.md (docs-match-code). */
export function buildCapabilityMatrixMarkdown(input: CapabilityMatrixInput): string {
  const byFormatterLanguage = new Map<string, FormatterCoverageRow>()
  for (const row of input.formatterRows) byFormatterLanguage.set(row.language, row)
  const grammars = [...input.grammars].sort((a, b) => a.id.localeCompare(b.id))

  const lines: string[] = [
    '# Language capability matrix',
    '',
    '<!-- GENERATED from both registries — the highlight grammar registry',
    '(packages/extension/src/features/highlight/grammar-registry.ts) and the',
    'formatter chain (packages/bridge/src/formatter.ts) — by',
    'scripts/generate-highlight-coverage.ts. Edit the registries and run',
    '`pnpm highlight:coverage`, never edit this file by hand (a',
    'docs-match-code test pins the bytes, M58). -->',
    '',
    'Vexel highlights code blocks through the M52 zero-dependency grammar',
    'registry (ADR 0031) and formats them through the M57 native formatter',
    'chain. M58 added the scope languages (Dockerfile, Makefile, XML, INI,',
    'Scala, Elixir, Haskell, OCaml, R, Julia, PowerShell, Perl, Clojure,',
    'Elm, Solidity, GraphQL, protobuf) and documents the fallback tiers:',
    'an unknown fence tag degrades to the `typescript` grammar and a missing',
    'formatter yields an install hint instead of an error.',
    '',
    '| Language | Aliases | Highlight | Fallback tier | Formatter | Install hint (first engine) |',
    '|---|---|---|---|---|---|',
  ]
  for (const grammar of grammars) {
    const formatterLanguage = FORMATTER_LANGUAGE_BY_GRAMMAR[grammar.id]
    const row = formatterLanguage ? byFormatterLanguage.get(formatterLanguage) : undefined
    const engines = row?.engines ?? []
    lines.push(
      '| ' +
        grammar.id +
        ' | ' +
        (grammar.aliases.length > 0 ? grammar.aliases.join(', ') : '—') +
        ' | yes | ' +
        input.fallbackTier(grammar.id) +
        ' | ' +
        (engines.length > 0 ? engines.join(', ') : '—') +
        ' | ' +
        (engines.length > 0 ? input.installHintFor(engines[0]!) : '—') +
        ' |'
    )
  }

  const formatterCount = grammars.filter((g) => {
    const lang = FORMATTER_LANGUAGE_BY_GRAMMAR[g.id]
    return lang !== undefined && byFormatterLanguage.has(lang)
  }).length
  lines.push(
    '',
    '**Coverage:** ' +
      String(grammars.length) +
      ' languages with at least highlight; ' +
      String(formatterCount) +
      ' with a formatter — the M58 acceptance criterion "≥ 40 languages with at least highlight; ≥ 25 with formatter".',
    '',
    'Per-language highlight accuracy is gated on the golden corpus (',
    '`packages/testkit/src/highlight-corpus.ts`, `pnpm test:unit`): every',
    'language must match the reference on at least 95% of tokens.',
    'Formatter engines without an install on this machine degrade through',
    'the chain and end with the install hint above (`status: unavailable`,',
    'never an error).'
  )
  return lines.join('\n') + '\n'
}
