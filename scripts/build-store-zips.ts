/**
 * M22 (milestones/M22.md) — build the store archives deterministically.
 *
 * All assembly lives in `@vexel/testkit`'s supply-chain builders (pure, unit
 * tested, byte-identical across runs — see store-zips.ts). This CLI only
 * writes bytes to `release/` and regenerates the Edge 300x300 icon.
 *
 * Run: pnpm zip:store  (after pnpm build)
 * Verify: pnpm release:verify
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
} from '../packages/testkit/src/supply-chain/store-zips.ts'

const ROOT = process.cwd()
const DIST_DIR = path.join(ROOT, 'packages/extension/dist')
const RELEASE_DIR = path.join(ROOT, 'release')
const ASSETS_DIR = path.join(ROOT, 'docs/assets')

fs.mkdirSync(RELEASE_DIR, { recursive: true })
fs.mkdirSync(ASSETS_DIR, { recursive: true })

const writeZip = (name: string, bytes: Uint8Array): string => {
  const target = path.join(RELEASE_DIR, name)
  fs.writeFileSync(target, bytes)
  return path.relative(ROOT, target)
}

// 1. Chrome & Edge ZIP (standard Chromium MV3)
const chromeRel = writeZip('vexel-extension-store.zip', buildChromeZipFromDist(DIST_DIR))
console.log('✓ Built Chrome/Edge package:', chromeRel)

// 2. Firefox AMO ZIP (manifest patched in memory — deterministic)
const firefoxRel = writeZip('vexel-extension-firefox.zip', buildFirefoxZipFromDist(DIST_DIR))
console.log('✓ Built Firefox AMO package:', firefoxRel)

// 3. Generate 300x300 Edge Partner Center icon from docs/logo.png or icon-128.png
const edgeIconOut = path.join(ASSETS_DIR, 'store-icon-300x300.png')
const srcLogo = fs.existsSync(path.join(ROOT, 'docs/logo.png'))
  ? path.join(ROOT, 'docs/logo.png')
  : path.join(ROOT, 'packages/extension/public/icons/icon-128.png')
try {
  execFileSync('sips', ['-z', '300', '300', srcLogo, '--out', edgeIconOut], { stdio: 'ignore' })
  console.log('✓ Generated Edge 300x300 icon:', path.relative(ROOT, edgeIconOut))
} catch {
  try {
    try {
      execFileSync(
        'ffmpeg',
        ['-y', '-i', srcLogo, '-vf', 'scale=300:300:flags=lanczos', edgeIconOut],
        {
          stdio: 'ignore',
        }
      )
      console.log('✓ Generated Edge 300x300 icon via ffmpeg:', path.relative(ROOT, edgeIconOut))
    } catch {
      if (!fs.existsSync(edgeIconOut)) {
        throw new Error('Neither sips, ffmpeg, nor existing store-icon-300x300.png available')
      }
      console.log('✓ Reused committed Edge 300x300 icon:', path.relative(ROOT, edgeIconOut))
    }
  } catch (err: unknown) {
    console.warn('Icon generation skipped:', err instanceof Error ? err.message : String(err))
  }
}

// 4. Firefox AMO source archive (fixed entry order + timestamps)
const sourceRel = writeZip('vexel-source-firefox.zip', buildSourceZipFromRepo(ROOT))
console.log('✓ Built Firefox AMO source archive:', sourceRel)
