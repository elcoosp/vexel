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
import { buildDeterministicZip, type ZipEntrySpec } from './deterministic-zip.ts'

/** Firefox AMO manifest additions (gecko id, background.scripts swap). */
interface FirefoxManifestPatch {
  browser_specific_settings?: {
    gecko: {
      id: string
      strict_min_version: string
      data_collection_permissions: { required: string[] }
    }
  }
  background?: { service_worker?: string; scripts?: string[]; type?: string }
}

export const FIREFOX_GECKO_ID = 'vexel@elcoosp.dev'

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

/** Firefox AMO package: dist + in-memory manifest patch (gecko + background.scripts). */
export function buildFirefoxZipFromDist(distDir: string): Uint8Array {
  const raw = requireManifest(distDir)
  const manifest = JSON.parse(raw) as FirefoxManifestPatch
  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_GECKO_ID,
      strict_min_version: '121.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
  }
  if (manifest.background?.service_worker) {
    const sw = manifest.background.service_worker
    manifest.background = {
      scripts: [sw],
      type: manifest.background.type || 'module',
    }
  }
  const patched = JSON.stringify(manifest, null, 2) + '\n'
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
const SOURCE_ROOT_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'tsconfig.json',
] as const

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
