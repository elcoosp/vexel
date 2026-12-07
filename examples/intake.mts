/**
 * M48 example — Rich intake: drag-drop, folders, images, screenshots.
 *
 * Walks the pure seams the milestone added, with NO DOM and NO chrome:
 * 1. the drop type routing — text/code attach, archives and executables
 *    rejected with their explanation slugs (fail-closed by default),
 * 2. the 100-file drop plan — the budget packing that keeps "Dropping 100
 *    files respects budget and shows a plan" true, with the structured
 *    totals the drop toast renders,
 * 3. the folder plan — the bounded File System Access traversal that feeds
 *    the M43 planner (one budgeted context document per dropped folder),
 * 4. the EXIF stripper — real hand-built JPEG/PNG/WebP buffers before and
 *    after the metadata pass,
 * 5. the clipboard normalization policy and the screenshot crop math.
 *
 * The DOM executor (`features/intake-drop.ts`) mounts the drop zone, walks
 * the real entries and renders the localized plan; the byte-level and
 * budget-level contracts shown here are what it runs on.
 *
 * Run: node examples/intake.mts
 */
import {
  buildScreenshotFileName,
  classifyIntake,
  computeCropRect,
  planClipboardImage,
  planFolderIntake,
  planIntakeBatch,
  stripImageExif,
  type FolderEntrySpec,
  type IntakeItemSpec,
} from '../packages/extension/src/features/intake.ts'

console.log('1. drop type routing (text/code/image attach · archive/executable reject)')
const routed: Array<[string, string | null]> = [
  ['notes.md', 'text/markdown'],
  ['run.py', null],
  ['shot.png', 'image/png'],
  ['bundle.zip', 'application/zip'],
  ['tool.exe', 'application/x-msdownload'],
  ['mystery.xyz', null],
]
for (const [name, mime] of routed) {
  const d = classifyIntake({ name, mime, bytes: 2048 })
  console.log(
    '   ' + name.padEnd(12) + '→ ' + d.kind.padEnd(10) + ' ' + d.action + ' (' + d.reason + ')'
  )
}

console.log('\n2. the 100-file drop plan against a 6000-token budget')
const items: IntakeItemSpec[] = Array.from({ length: 100 }, (_, i) => ({
  name: 'src/file-' + String(i) + '.ts',
  mime: null,
  bytes: 4096,
  content: 'export const value = ' + String(i) + '\n' + 'const details = "…"\n'.repeat(96),
}))
const plan = planIntakeBatch(items, { tokenBudget: 6000 })
console.log(
  '   accepted ' +
    plan.accepted.length +
    ' · rejected ' +
    plan.rejected.length +
    ' · tokens ' +
    plan.totals.tokens +
    ' / ' +
    plan.totals.tokenBudget +
    ' · warn ' +
    String(plan.totals.warn) +
    ' · over ' +
    String(plan.totals.over) +
    ' (never true — the plan packs)'
)
console.log('   first reject: ' + plan.rejected[0]?.name + ' (' + plan.rejected[0]?.reason + ')')

console.log('\n3. folder drop planning (bounded, binary-skipping, M43-ready)')
const entries: FolderEntrySpec[] = [
  { path: 'proj/src/a.ts', depth: 2, bytes: 1200, isFile: true, mime: null },
  { path: 'proj/src/deep/b.py', depth: 3, bytes: 900, isFile: true, mime: null },
  { path: 'proj/assets/logo.png', depth: 2, bytes: 40_000, isFile: true, mime: 'image/png' },
  { path: 'proj/dist', depth: 1, bytes: 0, isFile: false, mime: null },
  { path: 'proj/vendor.so', depth: 2, bytes: 100, isFile: true, mime: null },
]
const folder = planFolderIntake(entries)
console.log('   candidates: ' + folder.candidates.map((c) => c.path).join(', '))
console.log('   skipped: ' + folder.skipped.map((s) => s.path + ' (' + s.reason + ')').join(', '))
console.log('   → planContext(folder.candidates, plan, io) attaches ONE folder-<name>-<hash>.md')

console.log('\n4. EXIF stripping (hand-built containers)')
function jpegWithExif(payload: string): Uint8Array {
  const exifPayload = 'Exif\u0000\u0000' + payload
  const bytes = [
    0xff,
    0xd8,
    0xff,
    0xe1,
    (exifPayload.length + 2) >> 8,
    (exifPayload.length + 2) & 0xff,
    ...[...exifPayload].map((c) => c.charCodeAt(0)),
    0xff,
    0xc4,
    0x00,
    0x05,
    0x00,
    0x01,
    0x00,
    0xff,
    0xda,
    0x00,
    0x08,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
    0x7a,
    0xff,
    0xd9,
  ]
  return new Uint8Array(bytes)
}
const dirty = jpegWithExif('MM\u0000*\u0000\u0000\u0000\u0008\u0000\u0001\u011a\u0000\u0005')
const cleaned = stripImageExif(dirty)
console.log(
  '   jpeg: kept ' +
    cleaned?.bytes.length +
    ' of ' +
    dirty.length +
    ' bytes · segments removed ' +
    cleaned?.removedSegments +
    ' · still a JPEG: ' +
    String(cleaned?.bytes[0] === 0xff && cleaned?.bytes[1] === 0xd8)
)

console.log('\n5. clipboard policy + screenshot crop math')
for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
  const p = planClipboardImage(mime)
  console.log('   ' + mime.padEnd(11) + '→ ' + p?.targetMime + ' (' + p?.transform + ')')
}
const rect = computeCropRect(3840, 2160, { x: 3700, y: 2100, width: 400, height: 300 })
console.log('   crop 3700,2100 400x300 on 3840x2160 → ' + JSON.stringify(rect))
console.log('   screenshot name: ' + buildScreenshotFileName(1765097730000))
