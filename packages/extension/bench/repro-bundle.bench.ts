/**
 * M193 bench — the repro bundle's pure path.
 *
 * The DOM outline sanitizer runs per bundle build over whatever outline
 * the content side captured (worst case: a dense page section, hostile
 * attributes), the envelope build runs on the explicit Build action, and
 * the FAQ search runs per viewer refresh over the shipped corpus.
 * Budgets keep the Build action instant and the refresh invisible.
 */
import {
  buildReproBundle,
  planReproShare,
  reproFingerprint,
  sanitizeDomOutline,
} from '../src/features/repro-bundle.ts'
import { faqForGroup, searchFaq } from '../src/features/support-faq.ts'
import { groupErrors, sanitizeErrorRecord, type ErrorGroup } from '../src/features/error-capture.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// regex outline sanitizer over a 300-tag hostile outline stays far below
// a frame; the envelope build (sanitize + digest + fingerprint + JSON)
// and the corpus search land in sub-millisecond scale — the budgets pin
// that scale with headroom, never the raw measurement.
const BUDGET_SANITIZE_MS = 2
const BUDGET_BUILD_MS = 5
const BUDGET_FINGERPRINT_MS = 0.5
const BUDGET_GATE_MS = 0.05
const BUDGET_FAQ_MS = 0.5

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

// 1. the outline sanitizer (hostile: 300 tags, canaries in every content
// channel — comments, style bodies, text nodes, non-allowlisted attributes)
const hostile = Array.from(
  { length: 100 },
  (_, i) =>
    '<!-- c' +
    i +
    ' -->' +
    '<style>.s' +
    i +
    '{content:"leak' +
    i +
    '"}</style>' +
    '<div class="row" id="leak' +
    i +
    '" title="leak' +
    i +
    '"><span>leak' +
    i +
    '</span><button role="button" data-act="send" data-vexel-ui="true">Send</button></div>'
).join('')
if (hostile.includes('leak49') === false) throw new Error('fixture regression')
const sanitizeSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const outline = sanitizeDomOutline(hostile)
  if (outline.includes('leak49')) throw new Error('sanitize regression')
  sanitizeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const sanitizeP95 = percentile95(sanitizeSamples)

// 2. the envelope build over the grouped M171 view (10 groups cap)
const records = []
for (let i = 0; i < 200; i++) {
  const kind = i % 12
  records.push(
    sanitizeErrorRecord(
      {
        name: 'Error' + (kind === 0 ? '' : String(kind)),
        message: 'failure kind ' + kind + ' at turn ' + (i % 97),
        stack: 'Error: k' + kind + '\n    at fn' + kind + ' (src/f.ts:1:1)',
        scope: 'bench',
        context: { prompt: 'PROMPT-CANARY', turnCount: i },
      },
      Date.now() + i
    )
  )
}
const groups: ErrorGroup[] = groupErrors(records).slice(0, 10)
const buildSamples: number[] = []
let bundleFingerprint = ''
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const bundle = buildReproBundle({
    environment: {
      extensionVersion: '0.4.0',
      userAgent: 'fixture-agent',
      platform: 'Linux x86_64',
      locale: 'en',
    },
    domOutline: hostile,
    errors: groups,
    settings: { theme: 'dark', 'features.errorLog': true, retryLimit: 3 },
    bridgeReachable: true,
  })
  if (JSON.stringify(bundle).includes('PROMPT-CANARY')) throw new Error('bundle regression')
  bundleFingerprint = bundle.fingerprint
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const buildP95 = percentile95(buildSamples)

// 3. the fingerprint over the built envelope (the same inputs as step 2)
const bundle = buildReproBundle({
  environment: {
    extensionVersion: '0.4.0',
    userAgent: 'fixture-agent',
    platform: 'Linux x86_64',
    locale: 'en',
  },
  domOutline: hostile,
  errors: groups,
  settings: { theme: 'dark', 'features.errorLog': true, retryLimit: 3 },
  bridgeReachable: true,
})
const fingerprintSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const fp = reproFingerprint(bundle)
  if (fp !== bundleFingerprint) throw new Error('fingerprint regression')
  fingerprintSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const fingerprintP95 = percentile95(fingerprintSamples)

// 4. the share gate
const gateSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const gate = planReproShare({ confirmed: true, byteSize: bundle.byteSize })
  if (!gate.ok) throw new Error('gate regression')
  gateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const gateP95 = percentile95(gateSamples)

// 5. the FAQ search (the viewer-refresh path: the loudest group query +
// a free-text query over the shipped corpus)
const loudest = groups[0]!
const faqGroupSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const hits = faqForGroup(loudest)
  if (hits.length === 0) throw new Error('faq regression')
  faqGroupSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const faqGroupP95 = percentile95(faqGroupSamples)
const faqQuerySamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  searchFaq('bridge unreachable pairing folder storage quota')
  faqQuerySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const faqQueryP95 = percentile95(faqQuerySamples)

check('sanitizeDomOutline (300-tag hostile outline)', sanitizeP95, BUDGET_SANITIZE_MS)
check('buildReproBundle (10 groups, hostile outline, digest)', buildP95, BUDGET_BUILD_MS)
check('reproFingerprint', fingerprintP95, BUDGET_FINGERPRINT_MS)
check('planReproShare', gateP95, BUDGET_GATE_MS)
check('faqForGroup (viewer refresh)', faqGroupP95, BUDGET_FAQ_MS)
check('searchFaq (free-text over the corpus)', faqQueryP95, BUDGET_FAQ_MS)

console.log(ok ? 'M193 repro-bundle bench: all budgets ok' : 'M193 repro-bundle bench: BUDGET FAIL')
if (!ok) process.exit(1)
