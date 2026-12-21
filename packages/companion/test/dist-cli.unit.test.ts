/**
 * M68 — the companion distribution CLI half.
 *
 * milestones/M68.md scope pinned here (quoted verbatim):
 *   - "Release pipeline produces SBOM/provenance for every artifact."
 *   - "All artifacts signed and verifiable." — release mode reads the
 *     real artifact bytes, hashes them with sha256 and requires the
 *     `.sig` sidecar per artifact; dev mode labels honestly.
 *   - "Hash mismatch refusal test." — the digests embedded in the
 *     install script / npm shim are the REAL digests of the REAL bytes,
 *     so a swapped binary refuses at install time.
 */
import { describe, expect, it } from 'vitest'
import { DIST_TARGETS, DIST_UNSIGNED_NOTICE } from '@vexel/core'
import { buildDistRelease, type DistCliIo } from '../src/dist-cli.ts'

/** In-memory IO double keyed by path. */
function memoryIo(
  artifacts: Record<string, Uint8Array>,
  signatures: Record<string, string> = {}
): { io: DistCliIo; written: Map<string, string> } {
  const written = new Map<string, string>()
  return {
    io: {
      readArtifactFile(fileName) {
        return artifacts[fileName] ?? null
      },
      readSignatureFile(fileName) {
        return signatures[fileName] ?? null
      },
      writeFile(outDir, name, contents) {
        written.set(outDir + '/' + name, contents)
      },
    },
    written,
  }
}

const fixtureArtifacts = (): Record<string, Uint8Array> => {
  const rows: Record<string, Uint8Array> = {}
  DIST_TARGETS.forEach((t, i) => {
    rows['/rel/' + t.fileName] = new Uint8Array(64).fill(i + 1)
  })
  return rows
}

describe('buildDistRelease — the M68 release tree', () => {
  it('writes the deterministic tree from the real artifact bytes (dev mode)', async () => {
    const { io, written } = memoryIo(fixtureArtifacts())
    const result = await buildDistRelease(
      { artifactsDir: '/rel', outDir: '/out', version: '0.4.0', mode: 'dev' },
      io
    )
    expect(result.ok).toBe(true)
    expect(result.plan?.mode).toBe('dev')
    expect(result.plan?.unsignedNotice).toBe(DIST_UNSIGNED_NOTICE)
    // The written tree carries every channel + the docs' verification seams.
    for (const name of [
      'sha256sums.txt',
      'install.sh',
      'homebrew/vexel-companion.rb',
      'winget/vexel-companion.yaml',
      'scoop/vexel-companion.json',
      'aur/PKGBUILD',
      'npm-shim/bin.js',
      'provenance/provenance.json',
      'sbom/companion.cdx.json',
    ]) {
      expect(written.get('/out/' + name)).toBeDefined()
    }
    // The checksums embed the REAL sha256 of the REAL bytes.
    const first = DIST_TARGETS[0]
    const digest = result.plan?.artifacts.find((a) => a.target === first?.id)?.sha256
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    expect(written.get('/out/install.sh')).toContain(digest ?? '')
    expect(written.get('/out/provenance/provenance.json')).toContain(digest ?? '')
  })

  it('refuses a missing artifact naming the target (fail-closed)', async () => {
    const rows = fixtureArtifacts()
    delete rows['/rel/' + (DIST_TARGETS[2]?.fileName ?? '')]
    const { io } = memoryIo(rows)
    const result = await buildDistRelease(
      { artifactsDir: '/rel', outDir: '/out', version: '0.4.0', mode: 'dev' },
      io
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toContain(DIST_TARGETS[2]?.fileName ?? '')
  })

  // M191 (milestones/M191.md): "Notices included in every artifact." — the
  // companion release tree ships the third-party notices beside the binaries
  // and the npm shim publishes them with the package.
  it('writes the third-party notices into the release tree and npm shim (M191)', async () => {
    const notices = '# Third-party notices\n\nalpha@1.0.0\n'
    const { io, written } = memoryIo(fixtureArtifacts())
    const result = await buildDistRelease(
      { artifactsDir: '/rel', outDir: '/out', version: '0.4.0', mode: 'dev', notices },
      io
    )
    expect(result.ok).toBe(true)
    expect(written.get('/out/THIRD-PARTY-NOTICES.md')).toBe(notices)
    expect(written.get('/out/npm-shim/THIRD-PARTY-NOTICES.md')).toBe(notices)
    const shimPkg = written.get('/out/npm-shim/package.json') ?? ''
    expect(shimPkg).toContain('THIRD-PARTY-NOTICES.md')

    // Without notices the tree stays as the M68 shape (no empty stubs).
    const { io: io2, written: written2 } = memoryIo(fixtureArtifacts())
    const bare = await buildDistRelease(
      { artifactsDir: '/rel', outDir: '/out', version: '0.4.0', mode: 'dev' },
      io2
    )
    expect(bare.ok).toBe(true)
    expect(written2.has('/out/THIRD-PARTY-NOTICES.md')).toBe(false)
    expect(
      (written2.get('/out/npm-shim/package.json') ?? '').indexOf('THIRD-PARTY-NOTICES.md')
    ).toBe(-1)
  })

  it('release mode requires the .sig sidecar and records the signature', async () => {
    const { io, written } = memoryIo(fixtureArtifacts())
    const missing = await buildDistRelease(
      {
        artifactsDir: '/rel',
        outDir: '/out',
        version: '0.4.0',
        mode: 'release',
        keyId: 'dist-2026',
      },
      io
    )
    expect(missing.ok).toBe(false)
    expect(missing.reason).toMatch(/signature sidecar/)
    // The refusal writes NOTHING.
    expect(written.size).toBe(0)

    const sigs: Record<string, string> = {}
    for (const t of DIST_TARGETS) sigs['/rel/' + t.fileName + '.sig'] = 'c'.repeat(86) + '=='
    const { io: io2, written: written2 } = memoryIo(fixtureArtifacts(), sigs)
    const result = await buildDistRelease(
      {
        artifactsDir: '/rel',
        outDir: '/out',
        version: '0.4.0',
        mode: 'release',
        keyId: 'dist-2026',
      },
      io2
    )
    expect(result.ok).toBe(true)
    expect(result.plan?.mode).toBe('release')
    for (const row of result.plan?.artifacts ?? []) {
      expect(row.signature?.keyId).toBe('dist-2026')
    }
    expect(written2.get('/out/sbom/companion.cdx.json')).toBeDefined()
  })
})
