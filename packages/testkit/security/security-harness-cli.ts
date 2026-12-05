/**
 * M13 (milestones/M13.md) — the security harness CLI.
 *
 * M13.md scope line pinned here (quoted verbatim):
 *   "Add a CI job running the harness on every PR (< 60 s)."
 *
 * Runs `runSecurityHarness()` (the M0.1 probe replay) and the threat
 * registry integrity check, prints the report and exits 1 on ANY failure.
 * Wired into CI as the `security-harness` job (`pnpm security`) and self-
 * tested by `packages/testkit/test/security-harness.test.ts`.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { THREATS } from './threat-registry.ts'
import { runSecurityHarness } from './run-harness.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

let failures = 0

// 1. Threat registry ↔ repo integrity (the doc-rot guard's other half).
const docPath = path.join(REPO_ROOT, 'docs/security/threat-model.md')
if (!existsSync(docPath)) {
  console.error('[security] docs/security/threat-model.md is missing')
  failures++
} else {
  const doc = readFileSync(docPath, 'utf8')
  const docIds = new Set([...doc.matchAll(/T-\d{3}/g)].map((m) => m[0] ?? ''))
  for (const threat of THREATS) {
    const testOk =
      existsSync(path.join(REPO_ROOT, threat.verifiedBy)) ||
      existsSync(path.join(REPO_ROOT, 'milestones', `${threat.mitigatedBy}.md`))
    const docOk = docIds.has(threat.id)
    if (!testOk) {
      console.error(
        `[security] ${threat.id}: verifiedBy "${threat.verifiedBy}" and milestone "${threat.mitigatedBy}" both missing`
      )
      failures++
    }
    if (!docOk) {
      console.error(`[security] ${threat.id}: not documented in docs/security/threat-model.md`)
      failures++
    }
  }
  for (const id of docIds) {
    if (!THREATS.some((t) => t.id === id)) {
      console.error(
        `[security] ${id}: in the threat model but not in the registry (packages/testkit/security/threat-registry.ts)`
      )
      failures++
    }
  }
}

// 2. The probe replay.
const report = await runSecurityHarness()
console.log(
  `[security] harness: ${report.passed} passed, ${report.failed} failed in ${report.durationMs} ms (budget 60000)`
)
for (const r of report.results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.probe}${r.ok ? '' : ` — ${r.detail}`}`)
}
if (report.failed > 0) failures += report.failed
if (report.durationMs > 60_000) {
  console.error('[security] harness exceeded the 60 s CI budget')
  failures++
}

if (failures > 0) {
  console.error(`[security] ${failures} failure(s) — the harness fails closed`)
  process.exit(1)
}
console.log('[security] harness green')
