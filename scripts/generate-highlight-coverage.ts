/**
 * M52 (milestones/M52.md) — generate docs/language-coverage.md from the
 * grammar registry ("Language coverage matrix generated from grammar
 * registry"). The bytes are pinned by
 * packages/extension/test/unit/highlight-coverage-doc.test.ts
 * (docs-match-code) — run this script whenever the registry changes.
 *
 * M58 (milestones/M58.md) extends the same run with the capability
 * matrix docs/languages.md ("Generate docs/languages.md from registries;
 * docs-match-code test"), merging the highlight registry and the
 * formatter chain through scripts/capability-matrix.ts. Pinned by
 * packages/extension/test/unit/m58-capability-matrix-doc.test.ts.
 *
 * Run: pnpm highlight:coverage
 */
import { writeFileSync } from 'node:fs'
import {
  formatCoverageMatrixMarkdown,
  GRAMMARS,
  fallbackTier,
} from '../packages/extension/src/features/highlight/grammar-registry.ts'
import { formatterCoverageMatrix, installHintFor } from '../packages/bridge/src/formatter.ts'
import { buildCapabilityMatrixMarkdown } from './capability-matrix.ts'

const coverageTarget = new URL('../docs/language-coverage.md', import.meta.url)
writeFileSync(coverageTarget, formatCoverageMatrixMarkdown(), 'utf8')
console.log('wrote docs/language-coverage.md (' + formatCoverageMatrixMarkdown().length + ' bytes)')

const matrixTarget = new URL('../docs/languages.md', import.meta.url)
const matrix = buildCapabilityMatrixMarkdown({
  grammars: GRAMMARS,
  formatterRows: formatterCoverageMatrix(),
  installHintFor,
  fallbackTier,
})
writeFileSync(matrixTarget, matrix, 'utf8')
console.log('wrote docs/languages.md (' + matrix.length + ' bytes)')
