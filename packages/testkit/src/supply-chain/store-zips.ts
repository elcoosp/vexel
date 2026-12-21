/**
 * M22 (milestones/M22.md) — deterministic store archive assembly.
 *
 * The Chrome/Edge, Firefox AMO and AMO-source archives are assembled here, in
 * memory, over `buildDeterministicZip` — fixed epoch, byte-wise sorted entries
 * and normalized modes. The CLI (`scripts/build-store-zips.ts`) only writes
 * the bytes to `release/`; `scripts/verify-reproducible.ts` builds every
 * archive twice and fails unless the bytes match, which is what makes the
 * M22 acceptance criterion ("Two independent builds are byte-identical")
 * a checked property instead of an intention.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  deriveBrowserManifest,
  FIREFOX_GECKO_ID,
  type BrowserManifest,
  type ManifestDeriveResult,
} from '@vexel/core'
import { buildDeterministicZip, type ZipEntrySpec } from './deterministic-zip.ts'

export { FIREFOX_GECKO_ID }

function collectFiles(
  root: string,
  prefix = '',
  skipNames: ReadonlySet<string> = new Set()
): ZipEntrySpec[] {
  const out: { name: string; data: Uint8Array }[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipNames.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        walk(full, rel)
      } else if (entry.isFile()) {
        out.push({ name: rel, data: new Uint8Array(fs.readFileSync(full)) })
      }
    }
  }
  walk(root, prefix)
  // Byte-wise sort (locale-independent): the archive order is pinned even
  // though buildDeterministicZip re-sorts defensively.
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return out
}

function requireManifest(distDir: string): string {
  const manifestPath = path.join(distDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      'store-zips: packages/extension/dist/manifest.json not found — run pnpm build first'
    )
  }
  return fs.readFileSync(manifestPath, 'utf8')
}

/** Chrome / Edge package: the dist directory as built, verbatim. */
export function buildChromeZipFromDist(distDir: string): Uint8Array {
  requireManifest(distDir)
  return buildDeterministicZip(collectFiles(distDir))
}

/**
 * Firefox AMO package: dist + the M151 one-source manifest derivation
 * (browser-parity.ts via @vexel/core) applied in memory. The derivation
 * is the same code the parity matrix documents, so the shipped manifest
 * and the documented gaps can never drift apart. A failed derivation is
 * fail-closed: the archive is not assembled.
 */
export function buildFirefoxZipFromDist(distDir: string): Uint8Array {
  const raw = requireManifest(distDir)
  const base = JSON.parse(raw) as BrowserManifest
  const derived: ManifestDeriveResult = deriveBrowserManifest(base, 'firefox')
  if (!derived.ok) {
    throw new Error('store-zips: firefox manifest derivation refused — ' + derived.reason)
  }
  const patched = JSON.stringify(derived.manifest, null, 2) + '\n'
  const files = collectFiles(distDir).filter((e) => e.name !== 'manifest.json')
  files.push({ name: 'manifest.json', data: new TextEncoder().encode(patched) })
  return buildDeterministicZip(files)
}

const SOURCE_SKIP_NAMES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.DS_Store',
  '.cws-profile',
  '.edge-profile',
  '.amo-profile',
])

/** Root build-manifest files the AMO source archive carries. */
// M191 (milestones/M191.md): "Notices included in every artifact." — the
// source archive carries the generated third-party notices beside the
// build manifests (the store archives ride the dist dir, which the vite
// publicDir copy fills with the same file; both pinned by suites).
const SOURCE_ROOT_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'tsconfig.json',
  'THIRD-PARTY-NOTICES.md',
] as const

export { SOURCE_ROOT_FILES }

/** BUILD_FIREFOX.md content shipped inside the AMO source archive. */
export function firefoxBuildInstructions(nodeVersion: string): string {
  return [
    '# Rebuilding Vexel Firefox Add-on from Source',
    '',
    '- **Node.js**: v22+ (tested on ' + nodeVersion + ')',
    '- **Package manager**: pnpm v9+',
    '',
    '## Exact Build Steps',
    '1. `pnpm install --frozen-lockfile`',
    '2. `pnpm zip:store`',
    '3. Output package: `release/vexel-extension-firefox.zip`',
  ].join('\n')
}

/**
 * Firefox AMO source archive: the five root build-manifest files plus the
 * `packages/` and `scripts/` trees (sans node_modules/dist/.git) and the
 * rebuild instructions. Entry order and timestamps are fixed, so AMO's
 * rebuild diff sees stable bytes.
 */
export function buildSourceZipFromRepo(root: string): Uint8Array {
  const files: ZipEntrySpec[] = []
  for (const name of SOURCE_ROOT_FILES) {
    const full = path.join(root, name)
    if (fs.existsSync(full)) {
      files.push({ name, data: new Uint8Array(fs.readFileSync(full)) })
    }
  }
  for (const dir of ['packages', 'scripts']) {
    const full = path.join(root, dir)
    if (fs.existsSync(full)) files.push(...collectFiles(full, dir, SOURCE_SKIP_NAMES))
  }
  const instructions = firefoxBuildInstructions(process.version)
  files.push({ name: 'BUILD_FIREFOX.md', data: new TextEncoder().encode(instructions) })
  // Byte-wise sort for a stable archive layout.
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return buildDeterministicZip(files)
}
