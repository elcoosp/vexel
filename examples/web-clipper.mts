/**
 * M129 example — the web clipper without a browser.
 *
 * Drives the pure seam the background command handler, the preview card
 * and the attach path share: the readability block filter over a hostile
 * page's raw blocks (cookie banner, nav, share rails dropped; semantic
 * blocks kept), the source-URL + timestamp header ("Source URL and
 * timestamp header."), the sensitive-site heuristic with its confirmation
 * gate ("Sensitive-site heuristic warns.", "Respect sensitive page
 * warnings (banking, email) with confirmation."), the gesture rule ("Only
 * runs on user gesture.") and the M18 outbound secret policy composition
 * (warn / redact / block over the EDITED text).
 *
 * Run: node examples/web-clipper.mts
 */
import {
  buildClipMarkdown,
  normalizeClipOutline,
  planClipPresent,
  planClipRun,
  sensitiveSiteVerdict,
  type ClipRawBlock,
  type ClipRawOutline,
} from '../packages/extension/src/features/web-clipper.ts'

const NOW = Date.UTC(2029, 7, 9, 15, 30, 0)

console.log('== M129 web clipper ==')

// The raw outline the in-page harvester produces (background/clipper-net.ts
// harvestClipOutline) — a hostile docs page.
const raw: ClipRawOutline = {
  title: 'Deploy guide',
  blocks: [
    { kind: 'heading', level: 1, text: 'Deploy guide' },
    { kind: 'para', text: 'We use cookies to improve your experience. Accept all?' },
    { kind: 'para', text: 'Build the bundle and ship the archive to the store.' },
    { kind: 'li', text: 'Run the doctor first.' },
    { kind: 'li', text: 'Pin the version tag.' },
    { kind: 'pre', text: 'pnpm zip:store\nls release/' },
    { kind: 'para', text: 'Subscribe to our newsletter to get the latest posts.' },
    { kind: 'quote', text: 'The release carries SBOM + provenance.' },
  ] satisfies ClipRawBlock[],
}

// 1. Normalize + filter: the junk noise never reaches the preview.
const outline = normalizeClipOutline(raw, {
  sourceUrl: 'https://docs.example.com/deploy',
  capturedAt: NOW,
})
console.log('filtered blocks:', outline.blocks.map((b) => b.kind).join(', '))

// 2. Build the clip document — header lines + semantic markdown.
const markdown = buildClipMarkdown(outline, {
  sourceUrl: 'https://docs.example.com/deploy',
  capturedAt: NOW,
})
console.log('\n' + markdown)

// 3. The sensitive-site heuristic — a banking URL warns, a docs URL passes.
console.log('docs verdict:', sensitiveSiteVerdict('https://docs.example.com/deploy'))
console.log('bank verdict:', sensitiveSiteVerdict('https://secure.mybank.example.com/account'))

// 4. The present gate (the background → card hand-off): gesture + content.
const present = planClipPresent({
  gesture: true,
  hasBlocks: outline.blocks.length > 0,
  sensitiveReason: null,
})
console.log('present:', present)

// 5. The run decision table — gesture rule, sensitive confirm, and the M18
// outbound policy over the EDITED text.
const base = {
  gesture: true,
  sensitiveReason: null,
  confirmedSensitive: false,
  markdown,
  secretMode: 'warn',
} as const
console.log('no gesture   :', planClipRun({ ...base, gesture: false }))
console.log('bank, no ok  :', planClipRun({ ...base, sensitiveReason: 'banking' }))
console.log(
  'bank, ok     :',
  planClipRun({ ...base, sensitiveReason: 'banking', confirmedSensitive: true }).ok
)

// 6. The secret policy over the edited text (assembled tokens, the M18
// fixture style).
const leaky = markdown + '\nkey: ' + ['AKIAQZXD', '4PLNK7ZJBOC2'].join('') + '\n'
for (const secretMode of ['warn', 'redact', 'block'] as const) {
  const plan = planClipRun({ ...base, markdown: leaky, secretMode })
  console.log(
    secretMode.padEnd(7),
    plan.ok
      ? 'ok (redacted=' +
          String(plan.redacted) +
          ', findings=' +
          String(plan.secretFindings.length) +
          ')'
      : plan.reason
  )
}
