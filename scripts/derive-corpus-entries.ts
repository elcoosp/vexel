/**
 * M58 helper — derive candidate golden token pairs for the new grammar
 * corpus entries. Prints `expected` pair arrays from the live tokenizer;
 * every printed entry is then hand-reviewed for semantic correctness
 * (keyword/comment/string where the language actually has one) before it
 * becomes a corpus row. This script is a derivation aid, NOT the oracle:
 * the M52 corpus discipline (hand-authored goldens) is preserved by the
 * review step, and the 12 pre-M58 languages keep their original entries.
 */
import { tokenizeCode, flattenTokensForDerivation } from './derive-flatten.ts'

const SNIPPETS: Record<string, string> = {
  clojure: ['; comment', '(defn greet [x]', '  (println "hi" x))'].join('\n'),
  dart: ['// comment', 'void main() {', '  print("hi");', '}'].join('\n'),
  dockerfile: ['# comment', 'FROM alpine:3.20', 'RUN echo "hi"'].join('\n'),
  elixir: ['# comment', 'defmodule Greeter do', '  def greet(x), do: "hi"', 'end'].join('\n'),
  elm: ['-- comment', 'module Main exposing (main)', 'main = "hi"'].join('\n'),
  graphql: ['# comment', 'query Greet {', '  hello(name: "world")', '}'].join('\n'),
  haskell: ['-- comment', 'main :: IO ()', 'main = putStrLn "hi"'].join('\n'),
  html: ['<?xml version="1.0"?>', '<!-- comment -->', '<html lang="en">hi</html>'].join('\n'),
  ini: ['; comment', '[core]', 'enabled = true', 'name = "hi"'].join('\n'),
  julia: ['# comment', 'function greet(x)', '  println("hi", x)', 'end'].join('\n'),
  kotlin: ['// comment', 'fun greet(x: Int) {', '  println("hi")', '}'].join('\n'),
  lua: ['-- comment', 'local function greet(x)', '  print("hi")', 'end'].join('\n'),
  makefile: ['# comment', 'include shared.mk', 'all:', '\techo "hi"'].join('\n'),
  markdown: ['<!-- comment -->', '# Title', '', 'TODO fix the `code` and "text"'].join('\n'),
  nix: ['# comment', 'let greeting = "hi"; in greeting'].join('\n'),
  objc: [
    '// comment',
    '@interface Greeter : NSObject',
    '@end',
    'BOOL ok = YES;',
    'NSString *name = @"hi";',
  ].join('\n'),
  ocaml: ['(* comment *)', 'let greet x = "hi"'].join('\n'),
  perl: ['# comment', 'sub greet {', '  print "hi\\n";', '}'].join('\n'),
  php: ['// comment', 'function greet() {', '  echo "hi";', '}'].join('\n'),
  powershell: ['# comment', 'function Get-Greet {', '  Write-Output "hi"', '}'].join('\n'),
  protobuf: [
    '// comment',
    'message Greet {',
    '  option java_package = "com.greet";',
    '  string hi = 1;',
    '}',
  ].join('\n'),
  r: ['# comment', 'greet <- function(x) {', '  print("hi")', '}'].join('\n'),
  ruby: ['# comment', 'def greet(x)', '  puts "hi"', 'end'].join('\n'),
  scala: ['// comment', 'def greet(x: Int): String = "hi"'].join('\n'),
  solidity: ['// comment', 'contract Greet {', '  string public hi = "hi";', '}'].join('\n'),
  swift: ['// comment', 'func greet() {', '  print("hi")', '}'].join('\n'),
  terraform: ['# comment', 'resource "null_resource" "greet" {', '  count = 1', '}'].join('\n'),
  toml: ['# comment', 'name = "hi"', 'flag = true'].join('\n'),
  xml: ['<?xml version="1.0"?>', '<!-- comment -->', '<greet lang="en">hi</greet>'].join('\n'),
  zig: ['// comment', 'pub fn greet() void {', '  std.debug.print("hi", .{});', '}'].join('\n'),
}

for (const [lang, source] of Object.entries(SNIPPETS)) {
  console.log('    entry({')
  console.log("      id: '" + lang + "-m58-smoke',")
  console.log("      language: '" + lang + "',")
  console.log('      lines: [')
  for (const line of source.split('\n')) {
    console.log('        ' + JSON.stringify(line) + ',')
  }
  console.log('      ],')
  const pairs = flattenTokensForDerivation(source, tokenizeCode(source, lang))
  console.log('      expected: [')
  for (const [kind, text] of pairs) {
    console.log(
      '        [' + (kind === null ? 'null' : "'" + kind + "'") + ', ' + JSON.stringify(text) + '],'
    )
  }
  console.log('      ],')
  console.log('    }),')
}
