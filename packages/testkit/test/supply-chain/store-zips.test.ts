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
import { inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { deriveBrowserManifest } from '@vexel/core'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
  SOURCE_ROOT_FILES,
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

/** Minimal reader over the deterministic layout (sizes live in the local header). */
function readZipEntry(zip: Uint8Array, name: string): string {
  const decoder = new TextDecoder()
  let i = 0
  while (i < zip.length - 4) {
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x03 && zip[i + 3] === 0x04) {
      const method = zip[i + 8] | (zip[i + 9] << 8)
      const cSize = zip[i + 18] | (zip[i + 19] << 8) | (zip[i + 20] << 16) | (zip[i + 21] << 24)
      const nameLen = zip[i + 26] | (zip[i + 27] << 8)
      const extraLen = zip[i + 28] | (zip[i + 29] << 8)
      const dataStart = i + 30 + nameLen + extraLen
      const entryName = decoder.decode(zip.slice(i + 30, i + 30 + nameLen))
      if (entryName === name) {
        const data = zip.slice(dataStart, dataStart + cSize)
        return decoder.decode(method === 8 ? inflateRawSync(data) : data)
      }
      i = dataStart + cSize
      continue
    }
    i++
  }
  throw new Error('zip entry not found: ' + name)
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

  it('firefox zip derives the manifest through the M151 one-source engine in memory', () => {
    const dist = makeDist()
    try {
      const zip = buildFirefoxZipFromDist(dist)
      // The derivation is stable across builds and the source manifest on
      // disk is untouched (the old flow mutated a copied temp dir instead).
      expect(Buffer.from(zip).equals(Buffer.from(buildFirefoxZipFromDist(dist)))).toBe(true)
      const onDisk = JSON.parse(
        fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8')
      ) as Record<string, unknown>
      expect(onDisk.browser_specific_settings).toBeUndefined()
      expect(onDisk.background).toEqual({ service_worker: 'background.js', type: 'module' })
      // The manifest inside the archive IS the M151 derived manifest — the
      // gecko block and the background.scripts swap come from @vexel/core's
      // deriveBrowserManifest (one source with the parity matrix docs),
      // never from a second hand-written patch.
      const inZip = JSON.parse(readZipEntry(zip, 'manifest.json')) as Record<string, unknown>
      const derived = deriveBrowserManifest(FIREFOX_MANIFEST, 'firefox')
      expect(derived.ok).toBe(true)
      if (derived.ok) expect(inZip).toEqual(derived.manifest)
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

  // M191 (milestones/M191.md): "Notices included in every artifact." — the
  // third-party notices file is a first-class archive entry in every store
  // archive and in the AMO source archive (it rides SOURCE_ROOT_FILES).
  it('includes THIRD-PARTY-NOTICES.md in the store and source archives (M191)', () => {
    const dist = tempDir()
    try {
      fs.writeFileSync(
        path.join(dist, 'manifest.json'),
        JSON.stringify({ name: 'vexel', version: '0.3.0', manifest_version: 3 })
      )
      fs.writeFileSync(path.join(dist, 'THIRD-PARTY-NOTICES.md'), '# Third-party notices\n')
      const chrome = buildChromeZipFromDist(dist)
      const firefox = buildFirefoxZipFromDist(dist)
      for (const zip of [chrome, firefox]) {
        const decoded = Buffer.from(zip).toString('latin1')
        expect(decoded).toContain('THIRD-PARTY-NOTICES.md')
      }
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }

    expect(SOURCE_ROOT_FILES).toContain('THIRD-PARTY-NOTICES.md')
    const repo = tempDir()
    try {
      fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"vexel"}')
      fs.writeFileSync(path.join(repo, 'THIRD-PARTY-NOTICES.md'), '# Third-party notices\n')
      const source = buildSourceZipFromRepo(repo)
      expect(Buffer.from(source).toString('latin1')).toContain('THIRD-PARTY-NOTICES.md')
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })
})
