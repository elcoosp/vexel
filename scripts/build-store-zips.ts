/**
 * M22 (milestones/M22.md) — build the store archives deterministically.
 *
 * All assembly lives in `@vexel/testkit`'s supply-chain builders (pure, unit
 * tested, byte-identical across runs — see store-zips.ts). This CLI only
 * writes bytes to `release/` and regenerates the Edge 300x300 icon.
 *
 * M28 (milestones/M28.md): the icon is resized by `@vexel/testkit`'s
 * pure-Node PNG path (png.ts) — the old `sips`/`ffmpeg` shell-outs were
 * macOS-only and sat in nested try/catch, which blocked Windows CI for any
 * release job. Run: pnpm zip:store  (after pnpm build)
 * Verify: pnpm release:verify
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  buildChromeZipFromDist,
  buildFirefoxZipFromDist,
  buildSourceZipFromRepo,
} from '../packages/testkit/src/supply-chain/store-zips.ts'
import { PngDecodeError, resizePngToEdgeIcon } from '../packages/testkit/src/supply-chain/png.ts'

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

// 3. Generate 300x300 Edge Partner Center icon — pure Node (M28), one
// linear policy: rescale the best source logo; if that is impossible,
// reuse the committed icon; only then fail the build.
const edgeIconOut = path.join(ASSETS_DIR, 'store-icon-300x300.png')
const srcLogo = fs.existsSync(path.join(ROOT, 'docs/logo.png'))
  ? path.join(ROOT, 'docs/logo.png')
  : path.join(ROOT, 'packages/extension/public/icons/icon-128.png')
const committedIcon = path.join(ASSETS_DIR, 'store-icon-300x300.png')
const generateOrReuse = (): 'generated' | 'reused' => {
  if (fs.existsSync(srcLogo)) {
    try {
      fs.writeFileSync(edgeIconOut, resizePngToEdgeIcon(new Uint8Array(fs.readFileSync(srcLogo))))
      return 'generated'
    } catch (err: unknown) {
      if (!(err instanceof PngDecodeError)) throw err
      // Unsupported source shape: fall through to the committed icon.
    }
  }
  if (!fs.existsSync(committedIcon)) {
    throw new Error(
      'cannot produce the Edge 300x300 icon: no decodable logo at ' +
        path.relative(ROOT, srcLogo) +
        ' and no committed icon to reuse'
    )
  }
  return 'reused'
}
const iconOutcome = generateOrReuse()
console.log(
  iconOutcome === 'generated'
    ? '✓ Generated Edge 300x300 icon (pure Node): ' + path.relative(ROOT, edgeIconOut)
    : '✓ Reused committed Edge 300x300 icon: ' + path.relative(ROOT, edgeIconOut)
)

// 4. Firefox AMO source archive (fixed entry order + timestamps)
const sourceRel = writeZip('vexel-source-firefox.zip', buildSourceZipFromRepo(ROOT))
console.log('✓ Built Firefox AMO source archive:', sourceRel)
