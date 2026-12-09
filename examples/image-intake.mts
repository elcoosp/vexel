/**
 * M130 example — image intake OCR without a browser.
 *
 * Drives the pure seam the crop overlay, the preview card and the attach
 * path share: the image sniffing (PNG/JPEG header dimensions), the large-
 * image downscale plan ("Large image downscale."), the irreversible blur
 * kernel ("Blur tool irreversibly removes pixels." — the marker pixels
 * cease to exist), the annotation → recognition contract (blurred regions
 * are EXCLUDED from the text the OCR sees), the bundled engine's
 * recognition over a rendered code screenshot ("OCR accuracy ≥ 95% on
 * clean code screenshots." — measured by runOcrEval and the bench), the
 * diagram description, and the attach decision (text / image / both).
 *
 * Run: node examples/image-intake.mts
 */
import {
  blurRegionRgba,
  buildOcrPreviewText,
  describeDiagramCapture,
  OCR_ENGINES,
  planImageDownscale,
  planOcrAttach,
  planOcrRegions,
  planOcrRun,
  recognize,
  renderTextToRgba,
  runOcrEval,
  sniffImageDimensions,
} from '../packages/extension/src/features/image-intake.ts'

console.log('== M130 image intake ==')

// 1. "All local." — the engine registry: one bundled tier, the WASM tier
// stays maintainer-gated (ROADMAP §11.7).
console.log(
  'engines:',
  OCR_ENGINES.map((e) => e.id + (e.available ? ' (available)' : ' (maintainer-gated)'))
)

// 2. Sniffing + downscale ("Large image downscale.").
const png = new Uint8Array(24)
png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
new DataView(png.buffer).setUint32(16, 4000)
new DataView(png.buffer).setUint32(20, 2000)
console.log('sniff:', sniffImageDimensions(png))
console.log('downscale:', planImageDownscale({ width: 4000, height: 2000 }))

// 3. The run gate (opt-in × gesture × the M105 governor).
console.log(
  'run (opt-in+gesture):',
  planOcrRun({
    enabled: true,
    gesture: true,
    governor: { battery: null, saveData: false },
    megapixels: 1.2,
  })
)
console.log(
  'run (opt-in off)   :',
  planOcrRun({
    enabled: false,
    gesture: true,
    governor: { battery: null, saveData: false },
    megapixels: 1.2,
  })
)

// 4. A code screenshot: rendered with the template font, recognized by the
// bundled engine — the eval corpus shape.
const codeLines = [
  'const ports = { rpc: 49152 }',
  'export function boot() {',
  '  const cfg = loadConfig()',
  '  return cfg.ready',
  '}',
]
const shot = renderTextToRgba(codeLines, { fontScale: 2, softEdges: true })
const res = recognize(shot)
console.log('\nrecognized:')
console.log(buildOcrPreviewText(res.lines))

// 5. The eval gate ("OCR accuracy ≥ 95% on clean code screenshots.").
const corpus = [
  ['def deploy(target):', '    archive = build_store_zip(target)', '    return upload(archive)'],
  ['SELECT id, path FROM files', 'ORDER BY mtime DESC'],
]
const evalRes = runOcrEval(
  corpus.map((lines, i) => ({
    lines,
    image: renderTextToRgba(lines, { fontScale: i === 0 ? 2 : 1 }),
  }))
)
console.log(
  '\neval accuracy:',
  (evalRes.accuracy * 100).toFixed(1) + '% over',
  evalRes.linesTotal,
  'lines'
)

// 6. Annotations integrate: a blurred region is excluded from recognition
// AND destroyed in the pixels ("Blur tool irreversibly removes pixels.").
const blurRect = { x: 0, y: 0, width: shot.width, height: 30 }
const plan = planOcrRegions(shot.width, shot.height, [
  { kind: 'blur', rect: blurRect },
  { kind: 'arrow', rect: { x: 10, y: 40, width: 30, height: 30 } },
])
console.log('\nregions after blur:', JSON.stringify(plan.regions))

// The marker check: a lone red pixel under the blur ceases to exist.
const markerFrame = renderTextToRgba(['MARKER'], { fontScale: 2, padding: 6 })
const markerAt = (12 * markerFrame.width + 12) * 4
markerFrame.rgba[markerAt] = 255
markerFrame.rgba[markerAt + 1] = 0
markerFrame.rgba[markerAt + 2] = 0
blurRegionRgba(markerFrame.rgba, markerFrame.width, markerFrame.height, {
  x: 0,
  y: 0,
  width: markerFrame.width,
  height: markerFrame.height,
})
let redLeft = false
for (let i = 0; i < markerFrame.rgba.length; i += 4) {
  if (
    markerFrame.rgba[i] === 255 &&
    markerFrame.rgba[i + 1] === 0 &&
    markerFrame.rgba[i + 2] === 0
  ) {
    redLeft = true
  }
}
console.log('marker survives the blur:', redLeft)

// 7. The diagram description is honest — labels only, no invented structure.
const diagram = describeDiagramCapture(res.lines.slice(0, 2), {
  width: shot.width * 4,
  height: shot.height,
})
console.log('diagram:', diagram)

// 8. The attach decision ("attach text and/or image.").
console.log('attach text:', planOcrAttach('text'))
console.log('attach both:', planOcrAttach('both'))
