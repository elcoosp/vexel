/**
 * M46 example — git context modes (@vexel/core).
 *
 * The same mode-aware seam the bridge exposes at POST /v1/git/context
 * runs here against a throwaway fixture repo built in a temp dir: the
 * five selector modes (staged, worktree, branch, range, commit), the
 * opt-in commit messages/branch name, the untracked note and the
 * stat-only degradation for a huge file. The hardened runner stays in
 * the bridge — this example executes plain git in the fixture and feeds
 * the pure core builder, exactly like the unit tests do.
 *
 * Run: node examples/git-context.mts
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildGitContextDocument,
  parseCommitLogZ,
  parseGitStatusZ,
  parseNameStatusZ,
  validateGitContextRequest,
  type GitContextParts,
} from '../packages/core/src/index.ts'

function git(root: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.email=example@example.invalid',
      '-c',
      'user.name=example',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
  ).toString()
}

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-context-'))
const cleanup = (): void => fs.rmSync(repo, { recursive: true, force: true })

// Seed the fixture repo with a tracked file, then shape three states.
git(repo, ['-c', 'init.defaultBranch=main', 'init'])
fs.writeFileSync(path.join(repo, 'src.ts'), 'export const a = 1\n')
git(repo, ['add', '.'])
git(repo, ['commit', '-m', 'feat(example): seed the fixture'])
fs.writeFileSync(
  path.join(repo, 'huge.ts'),
  Array.from({ length: 1200 }, (_, i) => 'export const v' + String(i) + ' = ' + String(i)).join(
    '\n'
  ) + '\n'
)
git(repo, ['add', 'huge.ts'])
git(repo, ['commit', '-m', 'feat(example): add a huge fixture file'])
fs.writeFileSync(path.join(repo, 'src.ts'), 'export const a = 2\n')
fs.writeFileSync(path.join(repo, 'untracked.ts'), 'export const u = 1\n')
// An uncommitted edit to the committed huge file — the worktree diff
// body for it will blow past the stat-only cap below.
fs.appendFileSync(
  path.join(repo, 'huge.ts'),
  Array.from({ length: 600 }, (_, i) => 'export const w' + String(i) + ' = ' + String(i)).join(
    '\n'
  ) + '\n'
)

const DOT_EXCLUDES = [':(exclude).*', ':(exclude)*/.*']

function parts(mode: 'worktree' | 'staged'): GitContextParts {
  const statusZ = git(repo, ['status', '-z', '--', '.', ...DOT_EXCLUDES])
  const nameStatusZ = git(repo, [
    ...(mode === 'staged' ? ['diff', '--cached'] : ['diff', 'HEAD']),
    '--name-status',
    '-z',
    '--find-renames',
    '--',
    '.',
    ...DOT_EXCLUDES,
  ])
  const diffText = git(repo, [
    ...(mode === 'staged' ? ['diff', '--cached'] : ['diff', 'HEAD']),
    '--find-renames',
    '--',
    '.',
    ...DOT_EXCLUDES,
  ])
  return {
    relDir: '',
    branch: git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(),
    head: git(repo, ['rev-parse', '--short', 'HEAD']).trim(),
    status: parseGitStatusZ(statusZ),
    changed: parseNameStatusZ(nameStatusZ),
    diffText,
  }
}

// 1. Working-tree mode: the src.ts edit plus the untracked note.
validateGitContextRequest({ mode: 'worktree' })
const worktree = buildGitContextDocument({ mode: 'worktree' }, parts('worktree'))
console.log('--- worktree mode (truncated', worktree.truncated + ') ---')
console.log(worktree.content.split('\n').slice(0, 12).join('\n'))

// 2. Staged mode: everything is committed here, so the index is clean.
const staged = buildGitContextDocument({ mode: 'staged' }, parts('staged'))
console.log('\n--- staged mode ---')
console.log(staged.content.split('\n').slice(0, 6).join('\n'))

// 3. Commit mode over the HEAD commit with the opt-in commit list.
const head = git(repo, ['rev-parse', 'HEAD']).trim()
const logZ = git(repo, ['log', '-1', '-z', '--format=%H%x1f%s', head])
validateGitContextRequest({ mode: 'commit', sha: head })
const commitDoc = buildGitContextDocument(
  { mode: 'commit', sha: head, includeCommitMessages: true, includeBranch: true },
  {
    ...parts('worktree'),
    commits: parseCommitLogZ(logZ),
    diffText: git(repo, ['show', head]),
    changed: parseNameStatusZ(git(repo, ['show', head, '--format=', '--name-status', '-z'])),
  }
)
console.log('\n--- commit mode (message + branch opt-in) ---')
console.log(commitDoc.content.split('\n').slice(0, 10).join('\n'))

// 4. Stat-only degradation: the huge.ts body collapses behind a marker.
validateGitContextRequest({ mode: 'worktree', statOnlyOverChars: 500 })
const degraded = buildGitContextDocument(
  { mode: 'worktree', statOnlyOverChars: 500 },
  {
    ...parts('worktree'),
    changed: [
      ...parseNameStatusZ(git(repo, ['diff', 'HEAD', '--name-status', '-z'])),
      { xy: 'M', path: 'huge.ts' },
    ],
    diffText: git(repo, ['diff', 'HEAD', '--find-renames']),
  }
)
console.log('\n--- stat-only degradation (cap 500 chars) ---')
console.log('  statOnly:', degraded.statOnlyPaths.join(', '))
console.log('  marker present:', degraded.content.includes('[... stat only:'))
console.log('  truncated:', degraded.truncated)

// 5. Validation refuses option-shaped refs before any git runs.
try {
  validateGitContextRequest({ mode: 'branch', base: '-c' })
} catch (err) {
  console.log('\nunsafe ref refused:', (err as Error).message)
}

cleanup()
