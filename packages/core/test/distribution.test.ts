/**
 * M68 — Distribution: Homebrew, winget, Scoop, apt/rpm, signed installers
 * (pure half).
 *
 * milestones/M68.md scope, quoted verbatim:
 *   - "macOS: universal binary, Developer ID signing, notarization,
 *     Homebrew cask."
 *   - "Windows: Authenticode-signed MSI/MSIX, winget manifest, Scoop
 *     bucket."
 *   - "Linux: .deb/.rpm, AUR, tarball with install script verifying
 *     checksum."
 *   - "npm shim `@vexel/companion` that downloads the verified binary
 *     (no postinstall scripts that execute remote code)."
 *   - "Release pipeline produces SBOM/provenance for every artifact."
 *   - "Install docs with verification commands."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "All artifacts signed and verifiable." — the release plan REQUIRES
 *     a signature row per artifact (fail-closed refusal naming the
 *     missing one); dev builds carry the honest unsigned label (the
 *     milestone's own mitigation: "unsigned dev builds clearly
 *     labeled"), and every install path (script, npm shim) verifies the
 *     sha256 digest BEFORE it installs — a mismatch refuses.
 *   - "No installer requires admin rights." — the tarball install
 *     script defaults to `$HOME/.local`, never sudo; winget declares
 *     Scope: user, scoop installs into the user bucket; the npm shim is
 *     an ordinary user-level package. The structural pin: no generated
 *     installer invokes sudo/admin elevation.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DIST_TARGETS,
  DIST_UNSIGNED_NOTICE,
  buildDebControl,
  buildDistProvenance,
  buildDistSbom,
  buildHomebrewCask,
  buildInstallScript,
  buildNpmShimFiles,
  buildPkgbuild,
  buildRpmSpec,
  buildScoopManifest,
  buildWingetManifest,
  planCompanionDist,
  renderChecksumsFile,
  renderDistChannelRows,
  validateDistPlan,
} from '../src/distribution.ts'

const VERSION = '1.2.3'
const COMMIT = 'a'.repeat(40)

const sha = (n: number): string => (String(n).padEnd(4, '0') + '0'.repeat(60)).slice(0, 64)
/** The digest the fixture assigns to one target id (row order = DIST_TARGETS). */
const digestOf = (targetId: string): string => {
  const index = DIST_TARGETS.findIndex((t) => t.id === targetId)
  if (index < 0) throw new Error('unknown fixture target ' + targetId)
  return sha(index + 1)
}

type FixtureArtifact = {
  target: string
  fileName: string
  bytes: number
  sha256: string
  signature?: { keyId: string; value: string }
}

/** One artifact row per target with distinct deterministic digests. */
function artifactRows(mode: 'dev' | 'release'): FixtureArtifact[] {
  return DIST_TARGETS.map((t, i) => ({
    target: t.id,
    fileName: t.fileName,
    bytes: 40_000_000 + i * 1_000,
    sha256: sha(i + 1),
    ...(mode === 'release'
      ? { signature: { keyId: 'dist-2026', value: 'c'.repeat(86) + '==' } }
      : {}),
  }))
}

const RELEASE_PLAN = () =>
  planCompanionDist({
    version: VERSION,
    mode: 'release',
    artifacts: artifactRows('release'),
    gitCommit: COMMIT,
    releasedAt: '2026-12-15T00:00:00.000Z',
  })

// ---------------------------------------------------------------------------
// "All artifacts signed and verifiable." — the plan gate
// ---------------------------------------------------------------------------

describe('planCompanionDist — the release plan', () => {
  it('plans a full release: every target covered, signatures required, checksums verified', () => {
    const plan = RELEASE_PLAN()
    expect(plan.version).toBe(VERSION)
    expect(plan.mode).toBe('release')
    expect(plan.artifacts).toHaveLength(DIST_TARGETS.length)
    for (const row of plan.artifacts) expect(row.signature?.keyId).toBe('dist-2026')
    // The checksums file carries one verified line per artifact.
    const lines = renderChecksumsFile(plan.artifacts).trim().split('\n')
    expect(lines).toHaveLength(DIST_TARGETS.length)
    expect(lines[0]).toBe(digestOf('darwin-arm64') + '  vexel-companion-darwin-arm64')
    // The macOS universal binary is derived from the two darwin rows
    // (the release pipeline's lipo step merges them).
    expect(plan.universalDarwin.inputs).toEqual(['darwin-arm64', 'darwin-x64'])
    expect(plan.universalDarwin.mergeCommand).toMatch(/lipo -create/)
  })

  it('refuses a release plan with a missing artifact or signature (fail-closed)', () => {
    const rows = artifactRows('release').slice(1) // darwin-arm64 missing
    expect(() => planCompanionDist({ version: VERSION, mode: 'release', artifacts: rows })).toThrow(
      /darwin-arm64/
    )
    const incompleteSig = artifactRows('release').map((r, i) =>
      i === 1 ? { ...r, signature: undefined } : { ...r }
    )
    expect(() =>
      planCompanionDist({ version: VERSION, mode: 'release', artifacts: incompleteSig })
    ).toThrow(/signature/)
  })

  it('labels dev builds with the honest unsigned notice (plan mitigation)', () => {
    const plan = planCompanionDist({
      version: VERSION,
      mode: 'dev',
      artifacts: artifactRows('dev'),
    })
    expect(plan.mode).toBe('dev')
    expect(plan.unsignedNotice).toBe(DIST_UNSIGNED_NOTICE)
    expect(DIST_UNSIGNED_NOTICE).toMatch(/[Uu]nsigned/)
    // The install script carries the same notice so a dev channel user
    // always sees the label.
    expect(buildInstallScript(plan)).toContain('Unsigned dev build')
  })

  it('refuses bad versions, unknown targets, malformed digests and duplicates', () => {
    const base = { mode: 'release' as const, artifacts: artifactRows('release') }
    expect(() => planCompanionDist({ ...base, version: '1.2' })).toThrow(/version/)
    expect(() => planCompanionDist({ ...base, version: '1.2.3-beta.1' })).toThrow(/version/)
    const unknown = artifactRows('release').map((r) => ({ ...r, target: 'sunos-sparc' }))
    expect(() => planCompanionDist({ ...base, version: VERSION, artifacts: unknown })).toThrow(
      /unknown dist target/
    )
    const badDigest = artifactRows('release').map((r) => ({ ...r, sha256: 'zz' }))
    expect(() => planCompanionDist({ ...base, version: VERSION, artifacts: badDigest })).toThrow(
      /sha256/
    )
    const dup = [...artifactRows('release'), ...artifactRows('release').slice(0, 1)]
    expect(() => planCompanionDist({ ...base, version: VERSION, artifacts: dup })).toThrow(
      /duplicate/
    )
  })
})

// ---------------------------------------------------------------------------
// Channel renderers — deterministic, cross-verified
// ---------------------------------------------------------------------------

describe('the distribution channel renderers', () => {
  const plan = RELEASE_PLAN()

  it('renders a Homebrew cask with per-arch digests and the version', () => {
    const cask = buildHomebrewCask(plan)
    expect(cask).toContain('cask "vexel-companion"')
    expect(cask).toContain('version "' + VERSION + '"')
    expect(cask).toContain('sha256 arm:   "' + digestOf('darwin-arm64') + '",')
    expect(cask).toContain('intel: "' + digestOf('darwin-x64') + '"')
    // Deterministic output — the release pipeline and docs stay in lockstep.
    expect(cask).toBe(buildHomebrewCask(plan))
  })

  it('renders the winget manifest with user scope (no admin) and the windows digest', () => {
    const winget = buildWingetManifest(plan)
    expect(winget).toContain('PackageVersion: ' + VERSION)
    expect(winget).toContain('Scope: user')
    expect(winget).toContain(digestOf('win-x64'))
    // Deterministic.
    expect(winget).toBe(buildWingetManifest(plan))
  })

  it('renders the scoop bucket manifest as valid JSON with the windows digest', () => {
    const scoop = buildScoopManifest(plan)
    const parsed = JSON.parse(scoop) as { version: string; architecture: Record<string, unknown> }
    expect(parsed.version).toBe(VERSION)
    expect(parsed.architecture['64bit']).toBeDefined()
    expect(scoop).toContain(digestOf('win-x64'))
  })

  it('renders debian control and rpm spec per linux arch', () => {
    const deb = buildDebControl(plan, 'linux-x64')
    expect(deb).toContain('Package: vexel-companion')
    expect(deb).toContain('Version: ' + VERSION)
    expect(deb).toContain('Architecture: amd64')
    const armDeb = buildDebControl(plan, 'linux-arm64')
    expect(armDeb).toContain('Architecture: arm64')
    expect(() => buildDebControl(plan, 'win-x64')).toThrow(/linux/)
    const rpm = buildRpmSpec(plan, 'linux-x64')
    expect(rpm).toContain('Name:           vexel-companion')
    expect(rpm).toContain('Version:        ' + VERSION)
    expect(rpm).toContain(digestOf('linux-x64'))
  })

  it('renders the AUR PKGBUILD with the sha256sums array', () => {
    const pkg = buildPkgbuild(plan)
    expect(pkg).toContain('pkgver=' + VERSION)
    expect(pkg).toContain('sha256sums_x86_64=')
    expect(pkg).toContain('sha256sums_aarch64=')
    expect(pkg).toContain(digestOf('linux-x64'))
    expect(pkg).toContain(digestOf('linux-arm64'))
  })

  it('the install script verifies the checksum and refuses a mismatch (hash-mismatch refusal test)', () => {
    const script = buildInstallScript(plan)
    expect(script).toContain('sha256')
    expect(script).toContain('checksum mismatch')
    expect(script).not.toMatch(/\bsudo\b/)
    expect(script).not.toMatch(/\bdoas\b/)
    expect(script).toContain('$HOME/.local')
    expect(script).toContain(digestOf('linux-x64'))
    // Deterministic.
    expect(script).toBe(buildInstallScript(plan))
  })

  it('the npm shim has NO postinstall and verifies the binary digest before exec', () => {
    const shim = buildNpmShimFiles(plan)
    const pkg = JSON.parse(shim['package.json']) as {
      scripts?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    expect(pkg.scripts?.['postinstall']).toBeUndefined()
    expect(pkg.optionalDependencies?.['@vexel/companion-darwin-arm64']).toBe(VERSION)
    expect(shim['bin.js']).toContain('sha256')
    expect(shim['bin.js']).toContain('checksum mismatch')
    expect(shim['dist-manifest.json']).toContain(digestOf('darwin-arm64'))
  })

  it('provenance and SBOM cover every artifact (release pipeline criterion)', () => {
    const prov = JSON.parse(buildDistProvenance(plan)) as {
      subjects: Array<{ name: string; digest: { sha256: string } }>
      materials: Array<{ digest: { gitCommit: string } }>
    }
    expect(prov.subjects).toHaveLength(DIST_TARGETS.length)
    expect(prov.subjects[0]?.name).toBe('vexel-companion-darwin-arm64')
    expect(prov.subjects[0]?.digest.sha256).toBe(digestOf('darwin-arm64'))
    expect(prov.materials[0]?.digest.gitCommit).toBe(COMMIT)
    const sbom = JSON.parse(buildDistSbom(plan)) as {
      components: Array<{ name: string; hashes: Array<{ content: string }> }>
    }
    expect(sbom.components).toHaveLength(DIST_TARGETS.length)
    expect(sbom.components[0]?.hashes[0]?.content).toBe('sha256:' + digestOf('darwin-arm64'))
  })

  it('the validator fails cross-channel drift (the CI gate)', () => {
    expect(validateDistPlan(plan)).toEqual({ ok: true, violations: [] })
    const drifted = { ...plan, cask: plan.cask.replace(digestOf('darwin-arm64'), sha(9)) }
    const verdict = validateDistPlan(drifted)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.violations.some((v) => v.includes('cask'))).toBe(true)
  })

  it('every generated installer is user-level (no admin acceptance)', () => {
    const texts = [
      buildInstallScript(plan),
      buildHomebrewCask(plan),
      buildWingetManifest(plan),
      buildScoopManifest(plan),
      buildNpmShimFiles(plan)['bin.js'],
    ]
    for (const text of texts) {
      expect(text).not.toMatch(/\bsudo\b/)
      expect(text).not.toMatch(/\bdoas\b/)
    }
    expect(buildWingetManifest(plan)).toContain('Scope: user')
  })
})

// ---------------------------------------------------------------------------
// "Install docs with verification commands." — the docs-match rows
// ---------------------------------------------------------------------------

describe('renderDistChannelRows — the docs rows', () => {
  it('names every channel with its install + verify command', () => {
    const rows = renderDistChannelRows()
    expect(rows.length).toBeGreaterThanOrEqual(6)
    expect(rows.some((r) => r.includes('Homebrew cask'))).toBe(true)
    expect(rows.some((r) => r.includes('winget'))).toBe(true)
    expect(rows.some((r) => r.includes('Scoop'))).toBe(true)
    expect(rows.some((r) => r.includes('.deb'))).toBe(true)
    expect(rows.some((r) => r.includes('AUR'))).toBe(true)
    expect(rows.some((r) => r.includes('npm shim'))).toBe(true)
    for (const row of rows) expect(row).toMatch(/verify|sha256|user-level/)
  })

  // M26: skipped while Stryker mutates — docs/companion/ lives at the REPO
  // root, outside the package sandbox; the docs-match still runs in every
  // normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'the committed distribution doc pins every rendered row (docs-match)',
    () => {
      const doc = readFileSync(
        new URL('../../../docs/companion/distribution.md', import.meta.url),
        'utf8'
      )
      for (const row of renderDistChannelRows()) {
        expect(doc).toContain(row)
      }
      // The honest dev label lives in the doc (the plan's mitigation).
      expect(doc).toContain(DIST_UNSIGNED_NOTICE)
    }
  )
})
