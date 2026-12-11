/**
 * M192 example — the governance engine without a community: the
 * ladder, the curation checklist and the RFC lifecycle, all pure,
 * headless.
 *
 * Walks the three seams the milestone added, with NO network and NO
 * GitHub client:
 * 1. the contribution ladder — the cumulative grant sets and the
 *    canPerform decision table (who may merge, who may accept an RFC,
 *    who may change governance),
 * 2. good-first-issue curation — the checklist validator naming
 *    exactly what a curator must add before the label goes on,
 * 3. the RFC process — the committed RFC-0001 (the dry-run that
 *    adopted governance itself) parsed from its frontmatter,
 *    validated against the published timelines, and rendered into the
 *    status board beside a fresh draft.
 *
 * Run: node examples/governance.mts
 */
import {
  LADDER_ROLES,
  ONBOARDING_STEPS,
  canPerform,
  grantsFor,
  nextRole,
  validateGoodFirstIssue,
} from '../packages/testkit/src/governance/ladder.ts'
import {
  renderRfcStatusBoard,
  rfcRecordFromDoc,
  validateRfc,
  validateTransition,
} from '../packages/testkit/src/governance/rfc.ts'
import { readFileSync } from 'node:fs'

// 1. The ladder: cumulative grants and the decision table.
console.log('1. the contribution ladder:')
for (const role of LADDER_ROLES) {
  console.log('   ' + role.padEnd(12) + ' → ' + [...grantsFor(role)].join(', '))
}
console.log(
  '   canPerform("maintainer", "merge"):      ' + String(canPerform('maintainer', 'merge'))
)
console.log('   canPerform("regular", "merge"):        ' + String(canPerform('regular', 'merge')))
console.log(
  '   canPerform("lead", "governance-change"): ' + String(canPerform('lead', 'governance-change'))
)
console.log('   nextRole("regular"):                   ' + String(nextRole('regular')))

// The trial path: every step names a doc that exists in the repo.
console.log('\n   the contributor trial (' + String(ONBOARDING_STEPS.length) + ' steps):')
for (const step of ONBOARDING_STEPS) {
  console.log('   - ' + step.id.padEnd(10) + step.title)
}

// 2. Good-first-issue curation: the validator names what is missing.
console.log('\n2. good-first-issue curation:')
const vague = validateGoodFirstIssue({ id: 'gfi-a', title: 'Fix the thing', scopeLabel: 'docs' })
console.log('   vague issue ok=' + String(vague.ok) + ' missing=[' + vague.missing.join(', ') + ']')
const curated = validateGoodFirstIssue({
  id: 'gfi-b',
  title: 'Fix the docs typo in the drift runbook',
  scopeLabel: 'docs',
  hasSteps: true,
  mentor: 'elcoosp',
  estimateDays: 1,
})
console.log(
  '   curated issue ok=' + String(curated.ok) + ' missing=[' + curated.missing.join(', ') + ']'
)

// 3. The RFC process: the committed dry-run RFC-0001, validated.
console.log('\n3. the RFC process:')
const markdown = readFileSync(
  new URL('../docs/governance/rfc/rfc-0001-adopt-community-governance.md', import.meta.url),
  'utf8'
)
const record = rfcRecordFromDoc(markdown)
const verdict = validateRfc(record)
console.log('   ' + record.id + ' "' + record.title + '" — ' + record.status)
console.log(
  '   validateRfc: ok=' +
    String(verdict.ok) +
    (verdict.violations.length > 0
      ? ' violations=' + JSON.stringify(verdict.violations)
      : ' (no violations — the dry-run passes)')
)
for (const event of record.history) {
  console.log(
    '   ' +
      event.status.padEnd(10) +
      new Date(event.at).toISOString().slice(0, 10) +
      (event.byRole !== undefined ? ' (by ' + String(event.by) + ', ' + event.byRole + ')' : '')
  )
}
console.log(
  '   illegal shortcut draft → accepted allowed? ' + String(validateTransition('draft', 'accepted'))
)

console.log('\n4. the status board (RFC-0001 beside a fresh draft):')
const board = renderRfcStatusBoard([
  record,
  {
    id: 'rfc-0002',
    title: 'A proposal still being argued',
    status: 'review',
    authors: ['a-newcomer'],
    shepherd: 'elcoosp',
    proposedAt: Date.UTC(2029, 7, 1),
    history: [
      { status: 'draft', at: Date.UTC(2029, 7, 1) },
      { status: 'review', at: Date.UTC(2029, 7, 2), by: 'elcoosp' },
    ],
  },
])
console.log(board)
