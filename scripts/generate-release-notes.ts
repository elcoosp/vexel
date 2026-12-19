/**
 * M12 (milestones/M12.md) — generate `docs/releases/v0.4.0-notes.md` from
 * the changeset tree and the M0 ledger ("Generate release notes from
 * changesets and the M0 ledger"). The docs-match test
 * (packages/testkit/test/release-cut.test.ts) compares the committed file
 * against `buildReleaseNotes()`; run this script after any changeset or
 * ledger change:
 *
 *   node scripts/generate-release-notes.ts
 */
import { writeFileSync } from 'node:fs'
import { buildReleaseNotes } from '../packages/testkit/src/release-cut/release-notes.ts'

const target = new URL('../docs/releases/v0.4.0-notes.md', import.meta.url)
writeFileSync(target, buildReleaseNotes(), 'utf8')
console.log('wrote', target.pathname)
