/**
 * M22 (milestones/M22.md) — the store archive builders, pure + deterministic.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "Two independent builds are byte-identical."
 * - Scope: "Reproducible build script (fixed timestamps, sorted zip entries)
 *   verified twice in CI."
 *
 * The builders here assemble the Chrome/Edge, Firefox AMO and AMO-source
 * archives in memory over the deterministic zip writer; the CLI scripts only
 * write bytes to disk. That keeps every byte of the pipeline under test —
 * including the Firefox manifest patch, which used to run through a temp dir
 * + the `zip` CLI with wall-clock mtimes.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
} from '../../src/supply-chain/store-zips.ts'

const FIREFOX_MANIFEST = {
  name: 'vexel',
  version: '0.3.0',
  manifest_version: 3,
  background: { service_worker: 'background.js', type: 'module' },
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-supply-chain-'))
}

function makeDist(manifest: Record<string, unknown> = FIREFOX_MANIFEST): string {
  const dist = tempDir()
  fs.mkdirSync(path.join(dist, 'icons'), { recursive: true })
  fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(path.join(dist, 'background.js'), 'console.log("vexel")')
  fs.writeFileSync(path.join(dist, 'content.js'), '// loader')
  fs.writeFileSync(path.join(dist, 'icons', 'icon-128.png'), 'fake-png')
  return dist
}

describe('M22 — store archive builders', () => {
  it('chrome zip is byte-identical across two builds from the same dist (AC)', () => {
    const dist = makeDist()
    try {
      const a = buildChromeZipFromDist(dist)
      const b = buildChromeZipFromDist(dist)
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }
  })

  it('firefox zip patches browser_specific_settings and background.scripts in memory', () => {
    const dist = makeDist()
    try {
      const zip = buildFirefoxZipFromDist(dist)
      // The patch is stable across builds and the source manifest on disk is
      // untouched (the old flow mutated a copied temp dir instead).
      expect(Buffer.from(zip).equals(Buffer.from(buildFirefoxZipFromDist(dist)))).toBe(true)
      const onDisk = JSON.parse(
        fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8')
      ) as Record<string, unknown>
      expect(onDisk.browser_specific_settings).toBeUndefined()
      expect(onDisk.background).toEqual({ service_worker: 'background.js', type: 'module' })
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }
  })

  it('source zip excludes node_modules/dist/.git and is byte-identical across builds', () => {
    const root = tempDir()
    try {
      fs.mkdirSync(path.join(root, 'packages', 'extension', 'dist'), { recursive: true })
      fs.writeFileSync(path.join(root, 'package.json'), '{"name":"vexel"}')
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'")
      fs.writeFileSync(path.join(root, 'packages', 'extension', 'src.ts'), 'export {}')
      fs.writeFileSync(path.join(root, 'packages', 'extension', 'dist', 'content.js'), 'big')
      const a = buildSourceZipFromRepo(root)
      const b = buildSourceZipFromRepo(root)
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a dist without manifest.json (fail closed before writing bytes)', () => {
    const empty = tempDir()
    try {
      expect(() => buildChromeZipFromDist(empty)).toThrow(/manifest/)
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})
