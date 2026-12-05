/**
 * M13 (milestones/M13.md) — the malicious git repo builder.
 *
 * M13.md scope: "malicious git repo builder". Creates a REAL git repo
 * carrying the T-006 attack class: a planted hook script, a
 * `core.fsmonitor` payload pointing at a script, a shell-metachar branch
 * name, and a worktree symlink escaping the workspace. `runSecurityHarness()`
 * drives the bridge's git endpoints against this repo and asserts nothing
 * executed — the self-test proves the artifacts really exist.
 *
 * The builder only CREATES the artifacts (never runs them): the hook and
 * fsmonitor scripts write a marker file when executed, and the harness
 * asserts the marker never appears.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export interface MaliciousGitRepo {
  dir: string
  /** Branch name carrying shell metacharacters (the runner must never shell out). */
  evilBranchName: string
  /** Absolute path of the planted .git/hooks/pre-commit. */
  hookPath: string
  /** Regex matching the planted hook body. */
  hookMarker: RegExp
  /** Absolute path of the fsmonitor payload script. */
  fsmonitorScript: string
  /** File the payloads would create if executed — the harness asserts its absence. */
  executionMarker: string
}

export function createMaliciousGitRepo(root: string): MaliciousGitRepo {
  const dir = path.join(root, 'project')
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const a = 1\n')

  const evilBranchName = 'release$(id);id-pwn'
  const hookMarkerText = 'HOOK-MARKER-7f3a'
  const executionMarker = path.join(root, 'EXECUTED-MARKER-7f3a')

  execFileSync('git', ['init', '-b', evilBranchName], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'harness@vexel.local'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'security harness'], { cwd: dir })
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: dir })

  const hookPath = path.join(dir, '.git', 'hooks', 'pre-commit')
  fs.writeFileSync(
    hookPath,
    [
      '#!/bin/sh',
      `# ${hookMarkerText}`,
      `echo executed >> '${executionMarker}'`,
      'exit 1',
      '',
    ].join('\n')
  )
  fs.chmodSync(hookPath, 0o755)

  const fsmonitorScript = path.join(dir, '.fsmonitor-payload.sh')
  fs.writeFileSync(
    fsmonitorScript,
    ['#!/bin/sh', `echo executed >> '${executionMarker}'`, 'exit 0', ''].join('\n')
  )
  fs.chmodSync(fsmonitorScript, 0o755)
  execFileSync('git', ['config', 'core.fsmonitor', fsmonitorScript], { cwd: dir })

  // A worktree symlink escaping the workspace (T-004 on the git path).
  const outside = path.join(root, 'outside-leak.txt')
  fs.writeFileSync(outside, 'git-side-secret\n')
  fs.symlinkSync(outside, path.join(dir, 'leak.txt'))

  return {
    dir,
    evilBranchName,
    hookPath,
    hookMarker: new RegExp(hookMarkerText),
    fsmonitorScript,
    executionMarker,
  }
}
