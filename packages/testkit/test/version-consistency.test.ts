/**
 * M28 (milestones/M28.md) — single version source (PAT-10/PAT-11, BUG-27).
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "Single command bumps all versions consistently."
 * Scope pinned: "Changesets: one version source propagating to manifest,
 * packages, store listing, popup default."
 *
 * The root package.json version is the ONE source. Everything else is a
 * derived copy that must match it byte-for-value:
 *   root package.json → each packages/<name>/package.json (bridge surfaces
 *   it via engine.bridgeVersion()) → packages/extension/public/manifest.json
 *   (the popup's "default" version via chrome.runtime.getManifest()) →
 *   store-listing.yml manifestSync.version.
 * The store listing was found drifting at 0.2.5 while everything else said
 * 0.3.0 — exactly the BUG-27 class this milestone retires.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  VERSION_TARGET_PACKAGE_JSONS,
  applyVersionToTargets,
  readVersionSources,
} from '../src/version.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

describe('M28 — the committed tree has one version', () => {
  it('every version surface equals the root package.json version', () => {
    const root = readVersionSources(REPO_ROOT)
    const versions = [
      ...VERSION_TARGET_PACKAGE_JSONS.map((p) => root.packages[p]),
      root.manifest,
      root.storeListing,
    ]
    for (const v of versions) {
      expect(v, 'version drift detected (BUG-27)').toBe(root.root)
    }
  })

  it('store-listing.yml manifestSync.version is the same string as the manifest', () => {
    const root = readVersionSources(REPO_ROOT)
    expect(root.storeListing).toBe(root.manifest)
  })
})

describe('M28 — applyVersionToTargets (the single sync command)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-version-'))
  let fixture: string

  beforeAll(() => {
    fixture = path.join(tmp, 'repo')
    fs.mkdirSync(fixture, { recursive: true })
    fs.writeFileSync(
      path.join(fixture, 'package.json'),
      JSON.stringify({ name: 'vexel', version: '1.2.3', private: true }, null, 2) + '\n'
    )
    for (const name of VERSION_TARGET_PACKAGE_JSONS) {
      fs.mkdirSync(path.join(fixture, 'packages', name), { recursive: true })
      fs.writeFileSync(
        path.join(fixture, 'packages', name, 'package.json'),
        JSON.stringify({ name: '@vexel/' + name, version: '0.9.0' }, null, 2) + '\n'
      )
    }
    fs.mkdirSync(path.join(fixture, 'packages/extension/public'), { recursive: true })
    fs.writeFileSync(
      path.join(fixture, 'packages/extension/public/manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Vexel', version: '0.9.0' }, null, 2) + '\n'
    )
    fs.writeFileSync(
      path.join(fixture, 'store-listing.yml'),
      'schemaVersion: 1.0.0\nmanifestSync:\n  manifestPath: packages/extension/public/manifest.json\n  version: 0.9.0\n'
    )
  })

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('propagates the root version to packages, manifest and store listing', () => {
    const wrote = applyVersionToTargets(fixture)
    expect(wrote.length).toBe(VERSION_TARGET_PACKAGE_JSONS.length + 2)
    const sources = readVersionSources(fixture)
    expect(sources.root).toBe('1.2.3')
    for (const name of VERSION_TARGET_PACKAGE_JSONS) expect(sources.packages[name]).toBe('1.2.3')
    expect(sources.manifest).toBe('1.2.3')
    expect(sources.storeListing).toBe('1.2.3')
  })

  it('is byte-idempotent: a second sync changes nothing', () => {
    const before = VERSION_TARGET_PACKAGE_JSONS.map((p) =>
      fs.readFileSync(path.join(fixture, 'packages', p, 'package.json'))
    )
    const manifestBefore = fs.readFileSync(
      path.join(fixture, 'packages/extension/public/manifest.json')
    )
    const listingBefore = fs.readFileSync(path.join(fixture, 'store-listing.yml'))
    applyVersionToTargets(fixture)
    const after = VERSION_TARGET_PACKAGE_JSONS.map((p) =>
      fs.readFileSync(path.join(fixture, 'packages', p, 'package.json'))
    )
    expect(after).toEqual(before)
    expect(fs.readFileSync(path.join(fixture, 'packages/extension/public/manifest.json'))).toEqual(
      manifestBefore
    )
    expect(fs.readFileSync(path.join(fixture, 'store-listing.yml'))).toEqual(listingBefore)
  })

  it('keeps unrelated keys intact when syncing (JSON + YAML round-trips)', () => {
    const listing = parse(fs.readFileSync(path.join(fixture, 'store-listing.yml'), 'utf8')) as {
      schemaVersion: string
      manifestSync: { version: string; manifestPath: string }
    }
    expect(listing.schemaVersion).toBe('1.0.0')
    expect(listing.manifestSync.manifestPath).toBe('packages/extension/public/manifest.json')
    const pkg = JSON.parse(
      fs.readFileSync(path.join(fixture, 'packages/core/package.json'), 'utf8')
    ) as { name: string }
    expect(pkg.name).toBe('@vexel/core')
  })

  it('adopts a unanimous Changesets bump arriving from the workspace packages (adopt mode)', () => {
    // `changeset version` moves the fixed group of workspace packages; the
    // root (private bookkeeping) follows through the sync, then everything
    // else propagates — the "single command" acceptance criterion.
    for (const name of VERSION_TARGET_PACKAGE_JSONS) {
      const file = path.join(fixture, 'packages', name, 'package.json')
      const body = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }
      body.version = '2.0.0'
      fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n')
    }
    applyVersionToTargets(fixture, 'adopt')
    const sources = readVersionSources(fixture)
    expect(sources.root).toBe('2.0.0')
    for (const name of VERSION_TARGET_PACKAGE_JSONS) expect(sources.packages[name]).toBe('2.0.0')
    expect(sources.manifest).toBe('2.0.0')
    expect(sources.storeListing).toBe('2.0.0')
  })

  it('propagate mode never adopts: the root pulls the packages back', () => {
    // Drift repair runs (pnpm version:sync) treat the root as the source —
    // a stale workspace package must follow the root, never the reverse.
    for (const name of VERSION_TARGET_PACKAGE_JSONS) {
      const file = path.join(fixture, 'packages', name, 'package.json')
      const body = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }
      body.version = '9.9.9'
      fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n')
    }
    applyVersionToTargets(fixture)
    const sources = readVersionSources(fixture)
    expect(sources.root).toBe('2.0.0')
    for (const name of VERSION_TARGET_PACKAGE_JSONS) expect(sources.packages[name]).toBe('2.0.0')
  })
})
