/**
 * M147 walkthrough — deep links and shareable skill/pack links.
 *
 *   M147 (milestones/M147.md): "Support `web+vexel://` deep links to
 *   import skills, packs and workflows with a review dialog." / "Signed
 *   link option for verified publishers." / "Abuse protections (no
 *   auto-install)."
 *
 * Run: node examples/deep-links.mts (after `pnpm build` — the example
 * imports the built @vexel/core surface).
 */
import {
  buildDeepLink,
  confirmDeepLinkInstall,
  deepLinkReviewRows,
  parseDeepLink,
  planDeepLinkReview,
  type RegistryPublisherKey,
} from '../packages/core/src/index.ts'

const KEY: RegistryPublisherKey = {
  keyId: 'team-key-1',
  material: new TextEncoder().encode('a-demo-signing-key-never-ship-in-repo'),
}

const SKILL_MD = [
  '---',
  'name: review-checklist',
  'description: The team code-review checklist',
  'version: 1.2.0',
  'requires:',
  '  - fs.read',
  '---',
  '',
  'Walk the diff hunk by hunk and summarize the risks.',
  '',
].join('\n')

// 1. The generator: build → the exact shareable URL (validated first).
const built = await buildDeepLink({
  kind: 'skill',
  payloadText: SKILL_MD,
  sign: { keyId: 'team-key-1', material: KEY.material },
})
if (!built.ok) {
  console.log('refused:', built.message)
  process.exit(1)
}
console.log('link:', built.url.slice(0, 72) + '…')

// 2. The receiver's side: the strict parse (auth BEFORE schema).
const sigPart = built.url.slice(built.url.indexOf('&s='))
const payloadPart = built.url.slice(built.url.indexOf('=') + 1, built.url.indexOf('&s='))
const forged = 'web+vexel://import/skill?p=' + payloadPart + sigPart.replace(/s=/, 's=')
const parsed = await parseDeepLink(built.url, [KEY])
console.log('parsed:', parsed.ok ? parsed.link.skill?.name : parsed.message)
const tampered = await parseDeepLink('web+vexel://import/pack?p=' + payloadPart + sigPart, [KEY])
console.log(
  'kind-swap under a valid signature:',
  !tampered.ok ? tampered.reason + ' — refused' : 'ACCEPTED (must never happen)'
)
void forged

// 3. The review dialog data: exactly what will be installed.
if (parsed.ok) {
  const plan = planDeepLinkReview(parsed.link)
  for (const row of deepLinkReviewRows(plan)) {
    console.log('  ' + row.label + ': ' + row.value)
  }
  for (const warning of plan.warnings) console.log('  ⚠ ' + warning)

  // 4. The install gate: only the reviewed fingerprint routes an action.
  const confirmed = confirmDeepLinkInstall(plan, parsed.link, {
    fingerprint: plan.fingerprint,
  })
  console.log('confirm:', confirmed.ok ? confirmed.action.route : confirmed.reason)
  const stale = confirmDeepLinkInstall(plan, parsed.link, { fingerprint: '00000000' })
  console.log('stale fingerprint:', stale.ok ? 'ACCEPTED (must never happen)' : stale.reason)
}

console.log('\nM147 example complete.')
