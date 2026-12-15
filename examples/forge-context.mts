/**
 * M167 example — the forge context providers without a browser.
 *
 * Walks the milestone the plan scopes ("Extend forge integration to
 * GitLab, Bitbucket and Gitea." with the acceptance bar "Parity with
 * GitHub features where APIs allow." / "No tokens in browser
 * storage."):
 *
 *   1. the provider table — host, API base, auth scheme, CI-log
 *      grammar per forge;
 *   2. the fail-closed URL router over the five kinds on all three
 *      forges;
 *   3. the per-forge endpoint map with the authorization value BY
 *      REFERENCE (the M86 keychain never rides);
 *   4. the per-forge CI-log trims ("Logs trimmed to failures." parity:
 *      GitLab sections, Bitbucket single stream, Gitea groups);
 *   5. the compose gate — the fail-closed private confirm, the M18
 *      scan redacting, the payload cap, and the plan carrying ONLY the
 *      composer insert (no send).
 *
 * Run: node examples/forge-context.mts
 */
import {
  FORGE_PROVIDERS,
  buildForgeReviewTemplate,
  parseForgeUrl,
  planForgeApiRequest,
  planForgeContext,
  trimBitbucketStreamLog,
  trimGitlabJobLog,
} from '../packages/extension/src/features/forge-context.ts'

// 1. The provider table.
console.log('1. the provider table')
for (const id of ['gitlab', 'bitbucket', 'gitea'] as const) {
  const provider = FORGE_PROVIDERS[id]
  console.log(
    '   ' +
      id.padEnd(10) +
      provider.host.padEnd(14) +
      provider.authScheme.padEnd(15) +
      provider.logGrammar
  )
}

// 2. The URL router.
console.log('\n2. the URL router (fail-closed)')
for (const url of [
  'https://gitlab.com/acme/widget/-/merge_requests/128',
  'https://bitbucket.org/acme/widget/issues/42',
  'https://gitea.com/acme/widget/commit/abc123def456',
  'https://gitlab.com/acme/widget/-/blob/main/src/a.ts',
  'https://bitbucket.org/acme/widget/pipelines/results/815',
  'https://github.com/acme/widget/pull/1',
]) {
  const page = parseForgeUrl(url)
  const label = page.ok ? page.provider + ':' + page.kind : 'refused'
  console.log('   ' + label.padEnd(18) + url.replace('https://', ''))
}

// 3. The keychain-reference API planner.
console.log('\n3. the API planner (authorization BY REFERENCE)')
for (const [url, tokenRef] of [
  ['https://gitlab.com/acme/widget/-/merge_requests/128', 'keychain:gitlab'],
  ['https://bitbucket.org/acme/widget/pull-requests/7', 'keychain:bitbucket'],
  ['https://gitea.com/acme/widget/pulls/3', 'keychain:gitea'],
] as const) {
  const plan = planForgeApiRequest({ url, tokenRef })
  if (!plan.ok) throw new Error('fixture must plan')
  console.log('   ' + plan.authorization.padEnd(28) + plan.endpoint)
}
const refused = planForgeApiRequest({
  url: 'https://gitlab.com/acme/widget/-/issues/9',
  tokenRef: '   ',
})
console.log('   empty reference refuses:', !refused.ok ? refused.reason : 'PLANNED?!')

// 4. The per-forge CI-log trims.
console.log('\n4. the CI-log trims ("Logs trimmed to failures." parity)')
const gitlabLog = [
  '2026-01-01T00:00:00Z section_start:1:build',
  '2026-01-01T00:00:01Z make all',
  '2026-01-01T00:00:02Z section_end:2:build',
  '2026-01-01T00:00:03Z section_start:3:deploy',
  '2026-01-01T00:00:04Z ERROR: Job failed: deploy refused',
  '2026-01-01T00:00:05Z section_end:5:deploy',
].join('\n')
const gitlab = trimGitlabJobLog(gitlabLog, { maxChars: 16_000 })
if (!gitlab.ok) throw new Error('fixture must trim')
console.log(
  '   gitlab sections → omitted ' + String(gitlab.omitted) + ', kept the failing deploy section'
)
const bb = trimBitbucketStreamLog('clone ok\nbuild ok\nERROR: xcodebuild exited 65', {
  maxChars: 16_000,
})
if (!bb.ok) throw new Error('fixture must trim')
console.log('   bitbucket stream → the whole stream is the failure surface')
console.log(
  '   bitbucket clean → ' + trimBitbucketStreamLog('all passed\n', { maxChars: 16_000 }).text
)

// 5. The compose gate.
console.log('\n5. the compose gate (fail-closed privacy + no-send)')
const page = parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/128')
if (!page.ok) throw new Error('fixture must route')
const first = planForgeContext({
  page,
  visibility: 'private',
  tokenRef: 'keychain:gitlab',
  facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+token: AKIAABCDEFGHIJKLMNOP\n' },
  confirmedPrivate: false,
  now: 1_700_000_000_000,
})
console.log('   unconfirmed private → ' + (!first.ok ? first.reason : 'COMPOSED?!'))
const second = planForgeContext({
  page,
  visibility: 'private',
  tokenRef: 'keychain:gitlab',
  facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+token: AKIAABCDEFGHIJKLMNOP\n' },
  confirmedPrivate: true,
  now: 1_700_000_000_000,
})
if (!second.ok) throw new Error('fixture must compose')
console.log('   confirmed → requiresConfirmation ' + String(second.requiresConfirmation))
console.log('   payload: ' + second.payload.split('\n')[0]!)
console.log('   secret scan redacted the key: ' + String(!second.payload.includes('AKIA')))
console.log('   insert plan: ' + JSON.stringify(second.insert) + ' (no send member)')
const template = buildForgeReviewTemplate({
  provider: 'gitea',
  kind: 'pull',
  owner: 'acme',
  repo: 'widget',
  number: 12,
  title: 'Fix the overflow',
  context: 'diff body',
})
console.log('   review template: ' + template.split('\n')[0]!)
