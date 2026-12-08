/**
 * M105 example — the on-device AI capability layer without a browser.
 *
 * Drives the pure decision tables the background routes and the model
 * manager share: the typed capability matrix over both built-in AI
 * vocabulary generations, the unified planAiRun degradation table
 * ("Every AI feature degrades gracefully when no model is available" —
 * acceptance criterion 1), the consent-gated download ("Downloads require
 * explicit consent and show size" — acceptance criterion 2), the resource
 * governor, and the bundled local engine's summarize ("Egress test proves
 * no network calls during inference" — acceptance criterion 3, enforced by
 * the unit suite's static scan + zero-fetch run).
 *
 * Run: node examples/ai-capability.mts
 */
import {
  decideGovernor,
  detectCapabilities,
  planAiRun,
  planModelDownload,
  shouldIdleUnload,
  verifyModelRecord,
  type AiApiId,
  type AiModelRecord,
} from '../packages/extension/src/features/ai-capability.ts'
import { runExtractiveEngine } from '../packages/extension/src/features/ai-engine.ts'

const APIS: AiApiId[] = ['summarizer', 'writer', 'rewriter', 'prompt']

// 1. Detection: a Chrome-like surface (legacy vocabulary on the Prompt API)
//    and a Firefox-like surface (no built-in AI at all).
const chromeLike = detectCapabilities(
  {
    summarizer: 'available',
    writer: 'downloadable',
    rewriter: 'unavailable',
    prompt: 'readily', // legacy vocabulary → available
  },
  { available: true }
)
const firefoxLike = detectCapabilities(
  Object.fromEntries(APIS.map((api) => [api, 'no'])), // legacy 'no' → unavailable
  { available: true }
)

console.log('— capability matrix (Chrome-like) —')
for (const api of APIS) {
  const cap = chromeLike[api]!
  console.log(`  ${api}: ${cap.state} → engine: ${cap.engine}`)
}
console.log('— capability matrix (Firefox-like) —')
for (const api of APIS) {
  const cap = firefoxLike[api]!
  console.log(`  ${api}: ${cap.state} → engine: ${cap.engine}`)
}

// 2. The unified run plan: native when available, bundled engine on a
//    browser without one, typed degradations otherwise.
const env = (capabilities: typeof chromeLike, enabled = true) => ({
  enabled,
  capabilities,
  fallback: { available: true },
  governor: decideGovernor({ battery: { level: 0.8, charging: false }, saveData: false }),
})
console.log('— planAiRun —')
console.log(
  '  Chrome, summarize:',
  planAiRun({ task: 'summarize', input: 'hello' }, env(chromeLike))
)
console.log(
  '  Firefox, summarize:',
  planAiRun({ task: 'summarize', input: 'hello' }, env(firefoxLike))
)
console.log(
  '  Firefox, write:',
  planAiRun({ task: 'write', input: 'hello' }, env(firefoxLike)),
  '(no Writer, no fallback for write)'
)
console.log(
  '  opt-in off:',
  planAiRun({ task: 'summarize', input: 'hello' }, env(chromeLike, false))
)

// 3. The consent-gated download: both gates, independently.
const nativeModel: AiModelRecord = {
  id: 'native:summarizer',
  kind: 'native',
  api: 'summarizer',
  label: 'Built-in Summarizer model',
  state: 'registered',
  bytes: null, // the browser reports its own size at install time
  sha256: null,
  updatedAt: 0,
}
console.log('— downloads —')
console.log(
  '  no consent:',
  planModelDownload(nativeModel, { consent: false, sizeDisplayed: true })
)
console.log(
  '  size not shown:',
  planModelDownload(nativeModel, { consent: true, sizeDisplayed: false })
)
console.log(
  '  consented + size shown:',
  planModelDownload(nativeModel, { consent: true, sizeDisplayed: true }).ok
)
console.log('  verify:', verifyModelRecord(nativeModel, null))

// 4. The resource governor + idle unload.
console.log('— governor —')
console.log(
  '  battery 18% not charging:',
  decideGovernor({ battery: { level: 0.18, charging: false }, saveData: false })
)
console.log('  data saver:', decideGovernor({ battery: null, saveData: true }))
console.log(
  '  idle 120 s:',
  shouldIdleUnload({ lastUsedAt: 0, now: 120_000, idleUnloadMs: 120_000, busy: false })
)

// 5. The bundled local engine (the fallback that keeps summarize working
//    everywhere) — deterministic, local, no network.
const doc =
  'Vexel makes AI chat a first-class local developer tool. The observer hub ' +
  'schedules dirty roots per frame. Lanes decide priority for features. ' +
  'Storage stays in the extension origin. The adapter is the only DOM authority.'
const summary = runExtractiveEngine({ task: 'summarize', input: doc, maxSentences: 2 })
if (summary.ok) {
  console.log('— bundled engine summarize —')
  console.log('  kept', summary.sentencesKept, 'of', summary.sentencesTotal, 'sentences:')
  console.log('  ', summary.text)
}
