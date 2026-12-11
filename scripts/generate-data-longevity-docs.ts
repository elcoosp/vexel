/**
 * M197 (milestones/M197.md) — generate `docs/data-longevity.md` from the
 * SECTION_SCHEMAS registry ("Complete export … in documented formats").
 * The docs-match-code test (packages/core/test/data-portability.test.ts)
 * compares the committed file against renderDataLongevityMarkdown(); run
 * this script after any registry change:
 *
 *   node scripts/generate-data-longevity-docs.ts
 */
import { writeFileSync } from 'node:fs'
import { renderDataLongevityMarkdown } from '../packages/core/src/data-portability.ts'

const target = new URL('../docs/data-longevity.md', import.meta.url)
writeFileSync(target, renderDataLongevityMarkdown(), 'utf8')
console.log('wrote', target.pathname)
