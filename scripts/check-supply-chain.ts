/**
 * M22 (milestones/M22.md) — the supply-chain gate.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "CI fails on unpinned action or high-severity advisory."
 *
 * Three checks, fail-closed, one exit code:
 * 1. Workflow action pinning — every third-party `uses:` is a 40-hex commit
 *    SHA (the workflow-pin self-test fixture lives with the unit tests).
 * 2. Dependency audit — `pnpm audit --prod --json` must contain no high or
 *    critical advisory (skipped offline via --skip-network).
 * 3. License allowlist — every prod license must be an allowlisted SPDX id
 *    (unknown licenses fail; see docs/dependency-policy.md).
 *
 * Run: pnpm supply:check [--skip-network]
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { checkWorkflowPinning } from '../packages/testkit/src/supply-chain/workflow-pin.ts'
import { auditVerdict, parsePnpmAuditJson } from '../packages/testkit/src/supply-chain/audit.ts'
import {
  DEFAULT_LICENSE_ALLOWLIST,
  licenseVerdict,
  type LicenseEntry,
} from '../packages/testkit/src/supply-chain/licenses.ts'

interface PnpmLicenseRow {
  name: string
  versions?: string[]
  repository?: string
}

const ROOT = process.cwd()
const SKIP_NETWORK = process.argv.includes('--skip-network')

let failures = 0

// 1. Workflow action pinning.
const workflowDir = path.join(ROOT, '.github/workflows')
const workflows = fs
  .readdirSync(workflowDir)
  .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  .map((f) => ({
    path: '.github/workflows/' + f,
    content: fs.readFileSync(path.join(workflowDir, f), 'utf8'),
  }))
const pinViolations = checkWorkflowPinning(workflows)
if (pinViolations.length === 0) {
  console.log(
    `✓ workflow pinning: ${workflows.length} workflow file(s), all actions pinned to 40-hex SHAs`
  )
} else {
  failures++
  console.error(`✗ workflow pinning: ${pinViolations.length} unpinned action(s)`)
  for (const v of pinViolations) {
    console.error(`   ${v.workflow}:${v.line} ${v.action}@${v.ref} — ${v.reason}`)
  }
}

// 2. Dependency audit (high/critical fail the gate).
if (SKIP_NETWORK) {
  console.log('⏭  dependency audit: skipped (--skip-network)')
} else {
  try {
    const report = execFileSync('pnpm', ['audit', '--prod', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180000,
    })
    const advisories = parsePnpmAuditJson(report)
    const verdict = auditVerdict(advisories, { failOn: ['high', 'critical'] })
    if (verdict.ok) {
      console.log(
        `✓ dependency audit: ${advisories.length} advisory/advisories below the high threshold`
      )
    } else {
      failures++
      console.error(
        `✗ dependency audit: ${verdict.failing.length} high/critical advisory/advisories`
      )
      for (const a of verdict.failing) {
        console.error(`   ${a.module} (${a.severity}) ${a.title} ${a.url ?? ''}`)
      }
    }
  } catch (err: unknown) {
    // A failed audit run is itself a failure: a gate that cannot see the
    // registry must not wave the build through.
    failures++
    console.error(
      '✗ dependency audit: the audit run failed closed —',
      err instanceof Error ? err.message.split('\n')[0] : String(err)
    )
  }
}

// 3. License allowlist (SPDX).
if (SKIP_NETWORK) {
  console.log('⏭  license allowlist: skipped (--skip-network)')
} else {
  try {
    const raw = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180000,
    })
    const byLicense = JSON.parse(raw) as Record<string, PnpmLicenseRow[]>
    const entries: LicenseEntry[] = []
    for (const [license, pkgs] of Object.entries(byLicense)) {
      for (const pkg of pkgs) {
        for (const version of pkg.versions ?? []) {
          entries.push({ name: pkg.name, version, license, repository: pkg.repository })
        }
      }
    }
    const verdict = licenseVerdict(entries, DEFAULT_LICENSE_ALLOWLIST)
    if (verdict.ok) {
      console.log(`✓ license allowlist: ${entries.length} prod package(s) on the SPDX allowlist`)
    } else {
      failures++
      console.error(`✗ license allowlist: ${verdict.offenders.length} offender(s)`)
      for (const o of verdict.offenders) {
        console.error(`   ${o.name}@${o.version}: ${o.license ?? 'unknown'} — ${o.reason}`)
      }
    }
  } catch (err: unknown) {
    failures++
    console.error(
      '✗ license allowlist: the licenses run failed closed —',
      err instanceof Error ? err.message.split('\n')[0] : String(err)
    )
  }
}

if (failures > 0) {
  console.error(`supply:check: ${failures} gate(s) failed`)
  process.exit(1)
}
console.log('supply:check: all gates green')
