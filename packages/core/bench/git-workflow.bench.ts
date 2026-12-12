/**
 * M84 bench — the git workflow decision path.
 *
 * The wire methods plan BEFORE any git process spawns: the branch slug,
 * the commit argv (the no-override guarantee), the destructive guard and
 * the PR draft (the editable text the review panel renders) must all sit
 * far below the transport cost. Budgets: branch plan ≤ 0.02 ms p95,
 * commit argv plan ≤ 0.01 ms p95, destructive guard ≤ 0.01 ms p95, the
 * 10-file PR draft ≤ 1 ms p95, the push command plan ≤ 0.005 ms p95.
 */
import {
  draftPrDescription,
  isDestructiveGitArgs,
  planBranchName,
  planCommitArgs,
  planPushCommand,
} from '../src/git-workflow.ts'
import { buildReviewChangeSet } from '../src/review-changes.ts'

const BUDGET_BRANCH_MS = 0.02
const BUDGET_COMMIT_MS = 0.01
const BUDGET_GUARD_MS = 0.01
const BUDGET_DRAFT_MS = 1
const BUDGET_PUSH_MS = 0.005

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? 'PASS' : 'FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ' +
      budget +
      ')'
  )
}

// 1. the branch plan (slug + protected check)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planBranchName('Fix the palette regression on long threads', {
      existing: ['main', 'master', 'fix-a', 'fix-b'],
    })
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('branch-plan', percentile95(samples), BUDGET_BRANCH_MS)
}

// 2. the commit argv plan (the no-override guarantee)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planCommitArgs('feat(core): add the workflow seam')
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('commit-argv-plan', percentile95(samples), BUDGET_COMMIT_MS)
}

// 3. the destructive guard
{
  const cases: string[][] = [
    ['reset', '--hard', 'HEAD~1'],
    ['checkout', '-b', 'fix-the-bug'],
    ['push', 'origin', 'main'],
    ['commit', '-m', 'feat: ok'],
    ['clean', '-fd'],
  ]
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const argv = cases[i % cases.length]
    const t0 = performance.now()
    isDestructiveGitArgs(argv)
    samples.push(performance.now() - t0)
  }
  check('destructive-guard', percentile95(samples), BUDGET_GUARD_MS)
}

// 4. the PR draft over a 10-file change set
{
  const files = Array.from({ length: 10 }, (_, i) => {
    const path = 'src/f' + String(i) + '.ts'
    return [
      'diff --git a/' + path + ' b/' + path,
      '--- a/' + path,
      '+++ b/' + path,
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n')
  })
  const changeSet = buildReviewChangeSet(files.join('\n'))
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const draft = draftPrDescription({
      changeSet,
      summary: 'Wire the workflow seam',
      risks: ['the index must be staged first'],
      testPlan: 'pnpm test:unit',
      testResults: [{ name: 'core/git-workflow', passed: true }],
    })
    if (!draft.body.includes('Test results')) throw new Error('draft changed')
    samples.push(performance.now() - t0)
  }
  check('pr-draft-10-files', percentile95(samples), BUDGET_DRAFT_MS)
}

// 5. the push command plan (the copy string)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planPushCommand('fix-the-bug')
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('push-plan', percentile95(samples), BUDGET_PUSH_MS)
}

if (!ok) {
  console.error('M84 git-workflow bench: budget exceeded')
  process.exit(1)
}
console.log('M84 git-workflow bench: all budgets met')
