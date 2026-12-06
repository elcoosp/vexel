/**
 * M30 (milestones/M30.md) — gallery build + the library size budget.
 *
 * "Library ≤ 12 kB gz for the set used on the first screen." The gallery
 * bundle contains ALL twelve primitives (a strict superset of any
 * first-screen subset), so the budget is enforced on the whole library:
 * if the full set fits, every subset does. Build output goes to
 * packages/testkit/dist-gallery/ (gitignored build artifact).
 *
 * Run: node packages/testkit/src/gallery/build.ts  (also wired as
 * `pnpm gallery:build`; the browser suite builds on demand).
 */
import { gzipSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'vite'

const HERE = import.meta.dirname
const OUT_DIR = path.resolve(HERE, '../../dist-gallery')
// M30 budget, enforced on the FULL primitive set (strict superset of the
// first-screen subset the plan's criterion names).
const LIBRARY_MAX_GZ = 12 * 1024

export interface GalleryBuildResult {
  bundlePath: string
  bytesRaw: number
  bytesGz: number
}

export async function buildGallery(): Promise<GalleryBuildResult> {
  await build({
    root: HERE,
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir: OUT_DIR,
      emptyOutDir: true,
      lib: {
        entry: path.resolve(HERE, 'gallery-entry.ts'),
        name: 'VexelGallery',
        formats: ['iife'],
        fileName: () => 'gallery-bundle.js',
      },
      rollupOptions: {
        output: {
          // One self-contained file the static server can hand out.
          inlineDynamicImports: true,
        },
      },
    },
  })
  const bundlePath = path.join(OUT_DIR, 'gallery-bundle.js')
  // The static page ships alongside the bundle (the server serves OUT_DIR).
  fs.copyFileSync(path.resolve(HERE, 'gallery.html'), path.join(OUT_DIR, 'gallery.html'))
  const bytesRaw = fs.statSync(bundlePath).size
  const bytesGz = gzipSync(fs.readFileSync(bundlePath)).length
  return { bundlePath, bytesRaw, bytesGz }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === import.meta.url.replace(/^file:\/\//, '')
if (isMain) {
  const result = await buildGallery()
  const kB = (n: number): string => (n / 1024).toFixed(2) + ' kB'
  console.log('gallery bundle: ' + kB(result.bytesRaw) + ' raw, ' + kB(result.bytesGz) + ' gz')
  if (result.bytesGz > LIBRARY_MAX_GZ) {
    console.error(
      '[size] @vexel/ui library over budget: ' +
        kB(result.bytesGz) +
        ' gz > 12 kB gz (M30 acceptance).'
    )
    process.exit(1)
  }
  console.log('library size budget OK (≤ 12 kB gz for the full set).')
}
