/**
 * M52 (milestones/M52.md) — generate docs/language-coverage.md from the
 * grammar registry ("Language coverage matrix generated from grammar
 * registry"). The bytes are pinned by
 * packages/extension/test/unit/highlight-coverage-doc.test.ts
 * (docs-match-code) — run this script whenever the registry changes.
 *
 * Run: pnpm highlight:coverage
 */
import { writeFileSync } from 'node:fs'
import { formatCoverageMatrixMarkdown } from '../packages/extension/src/features/highlight/grammar-registry.ts'

const target = new URL('../docs/language-coverage.md', import.meta.url)
writeFileSync(target, formatCoverageMatrixMarkdown(), 'utf8')
console.log('wrote docs/language-coverage.md (' + formatCoverageMatrixMarkdown().length + ' bytes)')
