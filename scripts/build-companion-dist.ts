/**
 * M68 (milestones/M68.md) — the companion distribution release pipeline.
 *
 * Scope pinned: "Release pipeline produces SBOM/provenance for every
 * artifact." This script is the thin release-side shell over the pure
 * core plan (`packages/core/src/distribution.ts`) and the companion CLI
 * executor (`packages/companion/src/dist-cli.ts`): it reads the compiled
 * artifacts directory (one binary per DIST_TARGETS row under its fixed
 * name, as the CI build job produces), hashes the REAL bytes, runs the
 * fail-closed plan gate (release mode reads `<artifact>.sig` sidecars —
 * the certificates stay the maintainer-gated ROADMAP §11.3 decision) and
 * writes the deterministic release tree under `release/companion-dist/`.
 *
 * Output: sha256sums.txt, install.sh, homebrew/winget/scoop manifests,
 * deb control + rpm spec, AUR PKGBUILD, the npm shim package, provenance
 * + CycloneDX SBOM per artifact — byte-deterministic for identical
 * inputs (the M22 reproducibility discipline).
 *
 * Run: pnpm dist:companion -- --artifacts <dir> [--out <dir>] [--mode dev|release] [--key-id ID]
 */
import path from 'node:path'
import { DIST_TARGETS, DIST_UNSIGNED_NOTICE } from '../packages/core/src/index.ts'
import { buildDistRelease, nodeDistIo } from '../packages/companion/src/dist-cli.ts'
import { readVersionSources } from '../packages/testkit/src/version.ts'

const ROOT = process.cwd()

function parseArgs(argv: readonly string[]): Record<string, string> {
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg !== undefined && arg.startsWith('--')) {
      const value = argv[i + 1]
      if (value !== undefined && !value.startsWith('--')) {
        args[arg.slice(2)] = value
        i++
      }
    }
  }
  return args
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  const artifactsDir = args['artifacts']
  if (artifactsDir === undefined) {
    console.error(
      'usage: node scripts/build-companion-dist.ts --artifacts <dir> [--out <dir>] [--mode dev|release] [--key-id ID]'
    )
    console.error('  expected artifact names:')
    for (const target of DIST_TARGETS) console.error('    ' + target.fileName)
    return 1
  }
  const outDir = args['out'] ?? path.join(ROOT, 'release', 'companion-dist')
  const mode = args['mode'] === 'release' ? ('release' as const) : ('dev' as const)
  const version = args['version'] ?? readVersionSources(ROOT).root
  const result = await buildDistRelease(
    {
      artifactsDir,
      outDir,
      version,
      mode,
      ...(args['key-id'] !== undefined ? { keyId: args['key-id'] } : {}),
    },
    nodeDistIo
  )
  if (!result.ok || result.plan === null) {
    console.error('dist: ' + (result.reason ?? 'refused'))
    return 1
  }
  console.log('✓ companion dist ' + result.plan.version + ' (' + mode + ') → ' + outDir)
  for (const row of result.plan.artifacts) {
    console.log(
      '  ' +
        row.fileName.padEnd(32) +
        row.sha256 +
        (row.signature === null ? '  (unsigned)' : '  signed:' + row.signature.keyId)
    )
  }
  if (mode === 'dev') console.log('  ' + DIST_UNSIGNED_NOTICE)
  return 0
}

const code = await main()
if (code !== 0) process.exit(code)
