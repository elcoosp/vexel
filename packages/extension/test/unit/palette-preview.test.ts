/**
 * M35 (milestones/M35.md) — the preview model builder.
 *
 * "Preview pane showing first lines, size, token estimate and secret-scan
 *  result before insert." The machine stores raw preview inputs; this pure
 * module derives the renderable model (first 5 lines, the core len/4 token
 * estimate, the scan verdict) that the view localizes.
 */
import { describe, expect, it } from 'vitest'
import { estimateTokens } from '@vexel/core'
import { buildPreview } from '../../src/features/palette/preview'
import type { SecretFinding } from '@vexel/core'

const finding: SecretFinding = {
  ruleId: 'aws-key',
  line: 3,
  col: 5,
  preview: 'AKIA…',
  length: 20,
}

describe('M35 — buildPreview', () => {
  it('keeps the first five lines and derives size + token estimate', () => {
    const content = Array.from({ length: 12 }, (_, i) => 'line ' + (i + 1)).join('\n')
    const model = buildPreview('src/config.ts', content, [])
    expect(model.relPath).toBe('src/config.ts')
    expect(model.firstLines).toHaveLength(5)
    expect(model.firstLines[0]).toBe('line 1')
    expect(model.firstLines[4]).toBe('line 5')
    expect(model.truncatedLines).toBe(true)
    expect(model.chars).toBe(content.length)
    expect(model.tokensEst).toBe(estimateTokens(content, 'src/config.ts'))
    expect(model.findings).toEqual([])
    expect(model.scanVerdict).toBe('clean')
  })

  it('short content reports no line truncation and at least one token', () => {
    const model = buildPreview('x', 'hi', [])
    expect(model.firstLines).toEqual(['hi'])
    expect(model.truncatedLines).toBe(false)
    expect(model.tokensEst).toBe(1)
  })

  it('empty content still yields a valid model (empty state)', () => {
    const model = buildPreview('e', '', [])
    expect(model.firstLines).toEqual([])
    expect(model.truncatedLines).toBe(false)
    expect(model.chars).toBe(0)
    expect(model.tokensEst).toBe(1)
  })

  it('findings produce a findings verdict and ride the model (scan result)', () => {
    const model = buildPreview('secret.env', 'TOKEN=…', [finding])
    expect(model.findings).toEqual([finding])
    expect(model.scanVerdict).toBe('findings')
    expect(model.scanCount).toBe(1)
  })
})
