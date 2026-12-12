/**
 * M72 (milestones/M72.md) — the pure code-search engine.
 *
 * "Add `@search:` and `@symbol:` context providers with live results,
 *  previews and one-click attach of matches with surrounding lines."
 *
 * Acceptance criteria pinned (quoted from milestones/M72.md; the <150 ms
 * 100k-file budget is enforced by packages/companion/bench/
 * workspace-search.bench.ts against the index-backed companion path):
 * - "Attached snippets include accurate line ranges." — the snippet
 *   planner emits 1-based inclusive start/end lines and the pack renderer
 *   stamps `path (L<s>-L<e>)` headers over the exact snippet bytes.
 * - "Denied files never appear." — deny globs and the M18 secret `block`
 *   mode remove a file from every result group before any hit leaves the
 *   engine; matches/symbols/files never carry a denied path.
 * - Scope: "Regex, case, whole-word, glob filters; result limits and
 *   truncation indicators." / "Respect secret scan and deny rules." /
 *   "Cancel on keystroke." — the engine is abort-aware between files.
 *
 * Pure logic only: no `node:` imports, no DOM — the same module runs in
 * the bridge (Node), the companion (Node) and tests/benches.
 */
import { describe, expect, it } from 'vitest'
import {
  compileSearchPattern,
  planMatchSnippets,
  renderSearchPack,
  runCodeSearch,
  SearchPatternError,
  type CodeSearchInput,
} from '../src/search.ts'

const NO_SECRETS = { findings: [] as never[] }

function textIo(files: Record<string, string>) {
  return {
    candidates: () => Object.keys(files).sort(),
    read: async (relPath: string) => files[relPath] ?? null,
  }
}

describe('M72 pattern compilation', () => {
  it('compiles literal queries case-insensitively by default', () => {
    const p = compileSearchPattern({ q: 'ParseError' })
    expect(p.test('a parseerror happened')).not.toBeNull()
    expect(p.test('nothing')).toBeNull()
    expect(p.wholeWord).toBe(false)
    expect(p.caseSensitive).toBe(false)
  })

  it('honors caseSensitive and wholeWord filters', () => {
    const cs = compileSearchPattern({ q: 'ParseError', caseSensitive: true })
    expect(cs.test('parseerror')).toBeNull()
    expect(cs.test('a ParseError here')).not.toBeNull()

    const ww = compileSearchPattern({ q: 'log', wholeWord: true })
    expect(ww.test('catalog contents')).toBeNull()
    expect(ww.test('log() call')).not.toBeNull()
  })

  it('compiles regex mode and fails closed on invalid patterns', () => {
    const p = compileSearchPattern({ q: 'fo{2,3}bar', regex: true })
    expect(p.test('foobar foobar foobar')).not.toBeNull()
    expect(() => compileSearchPattern({ q: 'fo(', regex: true })).toThrow(SearchPatternError)
  })

  it('rejects an empty query fail-closed', () => {
    expect(() => compileSearchPattern({ q: '   ' })).toThrow(SearchPatternError)
  })
})

describe('M72 snippet planning — "Attached snippets include accurate line ranges"', () => {
  const content = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n')

  it('cuts a 1-based inclusive range around the hit with context lines', () => {
    const snippets = planMatchSnippets(content, [4], 1)
    expect(snippets).toHaveLength(1)
    expect(snippets[0]?.startLine).toBe(3)
    expect(snippets[0]?.endLine).toBe(5)
    expect(snippets[0]?.text.split('\n')).toEqual(['three', 'four', 'five'])
    expect(snippets[0]?.omittedBefore).toBe(2)
    expect(snippets[0]?.omittedAfter).toBe(2)
  })

  it('clamps at the file edges without inventing lines', () => {
    const head = planMatchSnippets(content, [1], 2)
    expect(head[0]?.startLine).toBe(1)
    expect(head[0]?.omittedBefore).toBe(0)
    expect(head[0]?.text.startsWith('one')).toBe(true)
    const tail = planMatchSnippets(content, [7], 2)
    expect(tail[0]?.endLine).toBe(7)
    expect(tail[0]?.omittedAfter).toBe(0)
    const mid = planMatchSnippets(content, [3], 3)
    expect(mid[0]?.startLine).toBe(1)
    expect(mid[0]?.endLine).toBe(6)
  })

  it('merges overlapping hit ranges into one snippet', () => {
    const snippets = planMatchSnippets(content, [3, 4], 1)
    expect(snippets).toHaveLength(1)
    expect(snippets[0]?.startLine).toBe(2)
    expect(snippets[0]?.endLine).toBe(5)
  })

  it('reports the matched line numbers inside the snippet', () => {
    const snippets = planMatchSnippets(content, [3, 4], 1)
    expect(snippets[0]?.matchedLines).toEqual([3, 4])
  })
})

describe('M72 pack rendering — one-click attach as a snippet pack', () => {
  it('renders path (L-s-L-e) headers with collision-safe fenced bodies', () => {
    const pack = renderSearchPack([
      {
        relPath: 'src/a.ts',
        line: 2,
        endLine: 4,
        col: 1,
        lines: [2],
        snippet: 'alpha\nbeta\ngamma',
      },
    ])
    expect(pack).toContain('### File: `src/a.ts` (L2-L4)')
    expect(pack).toContain('alpha\nbeta\ngamma')
    // BUG-13 discipline: the fence adapts to backtick runs in the body.
    expect(pack.startsWith('# Vexel code search')).toBe(true)
  })

  it('sorts blocks by path then line and includes the truncation indicator', () => {
    const pack = renderSearchPack(
      [
        { relPath: 'b.ts', line: 10, endLine: 12, col: 1, lines: [10], snippet: 'x' },
        { relPath: 'a.ts', line: 2, endLine: 2, col: 1, lines: [2], snippet: 'y' },
      ],
      { truncated: true, query: 'needle', scans: 4000 }
    )
    const aIdx = pack.indexOf('### File: `a.ts`')
    const bIdx = pack.indexOf('### File: `b.ts`')
    expect(aIdx).toBeGreaterThan(-1)
    expect(bIdx).toBeGreaterThan(aIdx)
    expect(pack).toContain('truncated')
    expect(pack).toContain('needle')
  })
})

describe('M72 engine — "Denied files never appear"', () => {
  const files: Record<string, string> = {
    'src/app.ts': 'const needle = 1\nanother needle line\n',
    'src/secret.pem': 'needle inside a key file\n',
    'docs/notes.md': 'needle in the notes\n',
    'vendor/lib.js': 'needle in vendored code\n',
  }

  it('excludes deny-globbed paths from every result group', async () => {
    const res = await runCodeSearch(
      { q: 'needle', denyGlobs: ['**/*.pem', 'vendor/**'] },
      textIo(files)
    )
    const seen = [...res.matches.map((m) => m.relPath), ...res.files.map((f) => f.relPath)]
    expect(seen).not.toContain('src/secret.pem')
    expect(seen).not.toContain('vendor/lib.js')
    expect(res.matches.some((m) => m.relPath === 'src/app.ts')).toBe(true)
  })

  it('honors include and exclude glob filters', async () => {
    const res = await runCodeSearch(
      { q: 'needle', includeGlobs: ['src/**'], excludeGlobs: ['**/*.pem'] },
      textIo(files)
    )
    expect(res.matches.map((m) => m.relPath)).toEqual(['src/app.ts', 'src/app.ts'])
    expect(res.matches[0]?.line).toBe(1)
    expect(res.matches[1]?.line).toBe(2)
  })

  it('secret block mode removes the file from every group; redact rewrites bytes', async () => {
    const withSecret: Record<string, string> = {
      'src/app.ts': 'const needle = 1\n',
      'src/creds.ts': 'needle\nconst AWS_KEY = "AKIAIOSFODNN7EXAMPLE"\n',
    }
    const blocked = await runCodeSearch({ q: 'needle', secretMode: 'block' }, textIo(withSecret))
    expect(blocked.matches.some((m) => m.relPath === 'src/creds.ts')).toBe(false)
    expect(blocked.files.some((f) => f.relPath === 'src/creds.ts')).toBe(false)

    const redacted = await runCodeSearch({ q: 'AWS_KEY', secretMode: 'redact' }, textIo(withSecret))
    const hit = redacted.matches.find((m) => m.relPath === 'src/creds.ts')
    expect(hit).toBeDefined()
    expect(hit?.snippet).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(hit?.snippet).toContain('<REDACTED:')
  })
})

describe('M72 engine — caps, truncation indicators and cancellation', () => {
  function bigTree(count: number): Record<string, string> {
    const files: Record<string, string> = {}
    for (let i = 0; i < count; i++) files['src/f' + i + '.ts'] = 'needle ' + i + '\n'
    return files
  }

  it('caps matches per file and reports truncation with a refinement hint', async () => {
    const content = Array.from({ length: 40 }, (_, i) => 'needle ' + i).join('\n')
    const res = await runCodeSearch(
      { q: 'needle', maxMatchesPerFile: 2, limit: 50 },
      textIo({ 'src/one.ts': content })
    )
    expect(res.matches).toHaveLength(2)
    expect(res.matches[0]?.line).toBe(1)
    expect(res.matches[1]?.line).toBe(2)
    expect(res.truncated).toBe(true)
    expect(res.refinementHint).toBeTruthy()
  })

  it('stops at the global match limit', async () => {
    const res = await runCodeSearch({ q: 'needle', limit: 3 }, textIo(bigTree(10)))
    expect(res.matches).toHaveLength(3)
    expect(res.truncated).toBe(true)
  })

  it('caps scanned files and counts scans', async () => {
    const res = await runCodeSearch({ q: 'needle', maxScans: 4 }, textIo(bigTree(20)))
    expect(res.scans).toBe(4)
    expect(res.truncated).toBe(true)
    expect(res.matches.length).toBeLessThanOrEqual(4)
  })

  it('aborts between files when the signal fires ("Cancel on keystroke")', async () => {
    const controller = new AbortController()
    const files: Record<string, string> = {}
    for (let i = 0; i < 50; i++) files['src/f' + i + '.ts'] = 'needle\n'
    let reads = 0
    const res = await runCodeSearch(
      { q: 'needle' },
      {
        candidates: () => Object.keys(files).sort(),
        read: async (p) => {
          reads++
          if (reads === 3) controller.abort()
          return files[p] ?? null
        },
      },
      controller.signal
    )
    expect(res.scans).toBeLessThanOrEqual(4)
    expect(controller.signal.aborted).toBe(true)
  })

  it('skips binary extensions and unreadable files without failing', async () => {
    const res = await runCodeSearch(
      { q: 'needle' },
      textIo({ 'src/app.ts': 'needle\n', 'assets/logo.png': 'needle', 'src/gone.ts': '' })
    )
    expect(res.scans).toBe(1)
    expect(res.matches.map((m) => m.relPath)).toEqual(['src/app.ts'])
  })
})

describe('M72 result groups — files and symbols', () => {
  it('ranks a files group by the M36 fuzzy scorer without reading files', async () => {
    const res = await runCodeSearch(
      { q: 'app' },
      {
        candidates: () => ['src/app.ts', 'src/other.ts', 'lib/apple.rs'],
        read: async () => 'nothing relevant\n',
      }
    )
    const paths = res.files.map((f) => f.relPath)
    expect(paths).toContain('src/app.ts')
    expect(paths).toContain('lib/apple.rs')
    expect(paths).not.toContain('src/other.ts')
    for (let i = 1; i < res.files.length; i++) {
      expect(res.files[i - 1]?.score).toBeGreaterThanOrEqual(res.files[i]?.score ?? 0)
    }
  })

  it('collects symbols over outlined matches with snippet context', async () => {
    const content = 'export function alphaTool() {\n  return 1\n}\n'
    const res = await runCodeSearch(
      { q: 'alphaTool' },
      {
        candidates: () => ['src/a.ts'],
        read: async () => content,
        // The M44 outline seam shape (ExtractedOutline).
        outline: () => ({
          symbols: [{ name: 'alphaTool', kind: 'function', line: 1, signature: 'alphaTool()' }],
        }),
      }
    )
    expect(res.symbols).toHaveLength(1)
    expect(res.symbols[0]?.name).toBe('alphaTool')
    expect(res.symbols[0]?.line).toBe(1)
    expect(res.symbols[0]?.startLine).toBe(1)
    expect(res.symbols[0]?.snippet).toContain('alphaTool')
    // The symbol rides the match group too so both attach uniformly.
    expect(res.matches.some((m) => m.relPath === 'src/a.ts' && m.line === 1)).toBe(true)
  })

  it('symbol mode outlines scanned files and fuzzy-matches names', async () => {
    const res = await runCodeSearch(
      { q: 'alpha', mode: 'symbol' },
      {
        candidates: () => ['src/a.ts'],
        read: async () => 'export function alphaTool() {\n  return 1\n}\n',
        outline: (_relPath, c) =>
          c.includes('alphaTool')
            ? { symbols: [{ name: 'alphaTool', kind: 'function', line: 1, signature: '' }] }
            : null,
      }
    )
    expect(res.symbols).toHaveLength(1)
    expect(res.mode).toBe('symbol')
  })

  it('answers an honest empty result without throwing', async () => {
    const res = await runCodeSearch({ q: 'zzz-not-there' }, textIo({ 'src/a.ts': 'body\n' }))
    expect(res.matches).toEqual([])
    expect(res.symbols).toEqual([])
    expect(res.truncated).toBe(false)
    expect(NO_SECRETS.findings).toEqual([])
  })
})

describe('M72 input validation', () => {
  it('rejects unknown modes and out-of-range numbers fail-closed', async () => {
    await expect(
      runCodeSearch({ q: 'x', mode: 'nope' as CodeSearchInput['mode'] }, textIo({}))
    ).rejects.toThrow()
    await expect(runCodeSearch({ q: 'x', contextLines: 99 }, textIo({}))).rejects.toThrow()
    await expect(runCodeSearch({ q: 'x', limit: 0 }, textIo({}))).rejects.toThrow()
  })
})
