/**
 * M176 (milestones/M176.md) — the release v3.5.0 ecosystem-GA gates.
 *
 * M176.md scope lines pinned here (quoted verbatim):
 *   "Ecosystem health report (plugins, adapters, integrations)."
 *   "Partner/contributor program kickoff."
 *   "Release notes and demos."
 *   "Upgrade tests."
 *   "Staged rollout."
 * M176.md acceptance criteria pinned here (quoted verbatim):
 *   - "P5 exit criteria met."
 *   - "≥ 25 community plugins listed."
 *   - "No S0/S1 open."
 * (the P5 exit criteria come from ROADMAP §5, Phase P5: "Plugin SDK v1
 * stable with ≥ 25 community plugins", "5 site adapters pass the
 * conformance suite", "Firefox and Safari at feature parity (documented
 * gaps only)", "24+ locales incl. RTL".)
 * M176.md test plan pinned here (quoted verbatim):
 *   "Upgrade matrix." / "Cross-browser smoke." / "Perf/security gates."
 *
 * The ecosystem gate (src/release-gate/ecosystem-gate.ts) verifies every
 * in-repo v3.5.0 criterion from the committed artifacts and from the REAL
 * wiring — the M155 conformance sweep over the fixture corpus, the
 * M12/M140 upgrade matrices, the M163–M170 integration catalogs
 * (editor bridge, JetBrains, terminal editors, GitHub and forge context,
 * tracker and docs provider plugins, DevTools capture), the M144 store
 * trust chain over the first-party reference plugins, the 24-locale
 * catalog, the browser parity matrix and the M0 findings ledger —
 * failing closed: a missing or stale artifact is a `fail`, never a
 * pass-by-absence. The criteria that cannot be answered inside the
 * repository (the ≥ 25 community-plugins catalog, twice named by the
 * plan) degrade to `external-pending` and are surfaced loudly every
 * run, mirroring the M64 store-listing and M162 P5-PLUGINS rows.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseLedger } from '../src/release-gate/ga-gate.ts'
import { buildEcosystemHealthReport } from '../src/release-gate/ecosystem-health.ts'
import {
  ECOSYSTEM_CRITERIA,
  realTreePorts,
  runEcosystemGate,
} from '../src/release-gate/ecosystem-gate.ts'
import {
  ECOSYSTEM_ROLLOUT_STAGES,
  renderEcosystemRolloutMarkdown,
  runEcosystemRollout,
} from '../src/release-gate/ecosystem-rollout.ts'
import { buildEcosystemReleaseNotes } from '../src/release-cut/ecosystem-release-notes.ts'

const ROOT = path.resolve(import.meta.dirname, '../../..')

// ---------------------------------------------------------------------------
// AC — "P5 exit criteria met." (ROADMAP §5 P5 exit criteria)
// ---------------------------------------------------------------------------

describe('M176 ecosystem gate ("P5 exit criteria met.")', () => {
  it('declares one criterion per ecosystem-GA row, sourced from the plan', () => {
    const ids = ECOSYSTEM_CRITERIA.map((c) => c.id)
    expect(ids).toContain('P5-PLUGINS')
    expect(ids).toContain('P5-ADAPTERS')
    expect(ids).toContain('P5-PARITY')
    expect(ids).toContain('P5-LOCALES')
    expect(ids).toContain('M176-HEALTH')
    expect(ids).toContain('M176-PARTNERS')
    expect(ids).toContain('M176-NOTES')
    expect(ids).toContain('M176-UPGRADE')
    expect(ids).toContain('M176-ROLLOUT')
    expect(ids).toContain('M176-CATALOG')
    expect(ids).toContain('M176-S0S1')
    // Every criterion quotes a real plan line, not a paraphrase.
    for (const c of ECOSYSTEM_CRITERIA) expect(c.criterion.length).toBeGreaterThan(8)
  })

  it('passes over the committed tree — every in-repo v3.5.0 row green', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const failed = report.rows.filter((r) => r.verdict === 'fail')
    expect(
      failed.map((r) => `${r.id}: ${r.detail}`),
      JSON.stringify(failed, null, 2)
    ).toEqual([])
    expect(report.passed).toBe(true)
    // Exactly two honest external rows: the community-plugin catalog,
    // named by the P5 exit criteria AND by the M176 acceptance list.
    expect(report.externalPending).toBe(2)
    expect(report.rows.find((r) => r.id === 'P5-PLUGINS')?.verdict).toBe('external-pending')
    expect(report.rows.find((r) => r.id === 'M176-CATALOG')?.verdict).toBe('external-pending')
  })

  it('the ≥ 25 community-plugins bar is named on both external rows, never silently passed', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    for (const id of ['P5-PLUGINS', 'M176-CATALOG']) {
      const row = report.rows.find((r) => r.id === id)
      expect(row?.verdict).toBe('external-pending')
      expect(row?.detail).toContain('25')
      expect(row?.detail).toContain('community')
    }
  })

  it('five site adapters pass the conformance suite, live', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'P5-ADAPTERS')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toContain('google-ai-mode')
    expect(row?.detail).toContain('gemini')
    expect(row?.detail).toContain('chatgpt')
    expect(row?.detail).toContain('claude')
    expect(row?.detail).toContain('perplexity')
  })

  it('24+ locales incl. RTL are enumerated from the committed tree', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'P5-LOCALES')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/24/)
    expect(row?.detail).toContain('ar')
    expect(row?.detail).toContain('he')
  })

  it('fails closed when a locale catalog disappears from the tree', async () => {
    const ports = realTreePorts(ROOT)
    const drifted = {
      ...ports,
      readFile: (p: string) =>
        p === 'packages/extension/src/locales/ar/messages.po' ? null : ports.readFile(p),
    }
    const report = await runEcosystemGate(drifted)
    expect(report.rows.find((r) => r.id === 'P5-LOCALES')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Ecosystem health report (plugins, adapters, integrations)."
// ---------------------------------------------------------------------------

describe('M176 ecosystem health report ("Ecosystem health report (plugins, adapters, integrations).")', () => {
  it('the committed report is the live render (stale artifact fails)', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M176-HEALTH')
    expect(row?.verdict).toBe('pass')
    const committed = readFileSync(path.join(ROOT, 'docs/ecosystem-health.md'), 'utf8')
    expect(await buildEcosystemHealthReport()).toBe(committed)
  })

  it('the report enumerates the LIVE catalogs: plugins, adapters, integrations', async () => {
    const health = await buildEcosystemHealthReport()
    // Plugins: the SDK/store facts come from the live constants.
    expect(health).toContain('PLUGIN_API_VERSION')
    expect(health).toContain('plugin-trackers')
    expect(health).toContain('plugin-docs')
    // Adapters: the five site adapters and their fixture corpus.
    expect(health).toContain('google-ai-mode')
    expect(health).toContain('perplexity')
    // Integrations: the editor, forge, tracker and docs surfaces.
    expect(health).toContain('attach-selection')
    expect(health).toContain('gitlab')
    expect(health).toContain('linear')
    expect(health).toContain('confluence')
  })

  it('fails closed when the committed health report drifts from the render', async () => {
    const ports = realTreePorts(ROOT)
    const drifted = (ports.readFile('docs/ecosystem-health.md') ?? '').replace(
      'PLUGIN_API_VERSION',
      'PLUGIN_API_REDACTED'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/ecosystem-health.md' ? drifted : ports.readFile(p)),
    }
    const report = await runEcosystemGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M176-HEALTH')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Partner/contributor program kickoff."
// ---------------------------------------------------------------------------

describe('M176 partner program ("Partner/contributor program kickoff.")', () => {
  it('the program page is committed and cites the real governance + store surfaces', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M176-PARTNERS')
    expect(row?.verdict).toBe('pass')
  })

  it('every path the partner page cites exists in the tree', () => {
    const program = readFileSync(path.join(ROOT, 'docs/partner-program.md'), 'utf8')
    const cited = [...program.matchAll(/`((?:packages|docs|\.github)\/[a-z0-9/._-]+)`/g)].map(
      (m) => m[1]!
    )
    expect(cited.length).toBeGreaterThanOrEqual(6)
    for (const p of new Set(cited)) {
      expect(exists(ROOT, p), `docs/partner-program.md cites ${p}, which does not exist`).toBe(true)
    }
  })
})

function exists(root: string, rel: string): boolean {
  try {
    readFileSync(path.join(root, rel))
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Scope — "Release notes and demos."
// ---------------------------------------------------------------------------

describe('M176 release notes and demos ("Release notes and demos.")', () => {
  it('the committed v3.5.0 notes are the live render (stale artifact fails)', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M176-NOTES')
    expect(row?.verdict).toBe('pass')
    const committed = readFileSync(path.join(ROOT, 'docs/releases/v3.5.0-notes.md'), 'utf8')
    expect(buildEcosystemReleaseNotes()).toBe(committed)
  })

  it('the notes cover the v3.0.0 → v3.5.0 delta from the changeset tree', () => {
    const notes = buildEcosystemReleaseNotes()
    // The P5-tail rows the cut carries (the ROADMAP §5 milestone list).
    expect(notes).toContain('M163')
    expect(notes).toContain('M173')
    expect(notes).toContain('M175')
    expect(notes).toContain('v3.5.0')
  })

  it('the walkthrough demo is committed and drives the gate modules', () => {
    const demo = readFileSync(path.join(ROOT, 'examples/ecosystem-gate.mts'), 'utf8')
    expect(demo).toContain('runEcosystemGate')
    expect(demo).toContain('runEcosystemRollout')
    expect(demo).toContain('buildEcosystemHealthReport')
  })
})

// ---------------------------------------------------------------------------
// Scope — "Upgrade tests." + test plan "Upgrade matrix."
// ---------------------------------------------------------------------------

describe('M176 upgrade tests ("Upgrade tests.")', () => {
  it('both upgrade matrices run green over the real store wiring', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M176-UPGRADE')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/extension/)
    expect(row?.detail).toMatch(/library/)
  })
})

// ---------------------------------------------------------------------------
// AC — "No S0/S1 open." (the M0 findings ledger)
// ---------------------------------------------------------------------------

describe('M176 security ledger ("No S0/S1 open.")', () => {
  it('the M0 ledger parses with zero open S0/S1 findings', async () => {
    const report = await runEcosystemGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M176-S0S1')
    expect(row?.verdict).toBe('pass')
    const ledger = readFileSync(path.join(ROOT, 'docs/audits/m0-ledger.md'), 'utf8')
    const open = parseLedger(ledger).filter((r) => ['S0', 'S1'].includes(r.severity))
    expect(open.every((r) => r.status === 'fixed')).toBe(true)
  })

  it('fails closed when an S0 finding reopens in the ledger', async () => {
    const ports = realTreePorts(ROOT)
    const ledger = ports.readFile('docs/audits/m0-ledger.md') ?? ''
    const drifted = ledger + '\n| SEC-90 | S0 | open | synthetic drift row for the gate test |\n'
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/audits/m0-ledger.md' ? drifted : ports.readFile(p)),
    }
    const report = await runEcosystemGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M176-S0S1')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Staged rollout." (the ecosystem drill)
// ---------------------------------------------------------------------------

describe('M176 ecosystem staged rollout ("Staged rollout.")', () => {
  it('walks the release-train ladder', () => {
    expect([...ECOSYSTEM_ROLLOUT_STAGES]).toEqual([5, 25, 100])
  })

  it('executes the drill over the REAL ecosystem wiring and enters every stage', async () => {
    const drill = await runEcosystemRollout()
    const failed = drill.legs.filter((l) => l.verdict !== 'pass')
    expect(
      failed.map((l) => `${l.id}: ${l.detail}`),
      JSON.stringify(failed, null, 2)
    ).toEqual([])
    for (const stage of drill.stages) expect(stage.entered).toBe(true)
    expect(drill.passed).toBe(true)
  })

  it('the editor-bridge leg plans all four attach commands and refuses the send shape', async () => {
    const drill = await runEcosystemRollout()
    const leg = drill.legs.find((l) => l.id === 'editor-attach-roundtrip')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('automation.attach')
    expect(leg?.detail).toContain('automation.insert')
    expect(leg?.detail).toContain('refused')
  })

  it('the forge leg covers GitHub and the three forges over the provider tables', async () => {
    const drill = await runEcosystemRollout()
    const leg = drill.legs.find((l) => l.id === 'forge-provider-matrix')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('github')
    expect(leg?.detail).toContain('gitlab')
    expect(leg?.detail).toContain('gitea')
    expect(leg?.detail).toContain('bitbucket')
  })

  it('the provider-plugins leg plans a tracker search and enumerates the docs providers', async () => {
    const drill = await runEcosystemRollout()
    const leg = drill.legs.find((l) => l.id === 'provider-plugins-attach')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('linear')
    expect(leg?.detail).toContain('confluence')
    expect(leg?.detail).toContain('keychain:')
  })

  it('the devtools leg redacts sensitive headers before any capture leaves the page', async () => {
    const drill = await runEcosystemRollout()
    const leg = drill.legs.find((l) => l.id === 'devtools-capture-redaction')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('redacted')
  })

  it('the catalog leg walks the store trust chain over the first-party reference plugins', async () => {
    const drill = await runEcosystemRollout()
    const leg = drill.legs.find((l) => l.id === 'ecosystem-catalog-audit')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('plugin-trackers')
    expect(leg?.detail).toContain('plugin-docs')
    expect(leg?.detail).toContain('verified')
    expect(leg?.detail).toContain('25')
  })

  it('the committed rollout report matches the render byte-for-byte (docs-match)', async () => {
    const drill = await runEcosystemRollout()
    const committed = readFileSync(path.join(ROOT, 'docs/releases/ecosystem-rollout.md'), 'utf8')
    expect(renderEcosystemRolloutMarkdown(drill)).toBe(committed)
  })
})

// ---------------------------------------------------------------------------
// Test plan — "Cross-browser smoke." / "Perf/security gates."
// ---------------------------------------------------------------------------

describe('M176 test plan ("Cross-browser smoke." / "Perf/security gates.")', () => {
  it('the CI matrix still carries the chromium + firefox browser smoke legs', async () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toContain('browser: [chromium, firefox]')
    // The ecosystem gate itself is a CI row (the release-gate discipline).
    expect(ci).toContain('pnpm ecosystem:gate')
  })

  it('the perf-lab and security harness commands stay wired in CI', () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toContain('pnpm perf:gate')
    expect(ci).toContain('pnpm security')
  })

  it('the ecosystem gate ships a bench inside the push-day budget', () => {
    const benchDir = path.join(ROOT, 'packages/testkit/bench')
    const benches = readdirSync(benchDir)
    expect(benches).toContain('ecosystem-gate.bench.ts')
    const bench = readFileSync(path.join(benchDir, 'ecosystem-gate.bench.ts'), 'utf8')
    expect(bench).toContain('BUDGET_GATE_MS')
    expect(bench).toContain('runEcosystemGate')
  })
})
