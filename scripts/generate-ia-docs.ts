/**
 * M183 (milestones/M183.md) — generate `docs/ia.md` from the IA registry
 * ("IA proposal" as a docs-match artifact, the M4 settings.md discipline).
 * The docs-match test in packages/extension/test/unit/ia-registry.test.ts
 * compares the committed file against `iaToMarkdown()`; run this script
 * after any registry change:
 *
 *   node scripts/generate-ia-docs.ts
 */
import { writeFileSync } from 'node:fs'
import { iaToMarkdown } from '../packages/extension/src/ia/registry.ts'

const target = new URL('../docs/ia.md', import.meta.url)
writeFileSync(target, iaToMarkdown(), 'utf8')
console.log('wrote', target.pathname)
