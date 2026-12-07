import { describe, expect, it } from 'vitest'

import {
  buildGitContextDocument,
  parseCommitLogZ,
  validateGitContextRequest,
  GitContextRequestError,
  type GitContextParts,
  type GitContextRequest,
} from '../src/git-context'

/**
 * M46 (milestones/M46.md) — Git context: staged, unstaged, branch and
 * range diffs.
 *
 * ROADMAP.md §5 P2 pins the milestone: "[M46](milestones/M46.md) Git
 * context: staged, unstaged, branch and range diffs"; the acceptance
 * criteria quoted below are from milestones/M46.md:
 *
 *   "Each mode returns correct content on fixture repos." — the five
 *     modes (`staged`, `worktree`, `branch`, `range`, `commit`) each
 *     render their own document from the parts the hardened runner feeds
 *     in (the fixture-repo integration lives in the bridge suite, the
 *     pure per-mode shaping here).
 *   "Large diffs degrade to summaries with explicit markers." — per-file
 *     caps, the stat-only degradation for huge files and the total cap
 *     all emit explicit, countable markers and set `truncated`.
 *   "Denied paths excluded." — the deny filter drops denied entries AND
 *     denied diff-body sections, with an explicit denied-count marker
 *     (no path names on the wire).
 *
 * Scope pinned here, quoted from milestones/M46.md:
 *   "Per-file caps and 'stat only' for huge files; binary summary."
 *   "Include commit messages and branch name optionally."
 *   "Conflict/untracked handling and submodule note."
 *
 * The builder is PURE (no git, no node:): the bridge runs the M0.1/M19
 * hardened runner, parses `-z` stdout and hands the parts in — the same
 * split core/git-diff.ts (M19) established.
 */

const STATUS_Z = [
  ' M src/app.ts',
  '?? src/untracked.ts',
  'UU src/conflict.ts',
  'A  src/added.py',
  '',
].join('\0')

const DIFF_TEXT = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,2 +1,2 @@',
  '-const a = 1',
  '+const a = 2',
  'diff --git a/vendor/lib b/vendor/lib',
  '--- a/vendor/lib',
  '+++ b/vendor/lib',
  'Submodule vendor/lib 1111111..2222222 (new commits)',
  'diff --git a/img/logo.png b/img/logo.png',
  'index 3333333..4444444 100644',
  'Binary files a/img/logo.png and b/img/logo.png differ',
].join('\n')

const LOG_Z = [
  'abc1234\u001ffix(core): patch the bug',
  'def5678\u001ffeat(core): add the mode',
  '',
].join('\0')

function request(overrides: Partial<GitContextRequest> = {}): GitContextRequest {
  return { mode: 'worktree', ...overrides }
}

// The parts arrive at the core boundary already parsed (the bridge owns
// `-z` stdout parsing), so the tests build entries inline via this local
// stand-in instead of importing the M19 parsers.
function entries(lines: string[]): Array<{ xy: string; path: string }> {
  return lines.map((line) => ({ xy: line.slice(0, 2), path: line.slice(3) }))
}

describe('M46 request validation', () => {
  it('accepts the five plan modes and their required refs', () => {
    expect(() => validateGitContextRequest({ mode: 'staged' })).not.toThrow()
    expect(() => validateGitContextRequest({ mode: 'worktree' })).not.toThrow()
    expect(() => validateGitContextRequest({ mode: 'branch', base: 'origin/main' })).not.toThrow()
    expect(() =>
      validateGitContextRequest({ mode: 'range', from: 'v1.0.0', to: 'HEAD' })
    ).not.toThrow()
    expect(() => validateGitContextRequest({ mode: 'commit', sha: 'abc1234' })).not.toThrow()
  })

  it('refuses unknown modes with invalid-mode', () => {
    expect(() => validateGitContextRequest({ mode: 'blame' as never })).toThrow(
      GitContextRequestError
    )
    try {
      validateGitContextRequest({ mode: 'blame' as never })
      expect.unreachable('must throw')
    } catch (err) {
      expect((err as GitContextRequestError).code).toBe('invalid-mode')
    }
  })

  it('refuses missing refs with missing-ref per mode', () => {
    expect(() => validateGitContextRequest({ mode: 'branch' })).toThrow(GitContextRequestError)
    expect(() => validateGitContextRequest({ mode: 'range', from: 'v1.0.0' })).toThrow(
      GitContextRequestError
    )
    expect(() => validateGitContextRequest({ mode: 'commit' })).toThrow(GitContextRequestError)
    try {
      validateGitContextRequest({ mode: 'commit' })
      expect.unreachable('must throw')
    } catch (err) {
      expect((err as GitContextRequestError).code).toBe('missing-ref')
    }
  })

  it('refuses option-shaped and traversal refs with unsafe-ref', () => {
    for (const ref of ['-c', '--upload-pack', 'a b', 'a..b', '', '.']) {
      expect(() => validateGitContextRequest({ mode: 'branch', base: ref })).toThrow(
        GitContextRequestError
      )
    }
    try {
      validateGitContextRequest({ mode: 'branch', base: '-c' })
      expect.unreachable('must throw')
    } catch (err) {
      expect((err as GitContextRequestError).code).toBe('unsafe-ref')
    }
  })

  it('refuses unsafe pathspec filters with unsafe-path', () => {
    expect(() => validateGitContextRequest({ mode: 'worktree', paths: ['-x'] })).toThrow(
      GitContextRequestError
    )
    expect(() => validateGitContextRequest({ mode: 'worktree', paths: ['/abs/path'] })).toThrow(
      GitContextRequestError
    )
    expect(() => validateGitContextRequest({ mode: 'worktree', paths: ['ok.ts'] })).not.toThrow()
  })
})

describe('M46 commit log parser', () => {
  it('parses NUL-separated sha/subject records verbatim', () => {
    const commits = parseCommitLogZ(LOG_Z)
    expect(commits).toEqual([
      { sha: 'abc1234', subject: 'fix(core): patch the bug' },
      { sha: 'def5678', subject: 'feat(core): add the mode' },
    ])
  })

  it('keeps accented and CJK subjects verbatim', () => {
    const commits = parseCommitLogZ(['abc1234\u001fça marche — 日本語', ''].join('\0'))
    expect(commits[0]?.subject).toBe('ça marche — 日本語')
  })
})

describe('M46 document builder — per-mode content', () => {
  const withEntries = (overrides: Partial<GitContextParts> = {}): GitContextParts => ({
    relDir: 'project',
    branch: 'main',
    head: '6e22410',
    status: entries(
      STATUS_Z.split('\0')
        .filter((l) => l !== '')
        .map((l) => l)
    ),
    changed: entries([' M src/app.ts', 'A  src/added.py']),
    binaryPaths: ['img/logo.png'],
    diffText: DIFF_TEXT,
    ...overrides,
  })

  it('labels every mode in the document header', () => {
    for (const mode of ['staged', 'worktree', 'branch', 'range', 'commit'] as const) {
      const doc = buildGitContextDocument(
        request({ mode, base: 'origin/main', from: 'v1.0.0', to: 'v1.1.0', sha: 'abc1234' }),
        withEntries()
      )
      expect(doc.mode).toBe(mode)
      expect(doc.content).toContain('### Git Context: ' + mode)
    }
  })

  it('renders the changed list, binary summary and fenced diff body', () => {
    const doc = buildGitContextDocument(request({ mode: 'staged' }), withEntries())
    expect(doc.changedFiles).toBe(2)
    expect(doc.content).toContain('#### Changed files (2)')
    expect(doc.content).toContain('M  src/app.ts')
    // Binary summary rides the doc (scope: "binary summary").
    expect(doc.content).toContain('Binary files changed: img/logo.png')
    expect(doc.content).toContain('diff --git a/src/app.ts b/src/app.ts')
  })

  it('notes untracked and conflict entries (scope: conflict/untracked handling)', () => {
    const doc = buildGitContextDocument(request({ mode: 'worktree' }), withEntries())
    expect(doc.untrackedPaths).toEqual(['src/untracked.ts'])
    expect(doc.conflictPaths).toEqual(['src/conflict.ts'])
    expect(doc.content).toContain('#### Untracked (1)')
    expect(doc.content).toContain('- src/untracked.ts')
    expect(doc.content).toContain('#### Conflicts (1)')
    expect(doc.content).toContain('- src/conflict.ts')
  })

  it('replaces submodule sections with a note (scope: submodule note)', () => {
    const doc = buildGitContextDocument(request({ mode: 'worktree' }), withEntries())
    expect(doc.submodulePaths).toEqual(['vendor/lib'])
    expect(doc.content).toContain('Submodule pointer moved: vendor/lib')
    // The raw submodule body never rides the payload.
    expect(doc.content).not.toContain('(new commits)')
  })

  it('renders commit messages only when requested (scope: optionally)', () => {
    const withCommits = withEntries({ commits: parseCommitLogZ(LOG_Z) })
    const off = buildGitContextDocument(
      request({ mode: 'branch', base: 'origin/main' }),
      withCommits
    )
    expect(off.content).not.toContain('#### Commits')
    const on = buildGitContextDocument(
      request({ mode: 'branch', base: 'origin/main', includeCommitMessages: true }),
      withCommits
    )
    expect(on.content).toContain('#### Commits (2)')
    expect(on.content).toContain('abc1234 fix(core): patch the bug')
  })

  it('toggles the branch name with includeBranch (scope: optionally)', () => {
    const withBranch = withEntries({ branch: 'feature/x' })
    const on = buildGitContextDocument(
      request({ mode: 'worktree', includeBranch: true }),
      withBranch
    )
    expect(on.content).toContain('Branch: feature/x')
    const off = buildGitContextDocument(request({ mode: 'worktree' }), withBranch)
    expect(off.content).not.toContain('Branch: feature/x')
  })
})

describe('M46 degradation and denial', () => {
  const baseParts = (): GitContextParts => ({
    relDir: 'project',
    branch: 'main',
    head: '6e22410',
    status: entries([' M src/app.ts', '?? src/untracked.ts']),
    changed: entries([' M src/app.ts']),
    diffText: DIFF_TEXT,
  })

  it('degrades huge files to stat-only with an explicit marker', () => {
    const huge = [
      'diff --git a/src/huge.ts b/src/huge.ts',
      'index 1111111..2222222 100644',
      ...Array.from({ length: 2000 }, (_, i) => '+line ' + String(i)),
    ].join('\n')
    const doc = buildGitContextDocument(request({ mode: 'worktree', statOnlyOverChars: 1000 }), {
      ...baseParts(),
      diffText: huge,
      changed: entries([' M src/huge.ts']),
    })
    // Criterion: "Large diffs degrade to summaries with explicit markers."
    expect(doc.statOnlyPaths).toEqual(['src/huge.ts'])
    expect(doc.content).toMatch(
      /\[\.\.\. stat only: \d+ diff lines, \d+ chars — src\/huge\.ts \.\.\.\]/
    )
    expect(doc.truncated).toBe(true)
  })

  it('caps per-file sections and the whole body with explicit markers', () => {
    const long = Array.from({ length: 100 }, (_, i) => '+padding line ' + String(i)).join('\n')
    const more = Array.from({ length: 20 }, (_, i) => '+extra line ' + String(i)).join('\n')
    // Three sections: the first stays whole, the other two hit the
    // per-file cap; the joined body then exceeds the total cap so BOTH
    // markers stay visible in the kept prefix.
    const section = (name: string, payload: string): string =>
      [
        'diff --git a/' + name + ' b/' + name,
        'index 1111111..2222222 100644',
        '--- a/' + name,
        '+++ b/' + name,
        payload,
      ].join('\n')
    const body = [
      section('src/app.ts', '+tiny'),
      section('src/big.ts', long),
      section('src/more.ts', more),
    ].join('\n')
    const doc = buildGitContextDocument(
      request({ mode: 'staged', perFileCap: 120, totalCap: 300 }),
      {
        ...baseParts(),
        diffText: body,
        changed: entries([' M src/app.ts', ' M src/big.ts', ' M src/more.ts']),
      }
    )
    expect(doc.truncated).toBe(true)
    expect(doc.content).toContain('(truncated at 120 characters)')
    expect(doc.content).toContain('### (Diff truncated at 300 characters)')
  })

  it('excludes denied paths from entries and body with a count marker', () => {
    const diffWithSecret = [
      DIFF_TEXT,
      'diff --git a/src/.env b/src/.env',
      'index 5555555..6666666 100644',
      '--- a/src/.env',
      '+++ b/src/.env',
      '+API_KEY=leaked',
    ].join('\n')
    const doc = buildGitContextDocument(request({ mode: 'worktree', deniedPaths: ['src/.env'] }), {
      ...baseParts(),
      diffText: diffWithSecret,
      changed: entries([' M src/app.ts', 'A  src/.env']),
      status: entries([' M src/app.ts', 'A  src/.env', '?? src/untracked.ts']),
    })
    // Criterion: "Denied paths excluded."
    expect(doc.changedFiles).toBe(1)
    expect(doc.content).not.toContain('src/.env')
    expect(doc.content).not.toContain('API_KEY=leaked')
    expect(doc.content).toContain('excluded by deny policy')
  })
})
