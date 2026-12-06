/**
 * M28 (milestones/M28.md) — single version source (PAT-10/PAT-11, BUG-27).
 *
 * "Changesets: one version source propagating to manifest, packages, store
 * listing, popup default." The root `package.json` `version` is the one
 * source; everything else is a derived copy:
 *   - `packages/<name>/package.json` — the bridge surfaces its copy through
 *     `engine.bridgeVersion()` on the `/health` route,
 *   - `packages/extension/public/manifest.json` — what the popup's version
 *     line reads at runtime via `chrome.runtime.getManifest()`,
 *   - `store-listing.yml` `manifestSync.version` — what the store-sync tool
 *     publishes (it was found drifted at 0.2.5, the BUG-27 class).
 *
 * Pure and deterministic: JSON targets are round-tripped with a stable
 * 2-space writer, the YAML target is patched with a line-targeted replace
 * so unrelated store-listing content is never reflowed. Idempotence is
 * pinned by tests (two runs are byte-identical).
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

/** Workspace packages whose package.json version mirrors the root. */
export const VERSION_TARGET_PACKAGE_JSONS: readonly string[] = [
  'core',
  'bridge',
  'extension',
  'protocol',
  'testkit',
] as const

const MANIFEST_REL = path.join('packages', 'extension', 'public', 'manifest.json')
const STORE_LISTING_REL = 'store-listing.yml'

export interface VersionSources {
  root: string
  packages: Record<string, string>
  manifest: string
  storeListing: string
}

function readJsonVersion(file: string): string {
  const body = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown }
  if (typeof body.version !== 'string' || body.version === '') {
    throw new Error('version missing in ' + file)
  }
  return body.version
}

/** Read every version surface relative to a repo root. */
export function readVersionSources(root: string): VersionSources {
  const packages: Record<string, string> = {}
  for (const name of VERSION_TARGET_PACKAGE_JSONS) {
    packages[name] = readJsonVersion(path.join(root, 'packages', name, 'package.json'))
  }
  const listing = parse(fs.readFileSync(path.join(root, STORE_LISTING_REL), 'utf8')) as {
    manifestSync?: { version?: unknown }
  }
  const listingVersion = listing.manifestSync?.version
  if (typeof listingVersion !== 'string' || listingVersion === '') {
    throw new Error('manifestSync.version missing in ' + STORE_LISTING_REL)
  }
  return {
    root: readJsonVersion(path.join(root, 'package.json')),
    packages,
    manifest: readJsonVersion(path.join(root, MANIFEST_REL)),
    storeListing: listingVersion,
  }
}

/**
 * Line-targeted patch of `manifestSync.version` inside the store listing:
 * only that one line is rewritten, so the human-readable listing content
 * around it is untouched (a full YAML re-dump would reflow wrapped prose).
 */
export function setManifestSyncVersion(yamlText: string, version: string): string {
  const re = /(^manifestSync:\n(?:[ \t]+.*\n)*?[ \t]+version:[ \t]+)([^\n]+)/m
  if (!re.test(yamlText)) {
    throw new Error('manifestSync.version block not found in store listing')
  }
  return yamlText.replace(re, '$1' + version)
}

/** Write a JSON file back with the repo's stable formatting (2-space, LF). */
function writeStableJson(file: string, value: Record<string, unknown>): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

/**
 * Sync mode:
 *  - `propagate` (default, `pnpm version:sync`): the root package.json is
 *    the source of truth; every derived surface (workspace packages,
 *    manifest, store listing) is pulled up to it. Drift repair.
 *  - `adopt` (`pnpm version:sync --adopt`, used by `pnpm changeset:version`):
 *    a Changesets bump arrives from the fixed group of workspace packages
 *    (Changesets does not version the private root), so when all five agree
 *    on one version the root adopts it first and the rest follow.
 *
 * Either way every surface ends on one version, which is what makes
 * `pnpm changeset:version` the "single command bumps all versions
 * consistently" acceptance criterion.
 */
export type VersionSyncMode = 'propagate' | 'adopt'

/**
 * Propagate the root package.json version to every derived surface.
 * Returns the list of files that were actually rewritten (a target already
 * carrying the right version is left byte-untouched, which makes repeated
 * runs no-ops).
 */
export function applyVersionToTargets(root: string, mode: VersionSyncMode = 'propagate'): string[] {
  let version = readJsonVersion(path.join(root, 'package.json'))
  const written: string[] = []
  const packageVersions = VERSION_TARGET_PACKAGE_JSONS.map((name) => ({
    name,
    version: readJsonVersion(path.join(root, 'packages', name, 'package.json')),
  }))
  const unanimous =
    packageVersions.length > 0 &&
    packageVersions.every((p) => p.version === packageVersions[0].version)
      ? packageVersions[0].version
      : null
  if (mode === 'adopt' && unanimous !== null && unanimous !== version) {
    // Adopt the Changesets bump (fixed group moved ahead of the root).
    const rootFile = path.join(root, 'package.json')
    const body = JSON.parse(fs.readFileSync(rootFile, 'utf8')) as Record<string, unknown>
    body.version = unanimous
    writeStableJson(rootFile, body)
    written.push('package.json')
    version = unanimous
  }
  for (const { name } of packageVersions) {
    const file = path.join(root, 'packages', name, 'package.json')
    if (readJsonVersion(file) !== version) {
      const body = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
      body.version = version
      writeStableJson(file, body)
      written.push(path.relative(root, file))
    }
  }
  const manifestFile = path.join(root, MANIFEST_REL)
  if (readJsonVersion(manifestFile) !== version) {
    const body = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>
    body.version = version
    writeStableJson(manifestFile, body)
    written.push(MANIFEST_REL)
  }
  const listingFile = path.join(root, STORE_LISTING_REL)
  const listingText = fs.readFileSync(listingFile, 'utf8')
  const patched = setManifestSyncVersion(listingText, version)
  if (patched !== listingText) {
    fs.writeFileSync(listingFile, patched)
    written.push(STORE_LISTING_REL)
  }
  // Belt and braces: after patching, every surface must parse back to the
  // source version — a malformed write fails loudly here, not at store-sync.
  const sources = readVersionSources(root)
  const mismatch = [
    sources.root !== version && 'root',
    ...VERSION_TARGET_PACKAGE_JSONS.filter((n) => sources.packages[n] !== version).map(
      (n) => 'packages/' + n
    ),
    sources.manifest !== version && 'manifest.json',
    sources.storeListing !== version && 'store-listing.yml',
  ].filter((v): v is string => typeof v === 'string')
  if (mismatch.length > 0) {
    throw new Error('version sync left drift on: ' + mismatch.join(', '))
  }
  return written
}
