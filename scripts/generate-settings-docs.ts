/**
 * M4 (milestones/M4.md) — generate `docs/settings.md` from the settings
 * schema ("document each in `docs/settings.md` (generated from the schema)").
 * The docs-match-code test (test/unit/settings-schema.test.ts) compares the
 * committed file against `settingsToMarkdown()`; run this script after any
 * schema change:
 *
 *   node scripts/generate-settings-docs.ts
 */
import { writeFileSync } from 'node:fs'
import { settingsToMarkdown } from '../packages/extension/src/settings/schema.ts'

const target = new URL('../docs/settings.md', import.meta.url)
writeFileSync(target, settingsToMarkdown(), 'utf8')
console.log('wrote', target.pathname)
