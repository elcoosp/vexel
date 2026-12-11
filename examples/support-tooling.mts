/**
 * M193 example — support tooling without the extension: the repro
 * bundle, the FAQ search and the triage engine, all pure, headless.
 *
 * Walks the four seams the milestone added, with NO DOM and NO
 * extension runtime:
 * 1. the DOM outline sanitizer — canaries planted in every content
 *    channel (comments, style bodies, text nodes, attributes) come out
 *    stripped; only tags and allowlisted structural attributes survive,
 * 2. the `vexel-repro@1` envelope — build over the M171 grouped view,
 *    the explicit share gate (confirm-required → confirmed), the stable
 *    corpus fingerprint and the reviewed Markdown twin,
 * 3. the local FAQ — deterministic search over the shipped corpus and
 *    the Doctor link routing for a bridge-scope error group,
 * 4. the triage engine — classify against the issue-template
 *    vocabulary, dedupe a backlog-shaped corpus (the ≥ 50% reduction
 *    acceptance), the SLA table and the digest dashboard.
 *
 * Run: node examples/support-tooling.mts
 */
import {
  buildReproBundle,
  planReproShare,
  renderReproBundleMarkdown,
  sanitizeDomOutline,
  serializeReproBundle,
  reproFingerprint,
} from '../packages/extension/src/features/repro-bundle.ts'
import { faqForGroup, searchFaq } from '../packages/extension/src/features/support-faq.ts'
import {
  groupErrors,
  sanitizeErrorRecord,
} from '../packages/extension/src/features/error-capture.ts'
import {
  classifyIssue,
  dedupeIssues,
  dedupeReduction,
  buildTriageDigest,
  type TriageIssue,
} from '../packages/testkit/src/support/triage.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

// 1. The outline sanitizer: every content channel is planted and every
// one of them comes out stripped (the canary discipline, headless).
const hostile = [
  '<!-- review note: PROMPT-CANARY -->',
  '<style>.leak::before { content: "STYLE-CANARY" }</style>',
  '<div class="composer" id="leak" title="TITLE-CANARY" aria-label="LABEL-CANARY">',
  '  <span>TEXT-CANARY</span>',
  '  <button role="button" data-act="send" data-vexel-ui="true">Send</button>',
  '</div>',
].join('\n')
const outline = sanitizeDomOutline(hostile)
console.log('1. outline (canaries stripped, structure kept):')
console.log(outline)
for (const canary of [
  'PROMPT-CANARY',
  'STYLE-CANARY',
  'TITLE-CANARY',
  'LABEL-CANARY',
  'TEXT-CANARY',
]) {
  if (outline.includes(canary)) throw new Error('canary survived: ' + canary)
}

// 2. The envelope: the grouped M171 view (already sanitized at capture)
// rides the bundle; the gate enforces the review discipline.
const records = []
for (let i = 0; i < 6; i++) {
  records.push(
    sanitizeErrorRecord(
      {
        name: 'TypeError',
        message: 'render failed at turn ' + i,
        stack: 'TypeError: render failed\n    at renderTurn (/home/u/secret/app.ts:3:1)',
        scope: 'repair',
        context: { prompt: 'PROMPT-CANARY', turnCount: i },
      },
      NOW + i
    )
  )
}
const repro = buildReproBundle({
  environment: {
    extensionVersion: '0.4.0',
    userAgent: 'fixture-agent',
    platform: 'Linux x86_64',
    locale: 'en',
  },
  domOutline: hostile,
  errors: groupErrors(records),
  settings: { theme: 'dark', 'features.errorLog': true, nested: { secret: '/home/u/secret' } },
  bridgeReachable: true,
})
console.log('\n2. envelope:', serializeReproBundle(repro).slice(0, 300) + ' …')
console.log(
  '   gate without confirm →',
  JSON.stringify(planReproShare({ confirmed: false, byteSize: repro.byteSize }))
)
console.log(
  '   gate with confirm    →',
  JSON.stringify(planReproShare({ confirmed: true, byteSize: repro.byteSize }))
)
const rebuild = buildReproBundle(
  {
    environment: {
      extensionVersion: '0.4.0',
      userAgent: 'fixture-agent',
      platform: 'Linux x86_64',
      locale: 'en',
    },
    domOutline: hostile,
    errors: groupErrors(records),
    settings: { theme: 'dark', 'features.errorLog': true, nested: { secret: '/home/u/secret' } },
    bridgeReachable: true,
  },
  { now: NOW + 90_000 }
)
console.log(
  '   fingerprint stable across rebuilds:',
  reproFingerprint(repro) === reproFingerprint(rebuild)
)
const markdown = renderReproBundleMarkdown(repro)
console.log('   markdown head:', markdown.split('\n').slice(0, 3).join(' | '))
for (const canary of ['PROMPT-CANARY', '/home/u/secret']) {
  if (serializeReproBundle(repro).includes(canary) || markdown.includes(canary)) {
    throw new Error('canary survived the envelope: ' + canary)
  }
}

// 3. The local FAQ: deterministic search + the Doctor routing.
console.log('\n3. searchFaq("bridge unreachable pairing") →')
for (const hit of searchFaq('bridge unreachable pairing', { limit: 3 })) {
  console.log(
    '   - ' +
      hit.entry.id +
      ' (score ' +
      String(hit.score) +
      (hit.entry.doctorCheck === undefined ? '' : ', doctor: ' + hit.entry.doctorCheck) +
      ')'
  )
}
const bridgeGroup = groupErrors([
  sanitizeErrorRecord(
    { name: 'Error', message: 'connection lost (ECONNREFUSED)', scope: 'bridge' },
    NOW
  ),
])[0]!
console.log('   faqForGroup(bridge group) →', faqForGroup(bridgeGroup)[0]!.entry.id)
console.log(
  '   searchFaq("zzzqqq unrelatedwaffle") →',
  JSON.stringify(searchFaq('zzzqqq unrelatedwaffle'))
)

// 4. The triage engine: labels, dupes, SLAs, dashboard.
const backlog: TriageIssue[] = [
  {
    id: '1',
    title: 'Repair crashes: render failed at turn N (TypeError)',
    body: 'TypeError: render failed',
    createdAt: NOW - 30_000,
  },
  {
    id: '2',
    title: 'Repair crashes: render failed at turn 47 (TypeError)',
    body: 'TypeError: render failed',
    createdAt: NOW - 20_000,
  },
  {
    id: '3',
    title: 'Repair crashes: render failed at turn 12 (TypeError)',
    body: 'TypeError: render failed',
    createdAt: NOW - 10_000,
  },
  {
    id: '4',
    title: 'Paste lost when the attachment fails',
    body: 'the paste never lands in the composer',
    createdAt: NOW - 5_000,
  },
  { id: '5', title: 'Bridge unreachable after sleep', body: 'loopback refused', createdAt: NOW },
]
console.log('\n4. classify(#5) →', JSON.stringify(classifyIssue(backlog[4]!)))
const clusters = dedupeIssues(backlog)
for (const cluster of clusters) {
  console.log(
    '   cluster: ' +
      cluster.canonical.id +
      ' (+' +
      String(cluster.duplicates.length) +
      ' dupes, similarity ' +
      cluster.similarity.toFixed(2) +
      ')'
  )
}
console.log('   dedupeReduction:', dedupeReduction(backlog).toFixed(2), '(acceptance ≥ 0.5)')
console.log('\n' + buildTriageDigest(backlog, { now: NOW }).split('\n').slice(0, 10).join('\n'))
console.log('… (the digest continues to the SLA-stamped rows)')
