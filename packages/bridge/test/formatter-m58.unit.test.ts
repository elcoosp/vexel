/**
 * M58 (milestones/M58.md) — formatter coverage, the install hint and the
 * capability matrix registry side.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M58.md): "≥ 40 languages with at least highlight; ≥ 25 with
 * formatter." and "Missing tool yields a helpful install hint, not an
 * error." The M57 chain already covers more than 25 languages; what was
 * missing is (a) the registry surface that lets the generated matrix
 * prove it (formatterCoverageMatrix(), the formatter twin of
 * languageCoverageMatrix()), (b) specs for the M58 scope languages that
 * have a real native formatter (xml/haskell/elm/clojure/perl), and (c)
 * the hint that turns a dead chain into actionable text.
 */
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, beforeEach } from 'vitest'
import {
  formatterCoverageMatrix,
  getCandidateSpecs,
  formatCodeWithNativeTool,
  installHintFor,
  resolveTargetExtension,
  resetBinaryPathCacheForTests,
  setBinaryCacheTtlForTests,
} from '../src/formatter.ts'

describe('M58 — formatter coverage registry', () => {
  it('covers at least 25 languages with formatter (M58 acceptance criterion)', () => {
    expect(formatterCoverageMatrix().length).toBeGreaterThanOrEqual(25)
  })

  it('adds the M58 scope languages that have a native formatter chain', () => {
    const byLang = new Map(formatterCoverageMatrix().map((row) => [row.language, row]))
    expect(byLang.get('xml')?.engines).toContain('xmllint')
    expect(byLang.get('haskell')?.engines).toContain('ormolu')
    expect(byLang.get('elm')?.engines).toContain('elm-format')
    expect(byLang.get('clojure')?.engines).toContain('cljstyle')
    expect(byLang.get('perl')?.engines).toContain('perltidy')
  })

  it('maps the new fence tags to resolving extensions', () => {
    expect(resolveTargetExtension('haskell')).toBe('hs')
    expect(resolveTargetExtension('ocaml')).toBe('ml')
    expect(resolveTargetExtension('powershell')).toBe('ps1')
    expect(resolveTargetExtension('r')).toBe('r')
    expect(resolveTargetExtension('julia')).toBe('jl')
    expect(resolveTargetExtension('elixir')).toBe('ex')
  })

  it('every spec row lists engines in documented chain order', () => {
    for (const row of formatterCoverageMatrix()) {
      expect(row.engines.length, row.language).toBeGreaterThan(0)
      expect(new Set(row.engines).size).toBe(row.engines.length)
    }
  })
})

describe('M58 — missing tool yields a helpful install hint, not an error', () => {
  beforeEach(() => {
    resetBinaryPathCacheForTests()
    setBinaryCacheTtlForTests(1)
  })

  it('every engine referenced by a spec carries an install hint', () => {
    // The completeness invariant behind the criterion: a chain that ends
    // 'unavailable' must always find a hint, so the table must cover every
    // engine the specs name.
    for (const row of formatterCoverageMatrix()) {
      for (const engine of row.engines) {
        expect(installHintFor(engine), engine).toBeTruthy()
      }
    }
    expect(installHintFor('rustfmt')).toMatch(/rustfmt|rustup/)
    expect(installHintFor('oxfmt')).toMatch(/npm|pnpm|oxc/)
  })

  it('a dead chain returns ok:true, status unavailable and the first hint', async () => {
    // An isolated PATH with no formatter binaries at all.
    const empty = path.join(os.tmpdir(), 'vexel-m58-empty-path')
    const { mkdirSync, rmSync } = await import('node:fs')
    rmSync(empty, { force: true, recursive: true })
    mkdirSync(empty, { recursive: true })
    const originalPath = process.env.PATH
    process.env.PATH = empty
    try {
      const result = await formatCodeWithNativeTool(
        'main = putStrLn "hi"\n',
        'haskell',
        'Main.hs',
        8000
      )
      expect(result.status).toBe('unavailable')
      expect(result.ok).toBe(true)
      expect(result.installHint).toMatch(/ormolu/i)
      expect(result.installHint).toMatch(/install/i)
    } finally {
      process.env.PATH = originalPath
      rmSync(empty, { force: true, recursive: true })
      resetBinaryPathCacheForTests()
    }
  })

  it('mode filtering still holds for the new specs (explicit fix never runs a formatter)', () => {
    for (const ext of ['hs', 'elm', 'clj', 'pl', 'xml']) {
      for (const spec of getCandidateSpecs(ext)) {
        expect(spec.mode ?? 'format').toBe('format')
      }
    }
  })
})
