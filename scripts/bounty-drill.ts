/**
 * M189 CLI — the bug-bounty triage drill (`node scripts/bounty-drill.ts`).
 *
 * Runs the REAL M189 drill (packages/testkit/src/security/bounty-triage.ts)
 * — intake → severity (threat-model §6 SLAs) → dedupe (the M193 seam) →
 * SLA/disclosure stamps → closure → the M13 security-harness baseline —
 * over the rehearsal corpus and prints the deterministic report. Exit 0
 * = every leg green; 1 = any leg failed (fail-closed, the same contract
 * as `ga:gate`, `ecosystem:gate`, `intel:gate`). `--write-docs`
 * re-renders docs/releases/bounty-drill.md (docs-match pinned by
 * packages/testkit/test/security-bounty.test.ts).
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  DRILL_NOW,
  renderBountyDrillMarkdown,
  runBountyDrill,
} from '../packages/testkit/src/security/bounty-triage.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const writeDocs = process.argv.includes('--write-docs')

const drill = await runBountyDrill({ now: DRILL_NOW })
console.log(renderBountyDrillMarkdown(drill))

if (writeDocs) {
  const doc = path.join(ROOT, 'docs/releases/bounty-drill.md')
  writeFileSync(doc, renderBountyDrillMarkdown(drill))
  console.log(`\nwrote ${path.relative(ROOT, doc)}`)
}

process.exit(drill.passed ? 0 : 1)
