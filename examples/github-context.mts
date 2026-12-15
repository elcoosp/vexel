/**
 * M166 example — the GitHub context engine without a browser.
 *
 * Walks the milestone the plan scopes ("On GitHub pages, add Ask AI
 * about this actions (PR diff, issue, commit, failing Actions log) that
 * attach clean context to the composer of the user's chosen
 * assistant."):
 *
 *   1. the fail-closed URL router over the five context kinds;
 *   2. the trimming extractors — the Actions log keeps ONLY failing
 *      steps ("Logs trimmed to failures.");
 *   3. the review-mode template with the fixed checklist;
 *   4. the keychain-reference API planner (the M86 token never rides);
 *   5. the compose gate — private repos warn and refuse until
 *      confirmed, the M18 scan redacts, the payload cap refuses
 *      honestly, and the plan carries ONLY the composer insert (no
 *      send).
 *
 * Run: node examples/github-context.mts
 */
import {
  buildGithubReviewTemplate,
  parseGithubUrl,
  planGithubApiRequest,
  planGithubContext,
  resolveGithubIntent,
  trimGithubActionsLog,
} from '../packages/extension/src/features/github-context.ts'

// 1. The URL router.
console.log('1. the URL router (fail-closed)')
for (const url of [
  'https://github.com/acme/widget/pull/128',
  'https://github.com/acme/widget/issues/42',
  'https://github.com/acme/widget/commit/abc123def456',
  'https://github.com/acme/widget/blob/main/src/a.ts',
  'https://github.com/acme/widget/actions/runs/8155390136',
  'https://gitlab.com/acme/widget/pull/1',
]) {
  const page = parseGithubUrl(url)
  console.log(
    '   ' + (page.ok ? page.kind : 'refused').padEnd(8) + url.replace('https://github.com', '')
  )
}
console.log('   send refused:', resolveGithubIntent('send').ok === false)

// 2. The Actions log trim: failures only.
console.log('\n2. the Actions log trim ("Logs trimmed to failures.")')
const log = [
  '2026-01-01T00:00:00Z ##[group]Run build',
  '2026-01-01T00:00:01Z node build.js',
  '2026-01-01T00:00:02Z ##[endgroup]',
  '2026-01-01T00:00:03Z ##[group]Run deploy',
  '2026-01-01T00:00:04Z ##[error]Process completed with exit code 1.',
  '2026-01-01T00:00:05Z ##[endgroup]',
].join('\n')
const trimmed = trimGithubActionsLog(log, { maxChars: 16_000 })
if (trimmed.ok) console.log(trimmed.text)

// 3. The keychain-reference API planner.
console.log('\n3. the API planner (the M86 reference, never token bytes)')
const api = planGithubApiRequest({
  url: 'https://github.com/acme/widget/pull/128',
  kind: 'pull',
  tokenRef: 'keychain:github',
  visibility: 'private',
})
if (api.ok) {
  console.log('   endpoint: ' + api.endpoint)
  console.log('   authorization: ' + api.authorization)
}

// 4. The compose gate: private refuse → confirm → composed payload.
console.log('\n4. the compose gate (privacy fails closed)')
const page = parseGithubUrl('https://github.com/acme/widget/pull/128')
if (page.ok) {
  const facts = {
    diff: 'diff --git a/src/a.ts b/src/a.ts\n-const a = 1\n+const a = 2\n',
    title: 'Fix the overflow',
  }
  const refused = planGithubContext({
    page,
    visibility: 'private',
    tokenRef: 'keychain:github',
    facts,
    confirmedPrivate: false,
    now: 1_700_000_000_000,
  })
  console.log('   unconfirmed private →', refused.ok ? 'composed' : refused.reason)
  const planned = planGithubContext({
    page,
    visibility: 'private',
    tokenRef: 'keychain:github',
    facts,
    confirmedPrivate: true,
    now: 1_700_000_000_000,
  })
  if (planned.ok) {
    console.log(
      '   confirmed private → composed, requiresConfirmation:',
      planned.requiresConfirmation
    )
    console.log('   insert:', JSON.stringify(planned.insert))
    console.log('\n' + planned.payload.split('\n').slice(0, 4).join('\n'))
    console.log('\n5. the review-mode template over the composed payload')
    const template = buildGithubReviewTemplate({
      kind: 'pull',
      owner: 'acme',
      repo: 'widget',
      number: 128,
      title: 'Fix the overflow',
      context: planned.payload,
    })
    console.log(template.split('\n').slice(0, 10).join('\n'))
  }
}
