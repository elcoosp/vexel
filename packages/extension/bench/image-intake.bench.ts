/**
 * M130 budget bench (milestones/M130.md).
 *
 * The acceptance criteria pinned here (quoted verbatim): "OCR accuracy
 * ≥ 95% on clean code screenshots." (re-measured over the eval corpus) and
 * the M48 budget class the OCR flow must respect — the recognition runs
 * inside the screenshot attach gesture, so a full code screenshot must
 * recognize in milliseconds, and the blur kernel (the attach path's pixel
 * destruction) must stay far under the 1 s attach budget at the largest
 * region a user blurs.
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. sniffImageDimensions over a PNG header — the intake seam entry,
 * 2. planImageDownscale — the large-image decision,
 * 3. blurRegionRgba over a 512x512 region (the worst realistic blur),
 * 4. recognize over a 60-line code screenshot (~1.9 MP at scale 2) — the
 *    preview's latency,
 * 5. runOcrEval over the 5-frame corpus — the CI gate replay.
 *
 * Budgets: sniff ≤ 0.05 ms p95, downscale ≤ 0.05 ms p95, blur 512² ≤ 30 ms
 * p95, recognize 60-line frame ≤ 60 ms p95, corpus eval ≤ 150 ms p95 — and
 * the eval accuracy must stay ≥ 0.95 (the acceptance, re-measured).
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/image-intake.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  blurRegionRgba,
  planImageDownscale,
  recognize,
  renderTextToRgba,
  runOcrEval,
  sniffImageDimensions,
} from '../src/features/image-intake.ts'

const ITERATIONS = 200

// The eval corpus (the acceptance's code screenshots).
const CORPUS_LINES: string[][] = [
  [
    'const ports = { rpc: 49152 }',
    'export function boot() {',
    '  const cfg = loadConfig()',
    '  return cfg.ready',
    '}',
  ],
  [
    'def deploy(target):',
    '    archive = build_store_zip(target)',
    '    if archive.size > LIMIT:',
    '        raise ValueError("too large")',
    '    return upload(archive)',
  ],
  [
    'fn main() -> Result<(), Error> {',
    '    let cfg = Config::load("vexel.toml")?;',
    '    let host = Host::allowlist(cfg.hosts);',
    '    host.serve(49152)',
    '}',
  ],
  [
    'SELECT id, path FROM files',
    "WHERE ext = '.ts' AND size < 4096",
    'ORDER BY mtime DESC',
    'LIMIT 20;',
  ],
  [
    'for (const turn of model.turns) {',
    '  if (turn.complete) continue',
    '  blocks.push(...turn.blocks)',
    '}',
    '// 100% local, no telemetry',
  ],
]

const evalFrames = CORPUS_LINES.map((lines, i) => ({
  lines,
  image: renderTextToRgba(lines, { fontScale: i % 2 === 0 ? 1 : 2, softEdges: i % 3 === 0 }),
}))

// The 60-line worst-case frame (~1.9 MP at scale 2).
const bigLines: string[] = []
for (let i = 0; i < 60; i++) {
  bigLines.push(
    '  const item' + String(i) + ' = { port: 49152, host: "loopback", retry: 3 }; // keep'
  )
}
const bigFrame = renderTextToRgba(bigLines, { fontScale: 2, softEdges: true })

const pngBytes = new Uint8Array(24)
pngBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
new DataView(pngBytes.buffer).setUint32(16, 2048)
new DataView(pngBytes.buffer).setUint32(20, 1536)

const blurFrame = renderTextToRgba(['x'], { fontScale: 2, padding: 260 })
const blurRect = { x: 4, y: 4, width: 512, height: 512 }

// Warm-up.
for (let i = 0; i < 10; i++) {
  sniffImageDimensions(pngBytes)
  planImageDownscale({ width: 4000, height: 2000 })
  blurRegionRgba(
    Uint8ClampedArray.from(blurFrame.rgba),
    blurFrame.width,
    blurFrame.height,
    blurRect
  )
  recognize(bigFrame)
  runOcrEval(evalFrames)
}

const sniffSamples: number[] = []
const downscaleSamples: number[] = []
const blurSamples: number[] = []
const recognizeSamples: number[] = []
const evalSamples: number[] = []

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  sniffImageDimensions(pngBytes)
  sniffSamples.push(performance.now() - t0)

  t0 = performance.now()
  planImageDownscale({ width: 4000, height: 2000 })
  downscaleSamples.push(performance.now() - t0)

  const scratch = Uint8ClampedArray.from(blurFrame.rgba)
  t0 = performance.now()
  blurRegionRgba(scratch, blurFrame.width, blurFrame.height, blurRect)
  blurSamples.push(performance.now() - t0)

  t0 = performance.now()
  recognize(bigFrame)
  recognizeSamples.push(performance.now() - t0)

  t0 = performance.now()
  runOcrEval(evalFrames)
  evalSamples.push(performance.now() - t0)
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const sniffP95 = p95(sniffSamples)
const downscaleP95 = p95(downscaleSamples)
const blurP95 = p95(blurSamples)
const recognizeP95 = p95(recognizeSamples)
const evalP95 = p95(evalSamples)
const accuracy = runOcrEval(evalFrames).accuracy

console.log('M130 image-intake bench:')
console.log(
  '  sniff (PNG header)                    :',
  sniffP95.toFixed(4),
  'ms  (budget <= 0.05)'
)
console.log(
  '  downscale plan                        :',
  downscaleP95.toFixed(4),
  'ms  (budget <= 0.05)'
)
console.log('  blur 512x512 region (3 passes)        :', blurP95.toFixed(4), 'ms  (budget <= 30)')
console.log(
  '  recognize 60-line frame (~1.9 MP)     :',
  recognizeP95.toFixed(4),
  'ms  (budget <= 60)'
)
console.log('  eval replay (5 corpus frames)         :', evalP95.toFixed(4), 'ms  (budget <= 150)')
console.log(
  '  corpus line accuracy                  :',
  (accuracy * 100).toFixed(1) + '%  (acceptance >= 95%)'
)

if (sniffP95 > 0.05)
  throw new Error('sniff p95 exceeded the 0.05 ms budget: ' + sniffP95.toFixed(4))
if (downscaleP95 > 0.05)
  throw new Error('downscale p95 exceeded the 0.05 ms budget: ' + downscaleP95.toFixed(4))
if (blurP95 > 30) throw new Error('blur p95 exceeded the 30 ms budget: ' + blurP95.toFixed(4))
if (recognizeP95 > 60)
  throw new Error('recognize p95 exceeded the 60 ms budget: ' + recognizeP95.toFixed(4))
if (evalP95 > 150)
  throw new Error('eval replay p95 exceeded the 150 ms budget: ' + evalP95.toFixed(4))
if (accuracy < 0.95)
  throw new Error('corpus accuracy fell below the 95% acceptance: ' + String(accuracy))
console.log('M130 image-intake bench: budgets OK')
