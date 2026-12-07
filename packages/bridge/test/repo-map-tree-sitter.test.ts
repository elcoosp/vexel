/**
 * M44 (milestones/M44.md) — the bridge tree-sitter outline extractor.
 *
 * Acceptance criterion pinned here, quoted from milestones/M44.md:
 *   "Grammar load is lazy and cached." — nothing loads at create(); the
 *   first `ensureLanguages('typescript')` performs exactly one
 *   `Language.load` for that language; re-ensuring and re-extracting add
 *   no loads (the loadedLanguages() probe stays at one entry).
 *
 * Scope pinned here (M44 tasks): "Bundle tree-sitter WASM + grammars ...
 * lazily" (all 16 bundled grammars resolve from the installed
 * tree-sitter-wasms package and parse), "Queries per language extracting
 * declarations with docs and visibility" (golden symbols per query
 * language), "Fallback to regex outline for unsupported languages" and
 * the ROADMAP §9 reliability bar ("Every dependency failure has tested
 * degradation" — a missing grammar directory degrades to the regex
 * fallback and records a failure entry instead of throwing).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  TreeSitterOutlineExtractor,
  getSharedTreeSitterExtractor,
} from '../src/repo-map/tree-sitter-outline.ts'

const TS_FIXTURE = [
  '/** Adds one. */',
  'export function addOne(n: number): number {',
  '  return n + 1',
  '}',
  '',
  'class Widget {',
  '  private size = 3',
  '  render(): string { return "<w>" }',
  '}',
  '',
  'export interface Options {',
  '  name: string',
  '}',
  '',
  'const hidden = 5',
  'export const VERSION = "1.0"',
].join('\n')

describe('M44 tree-sitter extractor: lazy + cached grammar loads', () => {
  it('loads nothing at create and nothing at import time', () => {
    const extractor = TreeSitterOutlineExtractor.create()
    expect(extractor.loadedLanguages()).toEqual([])
    expect(extractor.failures()).toEqual([])
  })

  it('performs exactly one grammar load per language and caches it', async () => {
    const extractor = TreeSitterOutlineExtractor.create()
    const loaded = await extractor.ensureLanguages(['typescript'])
    expect(loaded).toEqual(['typescript'])
    expect(extractor.loadedLanguages()).toEqual(['typescript'])

    // Several files of the same language ride the one cached grammar.
    for (let i = 0; i < 3; i++) {
      extractor.extract('src/app' + String(i) + '.ts', TS_FIXTURE)
    }
    expect(extractor.loadedLanguages()).toEqual(['typescript'])
    expect(extractor.failures()).toEqual([])

    // Re-ensuring (the route calls this per request) adds no loads.
    await extractor.ensureLanguages(['typescript', 'typescript'])
    expect(extractor.loadedLanguages()).toEqual(['typescript'])
  })

  it('leaves un-ensured languages on the regex fallback (laziness)', async () => {
    const extractor = TreeSitterOutlineExtractor.create()
    await extractor.ensureLanguages(['typescript'])
    expect(extractor.extractorFor('src/app.ts')).toBe('tree-sitter')
    expect(extractor.extractorFor('scripts/tool.py')).toBe('regex')
    const pyOutline = extractor.extract('scripts/tool.py', 'def run(p):\n    return p\n')
    expect(pyOutline.symbols.map((s) => s.name)).toEqual(['run'])
  })
})

describe('M44 tree-sitter extractor: queries per language', () => {
  let extractor: TreeSitterOutlineExtractor

  beforeAll(async () => {
    extractor = TreeSitterOutlineExtractor.create()
    await extractor.ensureLanguages([
      'typescript',
      'tsx',
      'javascript',
      'python',
      'rust',
      'go',
      'java',
      'c',
      'cpp',
      'c_sharp',
      'ruby',
      'php',
      'kotlin',
      'swift',
      'scala',
      'bash',
    ])
    expect(extractor.failures()).toEqual([])
    expect(extractor.loadedLanguages().length).toBe(16)
  })

  it('extracts TS declarations with docs and visibility', () => {
    const outline = extractor.extract('src/app.ts', TS_FIXTURE)
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'addOne:function',
      'Widget:class',
      'render:method',
      'Options:interface',
      'VERSION:const',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual([
      'public',
      'package',
      'public',
      'public',
      'public',
    ])
    expect(outline.symbols[0].doc).toBe('Adds one.')
    expect(outline.symbols[0].line).toBe(2)
    // Signature-only: the body never rides the outline.
    for (const symbol of outline.symbols) {
      expect(symbol.signature).not.toContain('return')
    }
  })

  it('extracts TSX declarations (JSX file)', () => {
    const outline = extractor.extract(
      'src/panel.tsx',
      'export function Panel(): JSX.Element {\n  return <div />\n}\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual(['Panel:function'])
  })

  it('extracts JavaScript declarations incl. arrow consts', () => {
    const outline = extractor.extract(
      'lib/util.js',
      'export function util(x) {\n  return x\n}\n\nconst handler = (event) => {\n  return event\n}\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'util:function',
      'handler:const',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual(['public', 'package'])
  })

  it('extracts Python defs, classes, methods, docstrings and underscore privacy', () => {
    const outline = extractor.extract(
      'pkg/mod.py',
      [
        'def run(path):',
        '    """Run the scan."""',
        '    return 1',
        '',
        'class Widget:',
        '    def render(self):',
        '        return "<w>"',
        '',
        '    def _hidden(self):',
        '        return None',
      ].join('\n')
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'run:function',
      'Widget:class',
      'render:method',
      '_hidden:method',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual([
      'public',
      'public',
      'public',
      'private',
    ])
    expect(outline.symbols[0].doc).toBe('Run the scan.')
  })

  it('extracts Rust items with pub visibility and doc comments', () => {
    const outline = extractor.extract(
      'src/lib.rs',
      '/// Parses the input.\npub fn parse(input: &str) -> u32 {\n    0\n}\n\nfn helper() {}\n\npub struct Map { pub size: u32 }\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'parse:function',
      'helper:function',
      'Map:struct',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual(['public', 'package', 'public'])
    expect(outline.symbols[0].doc).toBe('Parses the input.')
  })

  it('extracts Go declarations with exported-name visibility', () => {
    const outline = extractor.extract(
      'pkg/server.go',
      'package pkg\n\nfunc Run(addr string) error {\n\treturn nil\n}\n\nfunc (s *Server) handle(w io.Writer) {}\n\ntype Server struct {\n\tPort int\n}\n\ntype Reader interface {\n\tRead() error\n}\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'Run:function',
      'handle:method',
      'Server:struct',
      'Reader:interface',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual([
      'public',
      'package',
      'public',
      'public',
    ])
  })

  it('extracts Java declarations with modifier visibility', () => {
    const outline = extractor.extract(
      'src/App.java',
      'public class App {\n  public int run(String input) {\n    return 1;\n  }\n  private int secret() {\n    return 2;\n  }\n}\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'App:class',
      'run:method',
      'secret:method',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual(['public', 'public', 'private'])
  })

  it('extracts C function and struct declarations', () => {
    const outline = extractor.extract(
      'src/lib.c',
      'static int helper(int a) {\n  return a;\n}\n\nint run(int b) {\n  return b;\n}\n\nstruct Config {\n  int size;\n};\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'helper:function',
      'run:function',
      'Config:struct',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual(['package', 'public', 'public'])
  })

  it('extracts C# declarations', () => {
    const outline = extractor.extract(
      'src/Widget.cs',
      'public class Widget {\n  public string Render() {\n    return "<w>";\n  }\n  private int size;\n}\n'
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'Widget:class',
      'Render:method',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual(['public', 'public'])
  })

  it('extracts the generic-walk grammars (Ruby, PHP, Kotlin, Swift, Scala, Bash)', () => {
    // The ruby grammar names its nodes `method`/`class`; the walk maps them 1:1.
    const ruby = extractor.extract(
      'tool.rb',
      'def invoke(x)\n  x + 1\nend\n\nclass Runner\n  def run\n  end\nend\n'
    )
    expect(ruby.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'invoke:method',
      'Runner:class',
      'run:method',
    ])
    const php = extractor.extract('tool.php', '<?php\nfunction scan($x) {\n  return $x;\n}\n')
    expect(php.symbols.map((s) => s.name + ':' + s.kind)).toEqual(['scan:function'])
    const kotlin = extractor.extract(
      'Tool.kt',
      'class Runner {\n  fun run(): Int {\n    return 1\n  }\n}\n'
    )
    expect(kotlin.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'Runner:class',
      'run:function',
    ])
    const scala = extractor.extract(
      'Main.scala',
      'object Main {\n  def run(x: Int): Int = x + 1\n}\n'
    )
    expect(scala.symbols.map((s) => s.name + ':' + s.kind)).toEqual(['run:function'])
    const swift = extractor.extract(
      'Tool.swift',
      'struct Config {\n  var size: Int = 3\n}\n\nclass Widget {\n  func run() -> Int {\n    return 1\n  }\n}\n'
    )
    expect(swift.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'Config:class',
      'Widget:class',
      'run:function',
    ])
    const lua = extractor.extract('tool.lua', 'function invoke(x)\n  return x\nend\n')
    // lua ships in tree-sitter-wasms but is NOT bundled (its grammar errors
    // on core `local function` syntax), so .lua rides the regex fallback.
    expect(extractor.extractorFor('tool.lua')).toBe('regex')
    expect(lua.symbols.map((s) => s.name + ':' + s.kind)).toEqual(['invoke:function'])
    const bash = extractor.extract('tool.sh', 'run() {\n  echo hi\n}\n')
    expect(bash.symbols.map((s) => s.name + ':' + s.kind)).toEqual(['run:function'])
  })

  it('collects identifier references for the ranking graph', () => {
    const outline = extractor.extract(
      'src/uses.ts',
      "import { planContext } from './engine'\n\nexport function main(): void {\n  planContext([], plan, io)\n}\n"
    )
    expect(outline.references).toContain('planContext')
  })
})

describe('M44 tree-sitter extractor: tested degradation', () => {
  it('degrades a missing grammar directory to the regex fallback', async () => {
    const extractor = TreeSitterOutlineExtractor.create({ grammarDir: '/nonexistent-grammars' })
    const loaded = await extractor.ensureLanguages(['typescript'])
    expect(loaded).toEqual([])
    expect(extractor.loadedLanguages()).toEqual([])
    const failures = extractor.failures()
    expect(failures.length).toBe(1)
    expect(failures[0]?.lang).toBe('typescript')
    // The regex fallback still maps the file — nothing throws.
    expect(extractor.extractorFor('src/app.ts')).toBe('regex')
    const outline = extractor.extract('src/app.ts', 'export function app(): void {}\n')
    expect(outline.symbols.map((s) => s.name)).toEqual(['app'])
  })
})

describe('M44 tree-sitter extractor: shared singleton', () => {
  it('hands the route layer one lazy process-wide extractor', async () => {
    const shared = getSharedTreeSitterExtractor()
    const again = getSharedTreeSitterExtractor()
    expect(again).toBe(shared)
    await shared.ensureLanguages(['typescript'])
    expect(shared.loadedLanguages()).toContain('typescript')
  })
})
