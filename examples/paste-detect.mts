/**
 * M40 example — Smart paste: content-type detection, naming, preview, undo.
 *
 * Walks the pure seams the milestone added, with NO DOM:
 * 1. the detector pipeline — kind + language + confidence per signal
 *    (fence tags, JSON validity, stack traces, diffs, logs, url lists,
 *    tables, bare-code tokens),
 * 2. the M40 filename strategy — `paste-<kind>[-<language>]-<shortid>.<ext>`
 *    with the extension preserved for code,
 * 3. the threshold decision — `input.smartPasteConfidence` percent; below
 *    it (and at 0 = off) the M39 `paste-<8hex>.txt` scheme stays,
 * 4. the preview payload the chip renders (first lines, bytes, tokens).
 *
 * The executor (`features/file-upload.ts`) mounts the preview chip and
 * holds the undo window on a real page; `test/dom/paste-chip.test.ts`
 * pins "Undo restores exact original text".
 *
 * Run: node examples/paste-detect.mts
 */
import { detectPaste, planPasteNaming } from '../packages/extension/src/features/paste-detect.ts'
import { estimateTokens } from '../packages/core/src/index.ts'

const samples: Array<[string, string]> = [
  ['fenced python', '```python\ndef add(a, b):\n    return a + b\n```'],
  [
    'stack trace (js)',
    'TypeError: boom\n    at render (bundle.js:1204:19)\n    at mount (bundle.js:88:3)',
  ],
  [
    'unified diff',
    'diff --git a/main.ts b/main.ts\n--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-a\n+b',
  ],
  [
    'service log',
    '2026-12-07T10:00:01Z INFO boot\n2026-12-07T10:00:02Z DEBUG conn\n2026-12-07T10:00:03Z WARN slow',
  ],
  ['bare JSON', '{"name": "vexel", "version": 3}'],
  ['url list', 'https://example.com/a\nhttps://example.com/b\nhttps://example.com/c'],
  ['csv table', 'id,name,total\n1,a,10\n2,b,20\n3,c,30'],
  ['plain prose', 'A quiet paragraph about weekend plans and the weather report.'],
]

console.log('1. detect(content) → kind · language · confidence · extension')
for (const [label, body] of samples) {
  const d = detectPaste(body)
  const lang = d.language ? ' · ' + d.language : ''
  console.log(
    '   ' +
      label.padEnd(16) +
      '→ ' +
      d.kind +
      lang +
      ' @ ' +
      Math.round(d.confidence * 100) +
      '%' +
      ' · ' +
      d.extension
  )
}

console.log(
  '\n2. planPasteNaming(content, thresholdPercent) — the M40 name vs the M39 .txt fallback'
)
for (const body of ['```python\nprint(1)\n```', 'A quiet paragraph about weekend plans.']) {
  const smart = await planPasteNaming(body, 65)
  const plain = await planPasteNaming(body, 0)
  console.log('   threshold 65 → ' + smart.name + (smart.smart ? '  (smart)' : '  (fallback)'))
  console.log('   threshold  0 → ' + plain.name + (plain.smart ? '  (smart)' : '  (fallback)'))
}

console.log('\n3. the preview payload the chip renders')
const demo = samples[0]![1]
const d = detectPaste(demo)
const tokens = estimateTokens(demo)
console.log('   first line  : ' + (demo.split('\n')[0] ?? ''))
console.log(
  '   meta        : ' +
    demo.length +
    ' B · ~' +
    tokens +
    ' tokens · ' +
    Math.round(d.confidence * 100) +
    '% match'
)
console.log('\nThe undo window (chip actions Undo / Paste inline) lives in features/paste-chip.ts.')
