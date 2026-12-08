/**
 * M52 (milestones/M52.md) — the grammar registry and the generated
 * language coverage matrix.
 *
 * Scope lines pinned here (quoted verbatim from milestones/M52.md):
 *   "Language coverage matrix generated from grammar registry."
 *   Risk/budget line: "Per grammar <= 30 kB gz."
 *
 * The registry is the single source of truth for which languages the
 * highlighter covers; the coverage matrix (docs/language-coverage.md) is
 * generated from it and pinned by docs-match-code. Per-grammar budgets
 * are real: each grammar serializes (gzipped) far under 30 kB, keeping
 * the lazy per-language chunk guarantee honest.
 */
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  formatCoverageMatrixMarkdown,
  GRAMMARS,
  languageCoverageMatrix,
  resolveGrammar,
  TOKEN_KINDS,
  type LanguageGrammar,
} from '../../src/features/highlight/grammar-registry.ts'

describe('M52 — grammar registry contract', () => {
  it('covers at least the twelve roadmap-relevant languages with unique ids and aliases', () => {
    expect(GRAMMARS.length).toBeGreaterThanOrEqual(12)
    const ids = new Set(GRAMMARS.map((g) => g.id))
    expect(ids.size).toBe(GRAMMARS.length)
    const aliases = new Set<string>()
    for (const grammar of GRAMMARS) {
      for (const alias of [grammar.id, ...grammar.aliases]) {
        expect(aliases.has(alias), 'duplicate alias: ' + alias).toBe(false)
        aliases.add(alias)
      }
    }
    const required = [
      'python',
      'typescript',
      'rust',
      'go',
      'java',
      'c',
      'csharp',
      'css',
      'json',
      'yaml',
      'bash',
      'sql',
    ]
    for (const id of required) expect(ids.has(id), 'missing grammar: ' + id).toBe(true)
  })

  it('every grammar carries keywords, line comments and string delims; aliases resolve', () => {
    for (const grammar of GRAMMARS) {
      expect(grammar.keywords.length, grammar.id).toBeGreaterThan(0)
      expect(grammar.stringDelims.length, grammar.id).toBeGreaterThan(0)
      const needsComment = grammar.id !== 'json'
      expect(
        grammar.lineComments.length > 0 || (grammar.blockComments?.length ?? 0) > 0,
        grammar.id
      ).toBe(needsComment)
    }
    expect(resolveGrammar('py').id).toBe('python')
    expect(resolveGrammar('Python3').id).toBe('python')
    expect(resolveGrammar('tsx').id).toBe('typescript')
    expect(resolveGrammar('golang').id).toBe('go')
    expect(resolveGrammar('C++').id).toBe('c')
    expect(resolveGrammar('sh').id).toBe('bash')
    // Unknown languages degrade to the default grammar, never throw (the
    // repair stream sees arbitrary fence tags).
    expect(resolveGrammar('cobol').id).toBe('typescript')
    expect(resolveGrammar('').id).toBe('typescript')
  })

  it('token kinds are exactly the seven the semantic styles know', () => {
    expect([...TOKEN_KINDS].sort()).toEqual(
      ['comment', 'decorator', 'function', 'keyword', 'number', 'string', 'type'].sort()
    )
  })

  it('per-grammar size budget: every grammar serializes under 30 kB gz (M52 budget)', () => {
    for (const grammar of GRAMMARS) {
      const bytes = gzipSync(Buffer.from(JSON.stringify(grammar), 'utf8')).length
      expect(bytes, grammar.id + ' gz size').toBeLessThanOrEqual(30 * 1024)
    }
  })
})

describe('M52 — generated language coverage matrix (docs-match-code)', () => {
  it('matrix rows mirror the registry exactly (sorted, alias-joined)', () => {
    const rows = languageCoverageMatrix()
    expect(rows.length).toBe(GRAMMARS.length)
    const sorted = [...GRAMMARS].sort((a, b) => a.id.localeCompare(b.id))
    rows.forEach((row, i) => {
      expect(row.id).toBe(sorted[i].id)
      expect(row.aliases).toEqual(sorted[i].aliases)
      expect(row.keywordCount).toBe(sorted[i].keywords.length)
      expect(row.lineComments).toEqual(sorted[i].lineComments)
      expect(row.hasBlockComments).toBe((sorted[i].blockComments?.length ?? 0) > 0)
    })
  })

  it('markdown rendering is stable and lists every language once', () => {
    const md = formatCoverageMatrixMarkdown()
    expect(md).toContain('# Language coverage matrix')
    expect(md).toContain('| Language | Aliases | Keywords | Line comments | Block comments |')
    for (const grammar of GRAMMARS as readonly LanguageGrammar[]) {
      expect(md.match(new RegExp('\\| ' + grammar.id + ' \\|', 'g'))?.length).toBe(1)
    }
    // Deterministic bytes: two renders agree (the docs-match test pins the
    // committed docs file against this output).
    expect(formatCoverageMatrixMarkdown()).toBe(md)
  })
})
