/**
 * M28 (milestones/M28.md) — CI link-check gate ("link checker" in the
 * required-checks list). Offline and deterministic; exits 1 with a report
 * on any broken relative link. Run: pnpm check:links
 */
import { checkRelativeLinks } from '../packages/testkit/src/check-links.ts'

const root = process.cwd()
const violations = checkRelativeLinks(root)

if (violations.length === 0) {
  console.log(
    '✓ link check: all relative Markdown links resolve (offline, docs+milestones+examples)'
  )
} else {
  console.error(`✗ link check: ${String(violations.length)} broken relative link(s)`)
  for (const v of violations) {
    console.error(`  - ${v.file} → ${v.link} (${v.reason})`)
  }
  process.exit(1)
}
