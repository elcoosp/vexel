/**
 * M22 (milestones/M22.md) — reproducibility gate for the store archives.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "Two independent builds are byte-identical."
 *
 * Modes:
 * - default: builds every store archive twice from the current dist and
 *   byte-compares them (fast, local — exercises the deterministic zip layer);
 * - `--full`: additionally runs `pnpm build` between the two builds (the CI
 *   mode — also verifies the bundler output itself is stable).
 *
 * Exit 0 only when every archive is byte-identical; exit 1 prints the
 * mismatching SHA-256s.
 *
 * Run: pnpm release:verify [--full]
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
} from '../packages/testkit/src/supply-chain/store-zips.ts'

const ROOT = process.cwd()
const DIST_DIR = path.join(ROOT, 'packages/extension/dist')
const FULL = process.argv.includes('--full')

if (!FULL && !fs.existsSync(path.join(DIST_DIR, 'manifest.json'))) {
  console.error(
    'release:verify: packages/extension/dist/manifest.json not found — run pnpm build first'
  )
  process.exit(1)
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

interface Artifact {
  name: string
  build: () => Uint8Array
}

const artifacts: Artifact[] = [
  { name: 'vexel-extension-store.zip', build: () => buildChromeZipFromDist(DIST_DIR) },
  { name: 'vexel-extension-firefox.zip', build: () => buildFirefoxZipFromDist(DIST_DIR) },
  { name: 'vexel-source-firefox.zip', build: () => buildSourceZipFromRepo(ROOT) },
]

let failures = 0
for (const artifact of artifacts) {
  if (FULL) {
    // A truly independent build: bundle + assemble from scratch, then compare.
    execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' })
  }
  const first = artifact.build()
  if (FULL) {
    execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' })
  }
  const second = artifact.build()
  const hashA = sha256(first)
  const hashB = sha256(second)
  if (hashA === hashB) {
    console.log(`✓ ${artifact.name} reproducible  sha256:${hashA}`)
  } else {
    failures++
    console.error(`✗ ${artifact.name} NOT reproducible`)
    console.error(`  build 1: sha256:${hashA}`)
    console.error(`  build 2: sha256:${hashB}`)
  }
}

if (failures > 0) {
  console.error(`release:verify: ${failures} artifact(s) failed the byte-identity check`)
  process.exit(1)
}
console.log(
  `release:verify: ${artifacts.length} artifacts byte-identical${FULL ? ' (two full builds)' : ''}`
)
