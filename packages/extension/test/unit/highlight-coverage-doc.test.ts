/**
 * M52 (milestones/M52.md) — docs-match-code for the generated language
 * coverage matrix.
 *
 * Scope line pinned here (quoted verbatim): "Language coverage matrix
 * generated from grammar registry." ROADMAP §4.1 rule 5: "Update the docs
 * in the same PR as code: docs are checked against code by tests
 * (docs-match-code)." The committed docs/language-coverage.md must equal
 * the registry's rendering byte for byte; regenerate with
 * `pnpm highlight:coverage` when the registry changes.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatCoverageMatrixMarkdown } from '../../src/features/highlight/grammar-registry.ts'

describe('M52 — docs/language-coverage.md is generated from the registry', () => {
  it('the committed matrix equals the registry rendering (docs-match-code)', () => {
    const docPath = new URL('../../../../docs/language-coverage.md', import.meta.url)
    let committed: string
    try {
      committed = readFileSync(docPath, 'utf8')
    } catch {
      throw new Error(
        'docs/language-coverage.md is missing — run `pnpm highlight:coverage` to generate it from the grammar registry'
      )
    }
    expect(committed).toBe(formatCoverageMatrixMarkdown())
  })
})
