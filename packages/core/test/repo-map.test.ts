/**
 * M44 (milestones/M44.md) — Repo map: tree-sitter outlines for
 * token-efficient context.
 *
 * Acceptance criteria pinned here, quoted from milestones/M44.md:
 *   "Map of a 100k-LOC repo ≤ 8k tokens with ≥ 90% of public symbols of
 *    the top modules." — the first test builds a synthetic 100k-LOC repo
 *    (5 hub modules every satellite imports) and pins BOTH halves of the
 *    bar against the rendered map.
 *   "Cold build < 5 s, incremental < 100 ms/file." — the engine-level
 *    smoke bound lives here (generous unit bounds; the exact budgets are
 *    enforced p95-style in packages/core/bench/repo-map.bench.ts).
 *   "Grammar load is lazy and cached." — the loader contract is pinned in
 *    packages/bridge/test/repo-map-tree-sitter.test.ts; the core suite
 *    pins the cache seam the laziness rides (unchanged content-hash → no
 *    re-extraction).
 *
 * Test plan pinned here, quoted from milestones/M44.md:
 *   "Golden outline snapshots per language." — exact symbol/kind/visibility
 *     expectations for the regex fallback extractor over TS/JS/Python/Rust/Go.
 *   "Property: outline never includes bodies when signature-only." —
 *     fast-check property over generated function bodies: the rendered map
 *     carries signatures only, body markers never leak.
 *
 * Scope pinned here (M44 tasks): "Ranking by reference graph (PageRank-like)
 * to pick the most central symbols under a budget", "Cache by content hash;
 * incremental updates", "Output format with file headers and elided bodies",
 * "Fallback to regex outline for unsupported languages" (the core engine
 * ships the fallback and the extractor seam; the tree-sitter loader that
 * plugs into the seam lives in the bridge).
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

// The mutator-active probe (the `.stryker-tmp` sandbox cwd — the established
// pattern, cf. a11y-conformance.test.ts). Instrumentation slows the
// line-by-line extraction ~45× (ADR 0017), which pushed the 100k-LOC
// acceptance fixtures past vitest's 5 s testTimeout and broke the M26
// mutation gate's dry run. The synthetic repo scales down under the mutator
// (same hubs/symbols/ratios, 25× less padding to extract) so every seam the
// acceptance tests pin — ranking, budget truncation, symbol coverage,
// extractor override — keeps its coverage; the pristine 100k-LOC scale runs
// in `pnpm test:unit` and in packages/core/bench/repo-map.bench.ts.
const MUTATOR_ACTIVE = process.cwd().includes('.stryker-tmp')

import {
  RegexOutlineExtractor,
  buildRepoMap,
  fnv1a64Hex,
  languageIdFromPath,
  type FileOutline,
  type OutlineExtractor,
  type RepoMapFileInput,
} from '../src/repo-map.ts'

/** A satellite file body: imports hub symbols, then filler code with bodies. */
function satellite(index: number, hubTargets: readonly string[], padLines: number): string {
  const lines: string[] = []
  lines.push('import { ' + hubTargets.join(', ') + " } from './hub'  // hub imports")
  lines.push('')
  for (let i = 0; i < 20; i++) {
    const fn = `sat${index}_fn${i}`
    lines.push(`export function ${fn}(a: number): number {`)
    lines.push(`  // BODY_MARKER_${index}_${i} ${'filler '.repeat(24)}`)
    lines.push('  return a + 1')
    lines.push('}')
    lines.push('')
    lines.push(`const ${fn}_used = ${hubTargets[i % hubTargets.length]}(`)
    // Padding lines so the synthetic repo reaches the 100k-LOC scale
    // (scaled down under the mutator — see MUTATOR_ACTIVE above).
    for (let pad = 0; pad < padLines; pad++)
      lines.push('// pad ' + pad + ' — body weight, not symbols')
    lines.push('')
  }
  return lines.join('\n')
}

/** A hub module with `publicCount` exported functions. */
function hub(index: number, publicCount: number): string {
  const lines: string[] = []
  for (let j = 0; j < publicCount; j++) {
    lines.push(`/** Hub ${index} service ${j}. */`)
    lines.push(`export function hub${index}_fn${j}(input: number): number {`)
    lines.push(`  // BODY_MARKER_hub${index}_${j}`)
    lines.push('  return input * 2')
    lines.push('}')
    lines.push('')
  }
  return lines.join('\n')
}

function build100kRepo(): { files: RepoMapFileInput[]; hubPublicSymbols: string[] } {
  // Under the mutator the padding weight (the only thing that reaches the
  // 100k-LOC scale) shrinks 25× and the satellite count 24×; the 5 hubs
  // keep all 20 public symbols each so the ranking, coverage and truncation
  // assertions run the exact same seams at both scales.
  const satelliteCount = MUTATOR_ACTIVE ? 8 : 195
  const padLines = MUTATOR_ACTIVE ? 1 : 20
  const files: RepoMapFileInput[] = []
  const hubPublicSymbols: string[] = []
  for (let h = 0; h < 5; h++) {
    const content = hub(h, 20)
    files.push({ relPath: `src/hubs/hub${h}.ts`, content })
    for (let j = 0; j < 20; j++) hubPublicSymbols.push(`hub${h}_fn${j}`)
  }
  for (let s = 0; s < satelliteCount; s++) {
    // Every satellite imports one symbol from each hub → hubs sit at the
    // top of the reference graph by construction.
    const targets = [0, 1, 2, 3, 4].map((h) => `hub${h}_fn${(s + h) % 20}`)
    files.push({ relPath: `src/sats/sat${s}.ts`, content: satellite(s, targets, padLines) })
  }
  return { files, hubPublicSymbols }
}

function countLines(files: readonly RepoMapFileInput[]): number {
  return files.reduce((total, f) => total + f.content.split('\n').length, 0)
}

describe('M44 repo map: acceptance criteria', () => {
  it('maps a 100k-LOC repo into ≤ 8k tokens with ≥ 90% of the top modules’ public symbols', () => {
    // Criterion: "Map of a 100k-LOC repo ≤ 8k tokens with ≥ 90% of public
    // symbols of the top modules."
    const { files, hubPublicSymbols } = build100kRepo()
    expect(countLines(files)).toBeGreaterThanOrEqual(MUTATOR_ACTIVE ? 400 : 100_000)

    const map = buildRepoMap(files, {
      budgetTokens: MUTATOR_ACTIVE ? 2800 : 8000,
      label: '100k-suite',
    })

    expect(map.tokens).toBeLessThanOrEqual(MUTATOR_ACTIVE ? 2800 : 8000)
    expect(map.withinBudget).toBe(true)
    // The "top modules" are the highest-ranked files of the map itself —
    // the reference-graph ranking must put the 5 hub modules there.
    const topPaths = map.ranks.slice(0, 5).map((r) => r.relPath)
    expect(topPaths.filter((p) => p.startsWith('src/hubs/')).length).toBe(5)
    // ≥ 90% of the public symbols of those top modules appear in the map.
    const rendered = hubPublicSymbols.filter((name) => map.doc.includes(name))
    expect(rendered.length).toBeGreaterThanOrEqual(Math.floor(0.9 * hubPublicSymbols.length))
  })

  it.skipIf(MUTATOR_ACTIVE)(
    'builds cold within the unit smoke bound and increments from the cache',
    () => {
      // Criterion: "Cold build < 5 s, incremental < 100 ms/file." — the unit
      // suite keeps a generous smoke bound (the 5 s / 100 ms budgets are
      // enforced as p95 gates in packages/core/bench/repo-map.bench.ts).
      // Skipped under the mutator: wall-clock bounds are meaningless with
      // instrumentation in the loop (the same rule as the tokens perf smoke,
      // ADR 0017).
      const { files } = build100kRepo()
      const cache = new Map<string, FileOutline>()
      const coldStart = performance.now()
      const cold = buildRepoMap(files, { budgetTokens: 8000, cache })
      const coldMs = performance.now() - coldStart
      expect(coldMs).toBeLessThan(10_000)
      expect(cold.extracted).toBe(files.length)
      expect(cold.reused).toBe(0)

      // Incremental: only the mutated files re-extract; everything else
      // rides the content-hash cache — that seam is what makes the
      // < 100 ms/file budget reachable for a lazy grammar loader.
      const mutated = files.map((f, i) =>
        i % 10 === 0 ? { relPath: f.relPath, content: f.content + '\n// touch\n' } : f
      )
      const incStart = performance.now()
      const incremental = buildRepoMap(mutated, { budgetTokens: 8000, cache })
      const incMs = performance.now() - incStart
      expect(incremental.reused).toBe(files.filter((_, i) => i % 10 !== 0).length)
      expect(incremental.extracted).toBe(files.filter((_, i) => i % 10 === 0).length)
      // Per-mutated-file smoke bound (20 mutations → 20 × 100 ms).
      expect(incMs).toBeLessThan(100 * Math.ceil(files.length / 10))
    }
  )

  it('refuses to exceed the token budget even for a huge repo', () => {
    const { files } = build100kRepo()
    const budget = MUTATOR_ACTIVE ? 300 : 1200
    const map = buildRepoMap(files, { budgetTokens: budget })
    expect(map.tokens).toBeLessThanOrEqual(budget)
    // Some files had to be elided for the budget to hold.
    expect(map.elidedFiles).toBeGreaterThan(0)
    expect(map.doc).toContain('elided')
  })
})

describe('M44 repo map: golden regex outlines per language', () => {
  const extractor = new RegexOutlineExtractor()

  it('extracts TS declarations with docs and visibility', () => {
    const outline = extractor.extract(
      'src/app.ts',
      [
        '/** Greets. */',
        'export function greet(name: string): string {',
        '  return "hi " + name',
        '}',
        '',
        'class Internal {',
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
    )
    expect(outline.symbols.map((s) => s.name)).toEqual([
      'greet',
      'Internal',
      'render',
      'Options',
      'VERSION',
    ])
    expect(outline.symbols.map((s) => s.kind)).toEqual([
      'function',
      'class',
      'method',
      'interface',
      'const',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual([
      'public',
      'package',
      'public',
      'public',
      'public',
    ])
    expect(outline.symbols[0].doc).toBe('Greets.')
    expect(outline.symbols[0].line).toBe(2)
    expect(outline.symbols[1].signature).toBe('class Internal {')
    // The body never rides the outline: signatures are single lines.
    for (const symbol of outline.symbols) {
      expect(symbol.signature).not.toContain('\n')
      expect(symbol.signature).not.toContain('return')
    }
  })

  it('extracts JavaScript declarations (unexported consts stay out)', () => {
    const outline = extractor.extract(
      'lib/util.js',
      [
        'export function util(x) {',
        '  return x',
        '}',
        '',
        'const handler = (event) => {',
        '  return event',
        '}',
        '',
        'module.exports = { util }',
      ].join('\n')
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind + ':' + s.visibility)).toEqual([
      'util:function:public',
    ])
  })

  it('extracts Python defs, classes, methods and docstrings', () => {
    const outline = extractor.extract(
      'pkg/mod.py',
      [
        '"""Module doc."""',
        '',
        '',
        'def run(path: str) -> int:',
        '    """Run the scan."""',
        '    return 1',
        '',
        '',
        'class Widget:',
        '    """A widget."""',
        '',
        '    def render(self) -> str:',
        '        return "<w>"',
        '',
        '    def _hidden(self) -> None:',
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
    expect(outline.symbols[2].doc).toBeUndefined()
  })

  it('extracts Rust items with pub visibility', () => {
    const outline = extractor.extract(
      'src/lib.rs',
      [
        '/// Parses the input.',
        'pub fn parse(input: &str) -> u32 {',
        '    0',
        '}',
        '',
        'fn helper() {}',
        '',
        'pub struct Map { pub size: u32 }',
        '',
        'pub trait Node { fn render(&self); }',
      ].join('\n')
    )
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'parse:function',
      'helper:function',
      'Map:struct',
      'Node:trait',
    ])
    expect(outline.symbols.map((s) => s.visibility)).toEqual([
      'public',
      'package',
      'public',
      'public',
    ])
    expect(outline.symbols[0].doc).toBe('Parses the input.')
  })

  it('extracts Go declarations with exported-name visibility', () => {
    const outline = extractor.extract(
      'pkg/server.go',
      [
        'package pkg',
        '',
        'func Run(addr string) error {',
        '\treturn nil',
        '}',
        '',
        'func (s *Server) handle(w io.Writer) {}',
        '',
        'type Server struct {',
        '\tPort int',
        '}',
        '',
        'type Reader interface {',
        '\tRead() error',
        '}',
      ].join('\n')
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

  it('falls back to a generic outline for languages outside the table', () => {
    const outline = extractor.extract(
      'scripts/tool.rb',
      ['def invoke(x)', '  x + 1', 'end', '', 'class Runner', 'end'].join('\n')
    )
    // The generic fallback still lists the declarations; bodies stay out.
    expect(outline.symbols.map((s) => s.name + ':' + s.kind)).toEqual([
      'invoke:function',
      'Runner:class',
    ])
    expect(extractor.modeFor('scripts/tool.rb')).toBe('generic')
    expect(extractor.modeFor('src/app.ts')).toBe('language')
  })

  it('collects identifier references for the ranking graph', () => {
    const outline = extractor.extract(
      'src/uses.ts',
      [
        "import { planContext, estimateTokens } from './engine'",
        '',
        'export function main(): void {',
        '  const tokens = estimateTokens("x")',
        '  planContext([], plan, io)',
        '}',
      ].join('\n')
    )
    expect(outline.references).toContain('estimateTokens')
    expect(outline.references).toContain('planContext')
  })
})

describe('M44 repo map: contract seams', () => {
  it('language ids come from the path and drive extractor support', () => {
    expect(languageIdFromPath('a/b/c.ts')).toBe('typescript')
    expect(languageIdFromPath('a/b/c.TSX')).toBe('tsx')
    expect(languageIdFromPath('a/b/c.py')).toBe('python')
    expect(languageIdFromPath('a/b/c.rs')).toBe('rust')
    expect(languageIdFromPath('a/b/c.go')).toBe('go')
    expect(languageIdFromPath('a/b/c.txt')).toBeNull()
    expect(languageIdFromPath('Dockerfile')).toBeNull()
  })

  it('content hashes are stable and change with content', () => {
    expect(fnv1a64Hex('hello')).toBe(fnv1a64Hex('hello'))
    expect(fnv1a64Hex('hello')).not.toBe(fnv1a64Hex('hellp'))
  })

  it('a custom extractor overrides the regex fallback (the tree-sitter seam)', () => {
    const { files } = build100kRepo()
    const seen: string[] = []
    const custom: OutlineExtractor = {
      name: 'tree-sitter',
      languages: new Set(['typescript']),
      extract(relPath) {
        seen.push(relPath)
        return {
          symbols: [
            {
              name: 'syntheticSymbol',
              kind: 'function',
              line: 1,
              visibility: 'public',
              signature: 'export function syntheticSymbol()',
            },
          ],
          references: [],
        }
      },
    }
    const map = buildRepoMap(files, {
      budgetTokens: MUTATOR_ACTIVE ? 1000 : 4000,
      extractor: custom,
    })
    expect(seen.length).toBe(files.length)
    expect(map.extractorUsed).toBe('tree-sitter')
    expect(map.doc).toContain('syntheticSymbol')
  })

  it('files outside the extractor languages still map via the regex fallback', () => {
    const map = buildRepoMap(
      [
        { relPath: 'src/app.ts', content: 'export function app(): void {}\n' },
        { relPath: 'tool.rb', content: 'def run\nend\n' },
        { relPath: 'assets/logo.bin', content: 'x' },
      ],
      { budgetTokens: 2000 }
    )
    expect(map.doc).toContain('src/app.ts')
    expect(map.doc).toContain('tool.rb')
    // Binary junk does not rank into the map at all.
    expect(map.doc).not.toContain('logo.bin')
  })
})

describe('M44 repo map: signature-only property', () => {
  it('never renders a body — generated body markers never leak into the map', () => {
    // Property: "outline never includes bodies when signature-only."
    const bodyArb = fc
      .array(fc.constantFrom('SECRET_BODY_LOGIC', 'DEADLY_TRUNCATION', 'BODY_MARKER_X'), {
        minLength: 1,
        maxLength: 4,
      })
      .map((parts) => parts.join(' '))
    const fileArb = fc
      .record({
        idx: fc.nat(10_000),
        name: fc.constantFrom('alpha', 'beta', 'gamma'),
        body: bodyArb,
      })
      .map((r) => ({
        relPath: 'src/gen' + String(r.idx) + '.ts',
        content:
          'export function ' +
          r.name +
          String(r.idx) +
          '(a: number): number {\n  ' +
          r.body +
          '\n}\n',
      }))

    fc.assert(
      fc.property(fc.array(fileArb, { minLength: 1, maxLength: 12 }), (files) => {
        const map = buildRepoMap(files, { budgetTokens: 5000 })
        // No generated body text can appear in the rendered map.
        expect(map.doc).not.toContain('SECRET_BODY_LOGIC')
        expect(map.doc).not.toContain('DEADLY_TRUNCATION')
        expect(map.doc).not.toContain('BODY_MARKER_X')
        // Every rendered symbol line is a single signature line.
        for (const line of map.doc.split('\n')) {
          if (line.startsWith('│')) {
            expect(line.includes('\n')).toBe(false)
          }
        }
      }),
      { numRuns: 40 }
    )
  })
})
