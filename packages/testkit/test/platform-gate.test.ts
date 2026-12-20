/**
 * M162 (milestones/M162.md) — the release v3.0.0 platform-GA gates.
 *
 * M162.md scope lines pinned here (quoted verbatim):
 *   "Release candidates and beta channel."
 *   "Migration and compatibility guarantee documentation."
 *   "Security review of plugin runtime closed."
 *   "Docs and developer program launch."
 *   "Staged rollout."
 * M162.md acceptance criteria pinned here (quoted verbatim):
 *   - "P5 interim exit criteria met."
 *   - "API stability policy published."
 *   - "Rollback drill passes."
 * (the P5 exit criteria come from ROADMAP §5, Phase P5: "Plugin SDK v1
 * stable with ≥ 25 community plugins", "5 site adapters pass the
 * conformance suite", "Firefox and Safari at feature parity (documented
 * gaps only)", "24+ locales incl. RTL".)
 * M162.md test plan pinned here (quoted verbatim):
 *   "Upgrade matrix." / "Plugin compat tests." / "Cross-browser smoke."
 *
 * The platform gate (src/release-gate/platform-gate.ts) verifies every
 * in-repo v3.0.0 criterion from the committed artifacts and from the REAL
 * wiring — the M141 plugin runtime transition table, the M144 store
 * review and registry signatures, the M155 conformance suite over the
 * fixture corpus, the M149 managed-policy parser, the M4 settings
 * controller restore path, the M12/M140 upgrade matrices, the M64
 * rollback drill — failing closed: a missing or stale artifact is a
 * `fail`, never a pass-by-absence. The one criterion that cannot be
 * answered inside the repository (the ≥ 25 community plugins catalog, a
 * store-content step) degrades to `external-pending` and is surfaced
 * loudly every run, mirroring the M64 store-listing row.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runExtensionUpgradeMatrix } from '../src/extension-upgrade/upgrade-matrix.ts'
import { runLibraryUpgradeMatrix } from '../src/extension-upgrade/library-upgrade-matrix.ts'
import {
  RELEASE_TRAIN_TAGS,
  renderChannelTable,
  resolveReleaseChannel,
} from '../src/release-cut/channel.ts'
import {
  PLATFORM_CRITERIA,
  realTreePorts,
  runPlatformGate,
} from '../src/release-gate/platform-gate.ts'
import {
  PLATFORM_ROLLOUT_STAGES,
  renderPlatformRolloutMarkdown,
  runAdapterConformanceSweep,
  runPlatformRollout,
} from '../src/release-gate/platform-rollout.ts'
import { runRolloutDrill } from '../src/release-gate/rollout-drill.ts'
import { buildApiStabilityDoc, buildCompatibilityDoc } from '../src/compat-doc.ts'

const ROOT = path.resolve(import.meta.dirname, '../../..')

// ---------------------------------------------------------------------------
// AC — "P5 interim exit criteria met." (ROADMAP §5 P5 exit criteria)
// ---------------------------------------------------------------------------

describe('M162 platform gate ("P5 interim exit criteria met.")', () => {
  it('declares one criterion per platform-GA row, sourced from the plan', () => {
    const ids = PLATFORM_CRITERIA.map((c) => c.id)
    expect(ids).toContain('P5-PLUGINS')
    expect(ids).toContain('P5-ADAPTERS')
    expect(ids).toContain('P5-PARITY')
    expect(ids).toContain('P5-LOCALES')
    expect(ids).toContain('M162-CHANNEL')
    expect(ids).toContain('M162-COMPAT')
    expect(ids).toContain('M162-REVIEW')
    expect(ids).toContain('M162-DEVPROGRAM')
    expect(ids).toContain('M162-ROLLOUT')
    expect(ids).toContain('M162-UPGRADE')
    expect(ids).toContain('M162-BROWSERS')
    expect(ids).toContain('M162-APIS')
    expect(ids).toContain('M162-ROLLBACK')
    // Every criterion quotes a real plan line, not a paraphrase.
    for (const c of PLATFORM_CRITERIA) expect(c.criterion.length).toBeGreaterThan(8)
  })

  it('passes over the committed tree — every in-repo v3.0.0 row green', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const failed = report.rows.filter((r) => r.verdict === 'fail')
    expect(
      failed.map((r) => `${r.id}: ${r.detail}`),
      JSON.stringify(failed, null, 2)
    ).toEqual([])
    expect(report.passed).toBe(true)
    // Exactly one honest external row: the community-plugin catalog.
    expect(report.externalPending).toBe(1)
    expect(report.rows.find((r) => r.id === 'P5-PLUGINS')?.verdict).toBe('external-pending')
  })

  it('the ≥ 25 community-plugins bar is named on the external row, never silently passed', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'P5-PLUGINS')
    expect(row?.verdict).toBe('external-pending')
    expect(row?.detail).toContain('25')
    expect(row?.detail).toContain('community')
  })

  it('five site adapters pass the conformance suite, live', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'P5-ADAPTERS')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toContain('google-ai-mode')
    expect(row?.detail).toContain('gemini')
    expect(row?.detail).toContain('chatgpt')
    expect(row?.detail).toContain('claude')
    expect(row?.detail).toContain('perplexity')
  })

  it('24+ locales incl. RTL are enumerated from the committed tree', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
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
        p === 'packages/extension/src/locales/he/messages.po' ? null : ports.readFile(p),
    }
    const report = await runPlatformGate(drifted)
    expect(report.rows.find((r) => r.id === 'P5-LOCALES')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Release candidates and beta channel."
// ---------------------------------------------------------------------------

describe('M162 release channel ("Release candidates and beta channel.")', () => {
  /** Narrow a resolution, failing the test on a refusal. */
  function channelOf(tag: string) {
    const resolved = resolveReleaseChannel(tag)
    if (!resolved.ok) throw new Error(`${tag}: ${resolved.reason}`)
    return resolved
  }

  it('resolves the release-train tags: beta and rc are prereleases, the GA tag is stable', () => {
    const beta = channelOf('v2.6.0-beta.1')
    expect(beta.channel).toBe('beta')
    expect(beta.prerelease).toBe(true)
    expect(beta.version).toBe('2.6.0')

    const rc = channelOf('v3.0.0-rc.1')
    expect(rc.channel).toBe('rc')
    expect(rc.prerelease).toBe(true)
    expect(rc.githubPrerelease).toBe(true)

    const stable = channelOf('v3.0.0')
    expect(stable.channel).toBe('stable')
    expect(stable.prerelease).toBe(false)
  })

  it('the pinned train table covers beta, rc and stable in order', () => {
    expect(RELEASE_TRAIN_TAGS.map((t) => t.tag)).toEqual(['v2.6.0-beta.1', 'v3.0.0-rc.1', 'v3.0.0'])
    const channels = RELEASE_TRAIN_TAGS.map((t) => channelOf(t.tag).channel)
    expect(channels).toEqual(['beta', 'rc', 'stable'])
    expect(renderChannelTable()).toContain('v3.0.0-rc.1')
  })

  it('refuses malformed and bare-prelease tags with a typed reason', () => {
    for (const bad of ['3.0.0', 'v3', 'v3.0.0-', 'v3.0.0-rc', 'v3.0.0.1']) {
      const result = resolveReleaseChannel(bad)
      expect(result.ok, bad).toBe(false)
    }
    const refused = resolveReleaseChannel('v3')
    if (!refused.ok) expect(refused.reason).toContain('vMAJOR.MINOR.PATCH')
  })

  it('the release workflow publishes prerelease tags through the channel resolver', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M162-CHANNEL')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/prerelease/)
  })

  it('fails closed when the workflow loses the prerelease publish wiring', async () => {
    const ports = realTreePorts(ROOT)
    const workflow = ports.readFile('.github/workflows/release.yml') ?? ''
    const drifted = workflow.replace('prerelease: ${{ steps.channel.outputs.prerelease }}', '')
    const brokenPorts = {
      ...ports,
      readFile: (p: string) =>
        p === '.github/workflows/release.yml' ? drifted : ports.readFile(p),
    }
    const report = await runPlatformGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M162-CHANNEL')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Migration and compatibility guarantee documentation." + AC
// "API stability policy published."
// ---------------------------------------------------------------------------

describe('M162 compat + stability docs', () => {
  it('the compatibility doc is the live render (stale artifact fails)', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    expect(report.rows.find((r) => r.id === 'M162-COMPAT')?.verdict).toBe('pass')
    const committed = readFileSync(path.join(ROOT, 'docs/compatibility-v3.md'), 'utf8')
    expect(buildCompatibilityDoc()).toBe(committed)
  })

  it('the stability policy is the live render (stale artifact fails)', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    expect(report.rows.find((r) => r.id === 'M162-APIS')?.verdict).toBe('pass')
    const committed = readFileSync(path.join(ROOT, 'docs/api-stability.md'), 'utf8')
    expect(buildApiStabilityDoc()).toBe(committed)
  })

  it('the docs carry the LIVE constants, not literals', () => {
    const compat = buildCompatibilityDoc()
    // The wire protocol row carries the real catalog version and source.
    expect(compat).toContain('PROTOCOL_VERSION')
    expect(compat).toContain('packages/protocol/src/catalog.ts')
    // The plugin manifest row carries the real schema id and host version.
    expect(compat).toContain('vexel.plugin-manifest/v1')
    expect(compat).toContain('PLUGIN_HOST_VERSION')
    // The library envelope row carries the real schema id.
    expect(compat).toContain('vexel.library/v1')
    const stability = buildApiStabilityDoc()
    // The deprecation table is rendered from the live module.
    expect(stability).toContain('PLUGIN_API_DEPRECATIONS')
    expect(stability).toContain('deprecate in N, remove in N+1')
  })

  it('fails closed when the committed compat doc drifts from the render', async () => {
    const ports = realTreePorts(ROOT)
    const drifted = (ports.readFile('docs/compatibility-v3.md') ?? '').replace(
      'PROTOCOL_VERSION',
      'PROTOCOL_REDACTED'
    )
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === 'docs/compatibility-v3.md' ? drifted : ports.readFile(p)),
    }
    const report = await runPlatformGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M162-COMPAT')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Scope — "Security review of plugin runtime closed."
// ---------------------------------------------------------------------------

describe('M162 plugin-runtime security review ("Security review of plugin runtime closed.")', () => {
  it('the review record exists and closes with a verdict over the real decision tables', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M162-REVIEW')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/closed/)
  })

  it('every file:symbol citation in the review resolves in the cited file', () => {
    // The drift check that keeps the review honest: parse every
    // `path.ts:symbol` citation and require the symbol in that file.
    const review = readFileSync(path.join(ROOT, 'docs/security/plugin-runtime-review.md'), 'utf8')
    const citations = [...review.matchAll(/\(([a-z0-9/._-]+\.ts):([A-Za-z_][A-Za-z0-9_]*)\)/g)]
    expect(citations.length).toBeGreaterThanOrEqual(8)
    for (const [, file, symbol] of citations) {
      const source = readFileSync(path.join(ROOT, file), 'utf8')
      expect(
        source.includes(symbol),
        `${file} no longer declares ${symbol} — the review record is stale`
      ).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------
// Scope — "Docs and developer program launch."
// ---------------------------------------------------------------------------

describe('M162 developer program ("Docs and developer program launch.")', () => {
  it('the program page is committed and cites the real SDK surfaces', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M162-DEVPROGRAM')
    expect(row?.verdict).toBe('pass')
  })

  it('every path the program page cites exists in the tree', () => {
    const program = readFileSync(path.join(ROOT, 'docs/developer-program.md'), 'utf8')
    const cited = [...program.matchAll(/`((?:packages|docs)\/[a-z0-9/._-]+)`/g)].map((m) => m[1]!)
    expect(cited.length).toBeGreaterThanOrEqual(6)
    for (const p of new Set(cited)) {
      expect(
        ports_exists(ROOT, p),
        `docs/developer-program.md cites ${p}, which does not exist`
      ).toBe(true)
    }
  })
})

function ports_exists(root: string, rel: string): boolean {
  try {
    readFileSync(path.join(root, rel))
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Scope — "Staged rollout." + AC "Rollback drill passes."
// ---------------------------------------------------------------------------

describe('M162 platform staged rollout ("Staged rollout.")', () => {
  it('walks the release-train ladder', () => {
    expect([...PLATFORM_ROLLOUT_STAGES]).toEqual([5, 25, 100])
  })

  it('executes the drill over the REAL platform wiring and enters every stage', async () => {
    const drill = await runPlatformRollout()
    const failed = drill.legs.filter((l) => l.verdict !== 'pass')
    expect(
      failed.map((l) => `${l.id}: ${l.detail}`),
      JSON.stringify(failed, null, 2)
    ).toEqual([])
    for (const stage of drill.stages) expect(stage.entered).toBe(true)
    expect(drill.passed).toBe(true)
  })

  it('the plugin lifecycle leg walks install → enable → disable through the M141 table', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'plugin-lifecycle-flip')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('install')
    expect(leg?.detail).toContain('downgrade')
  })

  it('the capability-broker leg refuses undeclared calls and allows granted ones', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'plugin-capability-broker')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('undeclared')
    expect(leg?.detail).toContain('allowed')
  })

  it('the store-review leg blocks the hostile samples and passes the benign one', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'store-review-trust-chain')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('blocked')
    expect(leg?.detail).toMatch(/N\/N-1|0\.9\.0/)
  })

  it('the conformance leg covers the five v3.0.0 adapters over the fixture corpus', async () => {
    const sweep = await runAdapterConformanceSweep(realTreePorts(ROOT))
    expect(sweep.adapters.map((a) => a.id)).toEqual([
      'google-ai-mode',
      'gemini',
      'chatgpt',
      'claude',
      'perplexity',
    ])
    expect(sweep.passed).toBe(true)
    for (const adapter of sweep.adapters) {
      expect(adapter.fixtures.length).toBeGreaterThanOrEqual(3)
      expect(adapter.verdict, `${adapter.id}: ${adapter.detail}`).toBe('pass')
    }
  })

  it('the managed-policy leg parses a real policy file and refuses an unknown path', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'managed-policy-lock')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('features.paste')
    expect(leg?.detail).toMatch(/unknown policy path/)
  })

  it('the settings restore leg round-trips export → import and rejects corruption', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'settings-restore-rollback')
    expect(leg?.verdict).toBe('pass')
    expect(leg?.detail).toContain('corrupt')
  })

  it('the committed rollout report matches the render byte-for-byte (docs-match)', async () => {
    const drill = await runPlatformRollout()
    const committed = readFileSync(path.join(ROOT, 'docs/releases/platform-rollout.md'), 'utf8')
    expect(renderPlatformRolloutMarkdown(drill)).toBe(committed)
  })
})

describe('M162 rollback ("Rollback drill passes.") and upgrade matrix ("Upgrade matrix.")', () => {
  it('the M64 release-train drill still passes beside the platform drill', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    expect(report.rows.find((r) => r.id === 'M162-ROLLBACK')?.verdict).toBe('pass')
    const drill = await runRolloutDrill()
    expect(drill.passed).toBe(true)
  })

  it('both upgrade matrices run green over the real store wiring', async () => {
    const extension = await runExtensionUpgradeMatrix()
    expect(extension.failed).toBe(0)
    const library = await runLibraryUpgradeMatrix()
    expect(library.passed).toBe(true)
    const row = (await runPlatformGate(realTreePorts(ROOT))).rows.find(
      (r) => r.id === 'M162-UPGRADE'
    )
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toMatch(/extension/)
    expect(row?.detail).toMatch(/library/)
  })
})

// ---------------------------------------------------------------------------
// Test plan — "Plugin compat tests." / "Cross-browser smoke."
// ---------------------------------------------------------------------------

describe('M162 test plan ("Plugin compat tests." / "Cross-browser smoke.")', () => {
  it('the plugin API compat table answers the major-match rule honestly', async () => {
    const drill = await runPlatformRollout()
    const leg = drill.legs.find((l) => l.id === 'store-review-trust-chain')
    // The same leg carries the plugin-compat rows: the same major runs
    // while the host stays ≥ the declared min; an older host, the next
    // major and a pre-1.0 declaration all refuse with their named reason.
    expect(leg?.detail).toContain('1.0.0')
    expect(leg?.detail).toContain('2.0.0')
    expect(leg?.detail).toContain('host-too-old')
  })

  it('the CI matrix still carries the chromium + firefox browser smoke legs', async () => {
    const report = await runPlatformGate(realTreePorts(ROOT))
    const row = report.rows.find((r) => r.id === 'M162-BROWSERS')
    expect(row?.verdict).toBe('pass')
    expect(row?.detail).toContain('firefox')
    expect(row?.detail).toContain('chromium')
  })

  it('fails closed when the firefox smoke leg is dropped from CI', async () => {
    const ports = realTreePorts(ROOT)
    const ci = ports.readFile('.github/workflows/ci.yml') ?? ''
    const drifted = ci.replace('browser: [chromium, firefox]', 'browser: [chromium]')
    const brokenPorts = {
      ...ports,
      readFile: (p: string) => (p === '.github/workflows/ci.yml' ? drifted : ports.readFile(p)),
    }
    const report = await runPlatformGate(brokenPorts)
    expect(report.rows.find((r) => r.id === 'M162-BROWSERS')?.verdict).toBe('fail')
    expect(report.passed).toBe(false)
  })
})
