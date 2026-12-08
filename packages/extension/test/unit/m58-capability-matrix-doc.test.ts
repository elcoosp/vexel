/**
 * M58 (milestones/M58.md) — docs-match-code for the generated capability
 * matrix.
 *
 * Acceptance criterion pinned here (quoted verbatim from
 * milestones/M58.md, scope task 3): "Generate docs/languages.md from
 * registries; docs-match-code test." ROADMAP §4.1 rule 5: "Update the
 * docs in the same PR as code: docs are checked against code by tests
 * (docs-match-code)."
 *
 * The matrix merges BOTH registries — the M52 grammar registry
 * (packages/extension/src/features/highlight/grammar-registry.ts) and the
 * formatter chain (packages/bridge/src/formatter.ts) — through the pure
 * builder in scripts/capability-matrix.ts, so one table answers "which
 * languages does Vexel highlight and/or format?" with the fallback tier
 * and the install hint. Committed bytes are pinned; regenerate with
 * `pnpm highlight:coverage` when a registry changes.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GRAMMARS, fallbackTier } from '../../src/features/highlight/grammar-registry.ts'
import { formatterCoverageMatrix, installHintFor } from '../../../bridge/src/formatter.ts'
import { buildCapabilityMatrixMarkdown } from '../../../../scripts/capability-matrix.ts'

const matrixInput = () => ({
  grammars: GRAMMARS,
  formatterRows: formatterCoverageMatrix(),
  installHintFor,
  fallbackTier,
})

describe('M58 — docs/languages.md is generated from both registries', () => {
  it('the committed matrix equals the registry rendering (docs-match-code)', () => {
    const docPath = new URL('../../../../docs/languages.md', import.meta.url)
    let committed: string
    try {
      committed = readFileSync(docPath, 'utf8')
    } catch {
      throw new Error(
        'docs/languages.md is missing — run `pnpm highlight:coverage` to generate the capability matrix from the registries'
      )
    }
    expect(committed).toBe(buildCapabilityMatrixMarkdown(matrixInput()))
  })

  it('the matrix proves the M58 acceptance criteria', () => {
    const md = buildCapabilityMatrixMarkdown(matrixInput())
    // "≥ 40 languages with at least highlight; ≥ 25 with formatter."
    expect(GRAMMARS.length).toBeGreaterThanOrEqual(40)
    expect(formatterCoverageMatrix().length).toBeGreaterThanOrEqual(25)
    expect(md).toContain('≥ 40 languages with at least highlight; ≥ 25 with formatter')
  })
})
