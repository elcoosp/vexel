/**
 * M40 bench — the smart-paste detector pipeline.
 *
 * The detector runs on EVERY intercepted large paste (before the M39
 * pipeline); the naming plan adds the kind-tagged name on top of the M39
 * hash. Budgets keep the detection far below the 1.5 s verification
 * window so the smart-paste step can never become the bottleneck of an
 * interception. The 200 kB line is informational (measured, not gated).
 */
import { detectPaste, planPasteNaming } from '../src/features/paste-detect.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_DETECT_MS = 0.5
const BUDGET_NAME_MS = 1
const BUDGET_BIG_MS = 10

let ok = true

// 1. the corpus shapes — the realistic per-paste detection cost
const corpus = [
  '```python\ndef add(a, b):\n    return a + b\n```',
  'Traceback (most recent call last):\n  File "app.py", line 42, in handle\nValueError: bad',
  'diff --git a/src/main.ts b/src/main.ts\n--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-a\n+b',
  '2026-12-07T10:00:01Z INFO boot ok\n2026-12-07T10:00:02Z DEBUG conn\n2026-12-07T10:00:03Z WARN slow',
  '{"name": "vexel", "version": 3, "tags": ["a", "b"]}',
  'The quick brown fox jumps over the lazy dog again and again.',
  'id,name,total\n1,a,10\n2,b,20\n3,c,30',
]
const detectSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const body = corpus[i % corpus.length]
  const t0 = process.hrtime.bigint()
  const d = detectPaste(body)
  if (d.confidence < 0 || d.confidence > 1) throw new Error('detection regression')
  detectSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const detectP95 = percentile95(detectSamples)
console.log(
  '  paste detection (corpus shapes) p95: ' +
    detectP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_DETECT_MS) +
    ' ms)'
)
if (detectP95 > BUDGET_DETECT_MS) ok = false

// 2. the 200 kB lines — gated: fenceless bare-code scoring caps at 64 kB
// (falls back to the honest .txt label), the per-line probes reject on
// cheap full-content tests first, and a fence at the START wins O(1).
const loremBody = 'lorem ipsum dolor sit amet consectetur\n'.repeat(4000)
const bigT0 = process.hrtime.bigint()
const loremDetection = detectPaste(loremBody)
const bigMs = Number(process.hrtime.bigint() - bigT0) / 1e6
console.log(
  '  detection over 200 kB prose (worst case): ' +
    bigMs.toFixed(2) +
    ' ms (budget ' +
    String(BUDGET_BIG_MS) +
    ' ms)'
)
if (bigMs > BUDGET_BIG_MS) ok = false
if (loremDetection.kind !== 'prose') throw new Error('large-prose fallback regression')

const fencedBig = '```python\nprint(1)\n```\n' + loremBody
const fenceT0 = process.hrtime.bigint()
const fencedDetection = detectPaste(fencedBig)
const fenceMs = Number(process.hrtime.bigint() - fenceT0) / 1e6
console.log('  detection over 200 kB fenced (fence-first): ' + fenceMs.toFixed(2) + ' ms')
if (fencedDetection.extension !== '.py') throw new Error('large-fence extension regression')

// 3. the full naming plan (detection + threshold + sha256) — the per-paste
// decision the executor makes once.
const nameSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const body = corpus[i % corpus.length] + (i % 2 ? ' variant a' : ' variant b')
  const t0 = process.hrtime.bigint()
  const plan = await planPasteNaming(body, 65)
  if (!plan.name.startsWith('paste-')) throw new Error('naming regression')
  nameSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const nameP95 = percentile95(nameSamples)
console.log(
  '  naming plan (detect+threshold+sha256) p95: ' +
    nameP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_NAME_MS) +
    ' ms)'
)
if (nameP95 > BUDGET_NAME_MS) ok = false

if (!ok) {
  console.error('M40 paste-detect bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M40 paste-detect bench done.')
