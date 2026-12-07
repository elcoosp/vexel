/**
 * M35 (milestones/M35.md) — the palette preview model.
 *
 * "Preview pane showing first lines, size, token estimate and secret-scan
 *  result before insert." Pure derivation from the read content: the first
 * five lines, the core len/4 token heuristic (M42 replaces the stub), and
 * the local scan verdict (the bridge's masked report still owns the attach
 * decision — the preview only SHOWS the results).
 */
import { estimateTokens, type SecretFinding } from '@vexel/core'

export const PREVIEW_LINE_COUNT = 5

export interface PalettePreview {
  relPath: string
  title: string
  firstLines: string[]
  truncatedLines: boolean
  chars: number
  tokensEst: number
  findings: ReadonlyArray<SecretFinding>
  scanVerdict: 'clean' | 'findings'
  scanCount: number
}

export function buildPreview(
  relPath: string,
  content: string,
  findings: ReadonlyArray<SecretFinding> = []
): PalettePreview {
  const lines = content.length === 0 ? [] : content.split('\n')
  const firstLines = lines.slice(0, PREVIEW_LINE_COUNT)
  return {
    relPath,
    title: relPath.split('/').pop() ?? relPath,
    firstLines,
    truncatedLines: lines.length > PREVIEW_LINE_COUNT,
    chars: content.length,
    tokensEst: estimateTokens(content, relPath),
    findings,
    scanVerdict: findings.length > 0 ? 'findings' : 'clean',
    scanCount: findings.length,
  }
}
