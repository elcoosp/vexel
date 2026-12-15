/**
 * M68 walkthrough — the companion distribution channels.
 *
 *   M68 (milestones/M68.md): "Homebrew cask." / "winget manifest, Scoop
 *   bucket." / ".deb/.rpm, AUR, tarball with install script verifying
 *   checksum." / "Release pipeline produces SBOM/provenance for every
 *   artifact."
 *
 * Run: node examples/companion-distribution.mts
 */
import {
  DIST_TARGETS,
  DIST_UNSIGNED_NOTICE,
  planCompanionDist,
  renderChecksumsFile,
  renderDistChannelRows,
  validateDistPlan,
} from '../packages/core/src/index.ts'

// 1. The artifact rows (in a real release the digests come from the
//    compiled binaries — `vexel-companion dist` hashes the real bytes).
const artifacts = DIST_TARGETS.map((t, i) => ({
  target: t.id,
  fileName: t.fileName,
  bytes: 40_000_000 + i,
  sha256: (String(i + 1).padEnd(4, '0') + '0'.repeat(60)).slice(0, 64),
  signature: { keyId: 'dist-2026', value: 'c'.repeat(86) + '==' },
}))

// 2. The plan gate: release mode REQUIRES one signature per artifact.
const plan = planCompanionDist({
  version: '1.0.0',
  mode: 'release',
  artifacts,
  gitCommit: 'a'.repeat(40),
})
console.log('plan: ' + plan.version + ' over ' + String(plan.artifacts.length) + ' targets')
console.log('checksums lines:', renderChecksumsFile(plan.artifacts).trim().split('\n').length)
console.log('universal darwin:', plan.universalDarwin.mergeCommand)

// 3. Every channel renders from the same rows — the validator fails drift.
console.log('channels valid:', validateDistPlan(plan).ok)
console.log('cask head:', plan.cask.split('\n')[0])
console.log(
  'winget scope line:',
  plan.winget.split('\n').find((l) => l.includes('Scope:'))
)

// 4. Dev builds are honestly labeled.
const devPlan = planCompanionDist({
  version: '1.0.0',
  mode: 'dev',
  artifacts: artifacts.map(({ signature: _sig, ...rest }) => rest),
})
console.log('dev notice:', devPlan.unsignedNotice === DIST_UNSIGNED_NOTICE)

// 5. The docs rows the committed distribution doc pins.
for (const row of renderDistChannelRows().slice(0, 2))
  console.log('  doc row: ' + row.slice(0, 72) + '…')

console.log('\nM68 example complete.')
