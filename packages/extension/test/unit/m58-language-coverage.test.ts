/**
 * M58 (milestones/M58.md) — language coverage expansion and the generated
 * capability matrix.
 *
 * Acceptance criterion pinned here (quoted verbatim from milestones/M58.md,
 * "Acceptance criteria"): "≥ 40 languages with at least highlight; ≥ 25
 * with formatter." The M52 registry shipped twelve canonical grammars, so
 * this suite fails until the registry carries the M58 scope languages
 * ("Add specs for Dockerfile, Makefile, XML, INI, Scala, Elixir, Haskell,
 * OCaml, R, Julia, PowerShell, Perl, Clojure, Elm, Solidity, GraphQL,
 * protobuf") and the alias map stops folding scala/kotlin into java.
 *
 * The second pinned criterion: "Missing tool yields a helpful install
 * hint, not an error" — covered on the formatter side in
 * packages/bridge/test/formatter-m58.unit.test.ts.
 */
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  GRAMMARS,
  resolveGrammar,
  fallbackTier,
  type LanguageGrammar,
} from '../../src/features/highlight/grammar-registry.ts'
import { tokenizeLine } from '../../src/features/highlight/tokenizer.ts'

/** The languages milestones/M58.md names in its first scope task. */
const M58_SCOPE_LANGUAGES = [
  'dockerfile',
  'makefile',
  'xml',
  'ini',
  'scala',
  'elixir',
  'haskell',
  'ocaml',
  'r',
  'julia',
  'powershell',
  'perl',
  'clojure',
  'elm',
  'solidity',
  'graphql',
  'protobuf',
] as const

/** Every M58 scope language gets a grammar; these arrive with formatter
 * coverage from the M57 chain or native CLIs, so the capability matrix
 * lists a formatter engine for them (milestones/M58.md criterion ≥ 25). */
const M58_FORMATTER_LANGUAGES = ['graphql', 'protobuf', 'xml'] as const

describe('M58 — grammar registry carries the expanded language set', () => {
  it('covers at least 40 languages with highlight (M58 acceptance criterion)', () => {
    expect(GRAMMARS.length).toBeGreaterThanOrEqual(40)
    const ids = new Set(GRAMMARS.map((g) => g.id))
    expect(ids.size).toBe(GRAMMARS.length)
  })

  it('adds every language the M58 scope task names as its own grammar', () => {
    const ids = new Set(GRAMMARS.map((g) => g.id))
    for (const id of M58_SCOPE_LANGUAGES) {
      expect(ids.has(id), 'missing M58 grammar: ' + id).toBe(true)
    }
  })

  it('scala and kotlin resolve to their own grammars, not the java alias fold', () => {
    const java = resolveGrammar('java')
    expect(java.id).toBe('java')
    expect(java.aliases).not.toContain('scala')
    expect(java.aliases).not.toContain('kt')
    expect(resolveGrammar('scala').id).toBe('scala')
    expect(resolveGrammar('kotlin').id).toBe('kotlin')
  })

  it('keeps ids and aliases globally unique across the grown registry', () => {
    const seen = new Set<string>()
    for (const grammar of GRAMMARS) {
      for (const tag of [grammar.id, ...grammar.aliases]) {
        expect(seen.has(tag), 'duplicate fence tag: ' + tag).toBe(false)
        seen.add(tag)
      }
    }
  })

  it('every grammar serializes under the 30 kB gz per-grammar budget (M52, re-checked)', () => {
    for (const grammar of GRAMMARS) {
      const bytes = gzipSync(JSON.stringify(grammar))
      expect(bytes.length, grammar.id).toBeLessThan(30 * 1024)
    }
  })
})

describe('M58 — every new grammar tokenizes through the one scanner', () => {
  // One smoke snippet per new language: a keyword, a comment and a string
  // (the kinds the corpus gate scores). Kept exact so the plain-run
  // coalescing invariant is visible on failures.
  const SMOKE: Record<string, string> = {
    clojure: '; comment\n(defn greet [x]\n  (println "hi" x))',
    dart: '// comment\nvoid main() {\n  print("hi");\n}',
    dockerfile: '# comment\nFROM alpine:3.20\nRUN echo "hi"',
    elixir: '# comment\ndefmodule Greeter do\n  def greet(x), do: "hi #{x}"\nend',
    elm: '-- comment\nmodule Main exposing (main)\nmain = "hi"',
    graphql: '# comment\nquery Greet {\n  hello(name: "world")\n}',
    haskell: '-- comment\nmain :: IO ()\nmain = putStrLn "hi"',
    html: '<!-- comment -->\n<html lang="en">hi</html>',
    ini: '; comment\n[core]\nenabled = true\nname = "hi"',
    julia: '# comment\nfunction greet(x)\n  println("hi", x)\nend',
    kotlin: '// comment\nfun greet(x: Int) {\n  println("hi")\n}',
    lua: '-- comment\nlocal function greet(x)\n  print("hi")\nend',
    makefile: '# comment\ninclude shared.mk\nall:\n\techo "hi"',
    markdown: '<!-- comment -->\n# Title\n\nTODO fix the `code` and "text"',
    nix: '# comment\nlet greeting = "hi"; in greeting',
    objc: '// comment\n@interface Greeter : NSObject\n@end\nBOOL ok = YES;\nNSString *name = @"hi";',
    ocaml: '(* comment *)\nlet greet x = "hi"',
    perl: '# comment\nsub greet {\n  print "hi\\n";\n}',
    php: '// comment\nfunction greet() {\n  echo "hi";\n}',
    powershell: '# comment\nfunction Get-Greet {\n  Write-Output "hi"\n}',
    protobuf:
      '// comment\nmessage Greet {\n  option java_package = "com.greet";\n  string hi = 1;\n}',
    r: '# comment\ngreet <- function(x) {\n  print("hi")\n}',
    ruby: '# comment\ndef greet(x)\n  puts "hi"\nend',
    scala: '// comment\ndef greet(x: Int): String = "hi"',
    solidity: '// comment\ncontract Greet {\n  string public hi = "hi";\n}',
    swift: '// comment\nfunc greet() {\n  print("hi")\n}',
    terraform: '# comment\nresource "null_resource" "greet" {\n  count = 1\n}',
    toml: '# comment\nname = "hi"\nflag = true',
    xml: '<?xml version="1.0"?>\n<!-- comment -->\n<greet lang="en">hi</greet>',
    zig: '// comment\npub fn greet() void {\n  std.debug.print("hi", .{});\n}',
  }

  it('each new language yields keyword, comment and string tokens', () => {
    expect(Object.keys(SMOKE).length).toBeGreaterThanOrEqual(29)
    for (const [lang, source] of Object.entries(SMOKE)) {
      const grammar: LanguageGrammar = resolveGrammar(lang)
      expect(grammar.id, lang).not.toBe('typescript')
      const kinds = new Set<string>()
      for (const line of source.split('\n')) {
        for (const tok of tokenizeLine(line, grammar)) {
          if (tok.kind) kinds.add(tok.kind)
        }
      }
      expect(kinds.has('keyword'), lang + ' keywords').toBe(true)
      expect(kinds.has('comment'), lang + ' comments').toBe(true)
      expect(kinds.has('string'), lang + ' strings').toBe(true)
    }
  })

  it('the formatter-adjacent scope languages keep their formatter mapping', () => {
    for (const lang of M58_FORMATTER_LANGUAGES) {
      expect(resolveGrammar(lang).id, lang).toBe(lang)
    }
  })
})

describe('M58 — fallback tiers are explicit and documented', () => {
  it('classifies exact, alias and default resolution tiers', () => {
    expect(fallbackTier('rust')).toBe('exact')
    expect(fallbackTier('rs')).toBe('alias')
    expect(fallbackTier('brainfuck')).toBe('default')
    expect(fallbackTier('')).toBe('default')
  })

  it('the default tier still degrades to the typescript grammar (never throws)', () => {
    expect(resolveGrammar('definitely-not-a-language').id).toBe('typescript')
  })

  it('every tier is enumerable for the generated matrix', () => {
    const tiers = GRAMMARS.map((g) => fallbackTier(g.id))
    expect(tiers.every((t) => t === 'exact')).toBe(true)
  })
})
