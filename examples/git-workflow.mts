/**
 * M84 example — the git workflow seam end to end, without the extension:
 * a real temp repo, the branch plan from a task summary (protected-branch
 * refusal included), staging through the M83 hunk planner, the commit
 * argv plan (no hook/signing overrides — ever), a REAL commit through
 * `runGitWithHooks` with a visible pre-commit hook, the destructive-argv
 * guard, the PR description draft with test results and the push plan
 * the user copies (the companion never pushes).
 *
 * Run: node examples/git-workflow.mts
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  draftPrDescription,
  isDestructiveGitArgs,
  planBranchName,
  planCommitArgs,
  planPushCommand,
} from '../packages/core/src/git-workflow.ts'
import { buildReviewChangeSet } from '../packages/core/src/review-changes.ts'
import { runGitWithHooks } from '../packages/bridge/src/git-runner.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')
const git = (root: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' })

// ---------------------------------------------------------------------------
// 1. The repo and the branch plan ("Branch naming from task/summary").
section('1. the branch plan')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-example-gitwf-'))
git(root, 'init', '-q', '-b', 'main')
git(root, 'config', 'user.email', 'example@vexel.dev')
git(root, 'config', 'user.name', 'Vexel Example')
git(root, 'config', 'commit.gpgsign', 'false')
fs.writeFileSync(path.join(root, 'answer.ts'), 'export const answer = 41\n')
git(root, 'add', 'answer.ts')
git(root, 'commit', '-q', '-m', 'initial', '--no-gpg-sign')

const plan = planBranchName('Fix the palette regression on long threads')
console.log('task  : "Fix the palette regression on long threads"')
console.log('branch:', plan.branch)
const protectedPlan = planBranchName('main')
console.log('main? :', protectedPlan.reason)

if (!plan.ok || plan.branch === undefined) throw new Error('branch plan failed')
console.log(
  'guard on `checkout -b ' + plan.branch + '`:',
  isDestructiveGitArgs(['checkout', '-b', plan.branch])
)
git(root, 'checkout', '-q', '-b', plan.branch)

// ---------------------------------------------------------------------------
// 2. Stage by hunk (the M83 planner) and plan the commit argv.
section('2. stage by hunk, plan the commit')
fs.writeFileSync(path.join(root, 'answer.ts'), 'export const answer = 42\n')
const diff = git(root, 'diff', 'answer.ts')
const changeSet = buildReviewChangeSet(diff)
console.log(
  'change set:',
  changeSet.fileCount,
  'file,',
  changeSet.added,
  'added,',
  changeSet.removed,
  'removed'
)
const patchFile = path.join(root, '.vexel-stage.patch')
fs.writeFileSync(patchFile, diff)
git(root, 'apply', '--cached', patchFile)
fs.rmSync(patchFile, { force: true })

const commitPlan = planCommitArgs('fix(core): bump the answer to 42')
console.log('argv  :', commitPlan.argv, '(no --no-verify, no signing override)')

// ---------------------------------------------------------------------------
// 3. Commit through the workflow runner — hooks run, output visible.
section('3. the commit with a visible hook')
fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true })
fs.writeFileSync(
  path.join(root, '.git', 'hooks', 'pre-commit'),
  '#!/bin/sh\necho "pre-commit: checking the staged answer" >&2\nexit 0\n',
  { mode: 0o755 }
)
if (!commitPlan.ok || commitPlan.argv === undefined) throw new Error('commit plan failed')
const run = await runGitWithHooks(commitPlan.argv, root)
console.log('commit ok:', run.ok, '| hook stderr:', run.stderr.trim())
console.log(
  'HEAD    :',
  git(root, 'rev-parse', '--short', 'HEAD').trim(),
  'on',
  git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
)

// ---------------------------------------------------------------------------
// 4. "No destructive git command without confirmation."
section('4. the destructive guard')
for (const argv of [
  ['reset', '--hard', 'HEAD~1'],
  ['clean', '-fd'],
  ['push', 'origin', plan.branch],
  ['checkout', '-b', 'safe-branch'],
]) {
  console.log((isDestructiveGitArgs(argv) ? 'REFUSE ' : 'allow  ') + argv.join(' '))
}

// ---------------------------------------------------------------------------
// 5. "PR text includes test results when available."
section('5. the PR draft')
const draft = draftPrDescription({
  changeSet,
  summary: 'Bump the answer constant to 42',
  risks: ['the test that pinned 41 will fail'],
  testPlan: 'pnpm test:unit',
  testResults: [{ name: 'core/answer', passed: true, note: 'local run' }],
})
console.log('title: ' + draft.title)
console.log(draft.body)

// ---------------------------------------------------------------------------
// 6. "Push never automatic; offer copy of command."
section('6. the push plan (copy, never run)')
const push = planPushCommand(plan.branch)
console.log('the companion runs NO push method; the user copies:')
console.log('  ' + push.command)

fs.rmSync(root, { recursive: true, force: true })
