/**
 * M58 example — the language capability matrix and the install hint.
 *
 * Walks the seams milestones/M58.md added ("Add specs for Dockerfile,
 * Makefile, XML, INI, Scala, Elixir, Haskell, OCaml, R, Julia, PowerShell,
 * Perl, Clojure, Elm, Solidity, GraphQL, protobuf"; "Generate
 * docs/languages.md from registries"; "Missing tool yields a helpful
 * install hint, not an error"): fence-tag → grammar resolution with the
 * documented fallback tiers, the merged capability matrix, and a live
 * formatter chain over a language whose native tool is not on PATH — the
 * result is a hint, not an error.
 *
 * Run: node examples/language-coverage.mts
 */
import {
  GRAMMARS,
  fallbackTier,
  resolveGrammar,
} from '../packages/extension/src/features/highlight/grammar-registry.ts'
import { tokenizeCode } from '../packages/extension/src/features/highlight/tokenizer.ts'
import {
  formatterCoverageMatrix,
  installHintFor,
  formatCodeWithNativeTool,
} from '../packages/bridge/src/formatter.ts'
import { buildCapabilityMatrixMarkdown } from '../scripts/capability-matrix.ts'

// 1. The registry: 42 canonical grammars, scala and kotlin un-folded from
//    the old java alias.
console.log('registry: ' + GRAMMARS.length + ' canonical grammars')
for (const tag of ['scala', 'kotlin', 'dockerfile', 'solidity']) {
  const grammar = resolveGrammar(tag)
  console.log(
    '  ' +
      tag +
      ' → ' +
      grammar.id +
      ' (tier: ' +
      fallbackTier(tag) +
      ', ' +
      String(grammar.keywords.length) +
      ' keywords)'
  )
}
console.log(
  '  brainfuck → ' + resolveGrammar('brainfuck').id + ' (tier: ' + fallbackTier('brainfuck') + ')'
)

// 2. One scanner, every language: a tiny elixir and a tiny clojure block
//    through the same tokenizeCode the worker runs.
for (const [lang, code] of [
  ['elixir', '# greet\ndefmodule Greeter do\n  def hi, do: "hello"\nend'],
  ['clojure', '; greet\n(defn hi [x] (println "hello" x))'],
] as const) {
  const lines = tokenizeCode(code, lang)
  const kinds = new Set(lines.flatMap((l) => l.tokens.map((t) => t.kind)))
  console.log(
    lang +
      ' tokens: ' +
      String(lines.length) +
      ' lines, kinds ' +
      [...kinds].filter(Boolean).join(',')
  )
}

// 3. The capability matrix (the exact bytes docs/languages.md pins).
const matrix = buildCapabilityMatrixMarkdown({
  grammars: GRAMMARS,
  formatterRows: formatterCoverageMatrix(),
  installHintFor,
  fallbackTier,
})
const formatterLangs = matrix.match(/; (\d+) with a formatter/)
console.log('capability matrix: ' + String(matrix.length) + ' bytes')
console.log('  coverage line: ' + (formatterLangs?.[0]?.slice(2) ?? 'n/a'))

// 4. The install hint: ormolu is not on this PATH, and the chain degrades
//    to `unavailable` with guidance instead of an error.
const result = await formatCodeWithNativeTool('main = putStrLn "hi"\n', 'haskell', 'Main.hs', 8000)
console.log('haskell format status: ' + result.status + ' (ok: ' + String(result.ok) + ')')
console.log('  installHint: ' + (result.installHint ?? 'n/a'))
if (result.status === 'unavailable' && !result.installHint) {
  throw new Error('missing install hint for a dead chain')
}
console.log('language-coverage example: ok')
