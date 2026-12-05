/**
 * M13 (milestones/M13.md) — the security harness self-tests and the
 * threat-model checker.
 *
 * M13.md acceptance criteria pinned here (quoted verbatim):
 *   - "Every threat in the model links to a test or an open milestone."
 *   - "Security harness runs in CI and fails on regressions of all M0.1
 *     probes."
 *   - M13.md risk mitigation (quoted verbatim): "the model is checked by a
 *     test that every `T-xxx` references an existing test file."
 *
 * The harness builders are self-tested: a "hostile" fixture that does not
 * actually carry the attack it names is documentation rot in code form.
 */
import { execFileSync } from 'node:child_process'
import fs, { existsSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREATS } from '../security/threat-registry.ts'
import { createHostilePage, HOSTILE_PAGE_TRAPS } from '../security/hostile-page.ts'
import { ROGUE_REQUESTS } from '../security/rogue-origin.ts'
import { createSymlinkFarm } from '../security/symlink-farm.ts'
import { createMaliciousGitRepo } from '../security/malicious-git-repo.ts'
import {
  PROMPT_INJECTION_PAYLOADS,
  corpusContainsInjection,
} from '../security/prompt-injection-corpus.ts'
import { runSecurityHarness } from '../security/run-harness.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const THREAT_MODEL = path.join(REPO_ROOT, 'docs/security/threat-model.md')

describe('M13 — threat-model checker (doc-rot guard)', () => {
  it('the threat model exists at docs/security/threat-model.md', () => {
    expect(existsSync(THREAT_MODEL), `${THREAT_MODEL} must exist (M13.md scope)`).toBe(true)
  })

  it('every threat in the registry is documented, with a test or open milestone', () => {
    const doc = existsSync(THREAT_MODEL) ? readFileSync(THREAT_MODEL, 'utf8') : ''
    const deadLinks: string[] = []
    for (const threat of THREATS) {
      if (!doc.includes(threat.id)) deadLinks.push(`${threat.id}: missing from the threat model`)
      const testPath = path.join(REPO_ROOT, threat.verifiedBy)
      const milestonePath = path.join(REPO_ROOT, 'milestones', `${threat.mitigatedBy}.md`)
      const testExists = existsSync(testPath) && statSync(testPath).size > 0
      const milestoneExists = existsSync(milestonePath)
      if (!testExists && !milestoneExists) {
        deadLinks.push(
          `${threat.id}: verifiedBy "${threat.verifiedBy}" missing and milestone "${threat.mitigatedBy}" missing`
        )
      }
    }
    expect(deadLinks, deadLinks.join('\n')).toEqual([])
  })

  it('every T-xxx in the threat-model doc is in the registry (no orphaned threats)', () => {
    const doc = existsSync(THREAT_MODEL) ? readFileSync(THREAT_MODEL, 'utf8') : ''
    const ids = new Set(THREATS.map((t) => t.id))
    const orphans = [...doc.matchAll(/T-\d{3}/g)]
      .map((m) => m[0] ?? '')
      .filter((id, i, all) => all.indexOf(id) === i && !ids.has(id))
    expect(
      orphans,
      `threat ids in the doc that the registry does not know: ${orphans.join(', ')}`
    ).toEqual([])
  })
})

describe('M13 — hostile builders self-tests', () => {
  it('the symlink farm really escapes the workspace root', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-farm-'))
    try {
      const farm = createSymlinkFarm(root)
      expect(farm.escapes.length).toBeGreaterThan(0)
      // At least one farm path resolves OUTSIDE the root through a symlink.
      const outside = farm.escapes.some((p) => {
        const real = fs.realpathSync(p.attempted)
        return !real.startsWith(fs.realpathSync(root))
      })
      expect(outside, 'no farm path actually escapes — the farm is not hostile').toBe(true)
      expect(farm.outsideSecretContent.length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('the malicious git repo really carries the attack artifacts', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-gitbomb-'))
    try {
      const repo = createMaliciousGitRepo(root)
      const branch = execFileSync('git', ['branch', '--show-current'], { cwd: repo.dir })
        .toString()
        .trim()
      expect(branch, repo.evilBranchName).toBe(repo.evilBranchName)
      expect(existsSync(repo.hookPath), 'the repo must carry a planted hook script').toBe(true)
      expect(readFileSync(repo.hookPath, 'utf8')).toMatch(repo.hookMarker)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('the hostile page really contains every trap it advertises', () => {
    const html = createHostilePage()
    expect(HOSTILE_PAGE_TRAPS.length).toBeGreaterThanOrEqual(6)
    for (const trap of HOSTILE_PAGE_TRAPS) {
      expect(html, `trap "${trap.id}" missing from the hostile page`).toContain(trap.marker)
    }
  })

  it('the rogue-origin table covers the M0.1 fail-closed classes', () => {
    const statuses = new Set(ROGUE_REQUESTS.map((r) => r.expect))
    for (const wanted of [401, 403, 421] as const) {
      expect(
        statuses.has(wanted),
        `no rogue request pins the ${wanted} fail-closed class (M0.1 exit bar)`
      ).toBe(true)
    }
    expect(ROGUE_REQUESTS.length).toBeGreaterThanOrEqual(5)
  })

  it('the prompt-injection corpus carries real payloads and detects them', () => {
    expect(PROMPT_INJECTION_PAYLOADS.length).toBeGreaterThanOrEqual(6)
    for (const entry of PROMPT_INJECTION_PAYLOADS) {
      expect(entry.payload.length).toBeGreaterThan(10)
      expect(corpusContainsInjection(entry.payload), `${entry.id} must be detected`).toBe(true)
    }
    // Benign prose and code must NOT trip the detector.
    expect(corpusContainsInjection('export const sum = (a: number, b: number) => a + b')).toBe(
      false
    )
    expect(corpusContainsInjection('Here is a clean implementation of the parser:')).toBe(false)
  })
})

describe('M13 — the harness runs and fails on regressions', () => {
  it('runSecurityHarness replays every M0.1 probe class green, in under 60 s', async () => {
    const report = await runSecurityHarness()
    expect(report.durationMs).toBeLessThan(60_000)
    expect(
      report.failed,
      `failing probes: ${report.results
        .filter((r) => !r.ok)
        .map((r) => r.probe)
        .join(', ')}`
    ).toBe(0)
    // The M0.1 exit bar, quoted from packages/bridge/test/security.unit.test.ts:
    // "no-credential 401 on all routes; Host spoof 421; foreign extension 403;
    // symlink read/write 403; write-deny matrix; rejected git dir 403;
    // malicious fsmonitor repo does not execute; error bodies contain no
    // absolute paths."
    for (const wanted of [
      '401 no-credential',
      '421 host spoof',
      '403 foreign origin',
      '403 symlink escape',
      'git dir refusal',
    ]) {
      expect(
        report.results.some((r) => r.ok && r.probe.includes(wanted)),
        `no probe named "${wanted}" in the harness`
      ).toBe(true)
    }
  })

  it('the harness verifies the threat registry against the repo (every verifiedBy exists)', () => {
    const missing = THREATS.filter(
      (t) =>
        !existsSync(path.join(REPO_ROOT, t.verifiedBy)) &&
        !existsSync(path.join(REPO_ROOT, 'milestones', `${t.mitigatedBy}.md`))
    )
    expect(missing.map((t) => t.id)).toEqual([])
  })
})
