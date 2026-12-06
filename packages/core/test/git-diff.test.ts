import { describe, expect, it } from 'vitest'

import {
  buildGitDiffDocument,
  countStatusEntries,
  parseGitStatusZ,
  parseNameStatusZ,
  type GitDiffDocParts,
} from '../src/git-diff'

/**
 * M19 (milestones/M19.md) — hardened git runner and context-safe diffs.
 *
 * Plan scope pinned here, quoted from milestones/M19.md:
 *   "Diff builder: exclude denied paths, `--no-ext-diff --no-textconv`,
 *    binary summary, rename detection, per-file caps, total token cap."
 *   "`-z` for `ls-files`/`status`/`diff --name-status`."
 *   "Output uses core `fence()`; includes branch, HEAD, dirty summary."
 *
 * Acceptance criteria pinned here, quoted from milestones/M19.md:
 *   "Accented/CJK filenames included." — the `-z` parsers below treat the
 *     NUL-separated records verbatim (no C-quoting to undo).
 *   "Diff never contains denied files." — the deny filter is asserted for
 *     status entries, changed-file lists and the diff body sections.
 *
 * The builder is PURE (no git, no node:): the bridge runs the hardened
 * runner and feeds stdout in; the same parser powers tests and the bench.
 */

const STATUS_Z = [
  ' M src/app.ts',
  '?? src/leak.ts',
  'R  new/日本語.txt',
  'old/naïve.txt',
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
  'diff --git a/img/logo.png b/img/logo.png',
  'index 3333333..4444444 100644',
  'Binary files a/img/logo.png and b/img/logo.png differ',
].join('\n')

function parts(overrides: Partial<GitDiffDocParts> = {}): GitDiffDocParts {
  return {
    relDir: 'project',
    branch: 'main',
    head: '6e22410',
    status: parseGitStatusZ(STATUS_Z),
    diffText: DIFF_TEXT,
    ...overrides,
  }
}

describe('core/git-diff — -z record parsers (M19: "-z for ls-files/status/diff --name-status")', () => {
  it('parses status -z records NUL-verbatim, including renames and CJK paths', () => {
    const entries = parseGitStatusZ(STATUS_Z)
    expect(entries).toHaveLength(4)
    expect(entries[0]).toEqual({ xy: ' M', path: 'src/app.ts' })
    expect(entries[1]).toEqual({ xy: '??', path: 'src/leak.ts' })
    // Rename/copy records carry the original path as the next NUL field.
    expect(entries[2]).toEqual({ xy: 'R ', path: 'new/日本語.txt', origPath: 'old/naïve.txt' })
    expect(entries[3]).toEqual({ xy: 'A ', path: 'src/added.py' })
  })

  it('parses diff --name-status -z records (OLD before NEW for renames)', () => {
    const entries = parseNameStatusZ(
      'M\0src/app.ts\0R100\0old/na\u00efve.txt\0new/\u65e5\u672c\u8a9e.txt\0A\0src/added.py\0'
    )
    expect(entries).toEqual([
      { xy: 'M', path: 'src/app.ts' },
      { xy: 'R100', path: 'new/\u65e5\u672c\u8a9e.txt', origPath: 'old/na\u00efve.txt' },
      { xy: 'A', path: 'src/added.py' },
    ])
  })

  it('counts entries for the dirty summary (engine parity with the M0 counter)', () => {
    expect(countStatusEntries(parseGitStatusZ(STATUS_Z))).toBe(4)
  })

  it('an empty or clean status is zero entries (no phantom records)', () => {
    expect(parseGitStatusZ('')).toHaveLength(0)
    expect(parseGitStatusZ('\0\0')).toHaveLength(0)
  })
})

describe('core/git-diff — document builder (branch, HEAD, dirty summary, fence)', () => {
  it('includes branch, HEAD and a dirty summary line', () => {
    const doc = buildGitDiffDocument(parts())
    expect(doc.content).toContain('### Git Working Tree Diff (project)')
    expect(doc.content).toContain('Branch: main · HEAD: 6e22410')
    expect(doc.dirtySummary).toContain('1 modified')
    expect(doc.dirtySummary).toContain('1 untracked')
    expect(doc.dirtySummary).toContain('1 added')
  })

  it('fences the diff body with the core collision-safe fence', () => {
    const doc = buildGitDiffDocument(parts())
    expect(doc.content).toContain('```diff')
    expect(doc.content).toContain('+const a = 2')
    expect(doc.changedFiles).toBe(4)
  })

  it('handles a detached HEAD (branch falls back to the literal HEAD)', () => {
    const doc = buildGitDiffDocument(parts({ branch: 'HEAD', head: 'abc1234' }))
    expect(doc.content).toContain('Branch: HEAD · HEAD: abc1234')
  })

  it('an empty worktree renders a clean summary with no diff body', () => {
    const doc = buildGitDiffDocument(parts({ status: [], diffText: '' }))
    expect(doc.changedFiles).toBe(0)
    expect(doc.content).toContain('(clean)')
    expect(doc.truncated).toBe(false)
  })
})

describe('core/git-diff — caps and truncation markers (M19: per-file caps, total cap)', () => {
  const bigFile = (name: string, lines: number): string =>
    [
      'diff --git a/' + name + ' b/' + name,
      'index 1111111..2222222 100644',
      '--- a/' + name,
      '+++ b/' + name,
      ...Array.from({ length: lines }, (_, i) => '+line ' + i + ' padded to some width xxxx'),
    ].join('\n')

  it('caps each file section and marks it truncated', () => {
    const doc = buildGitDiffDocument(parts({ diffText: bigFile('src/big.ts', 400) }), {
      perFileCap: 200,
      totalCap: 1_000_000,
    })
    expect(doc.truncated).toBe(true)
    expect(doc.content).toContain('(truncated')
    // A 400-line file cannot survive a 200-char per-file cap whole.
    expect(doc.content.length).toBeLessThan(600)
  })

  it('the total cap truncates the whole diff body with one marker', () => {
    const doc = buildGitDiffDocument(
      parts({ diffText: bigFile('src/a.ts', 50) + '\n' + bigFile('src/b.ts', 50) }),
      { perFileCap: 100_000, totalCap: 400 }
    )
    expect(doc.truncated).toBe(true)
    expect(doc.content).toContain('Diff truncated at 400 characters')
  })

  it('small diffs are never marked truncated', () => {
    const doc = buildGitDiffDocument(parts())
    expect(doc.truncated).toBe(false)
    expect(doc.content).not.toContain('truncated')
  })
})

describe('core/git-diff — denied paths never appear (M19 acceptance)', () => {
  it('filters denied entries out of the changed-file list and the diff body', () => {
    const leakedDiff = DIFF_TEXT + '\n' + bigFileFor('.env')
    const doc = buildGitDiffDocument(
      parts({
        status: parseGitStatusZ(STATUS_Z + '\0 M .env\0'),
        diffText: leakedDiff,
      }),
      { deniedPaths: ['.env'] }
    )
    expect(doc.content).not.toContain('.env')
    expect(doc.changedFiles).toBe(4)
  })

  it('denies renamed paths under either name', () => {
    const doc = buildGitDiffDocument(
      parts({
        status: [
          { xy: 'R ', path: 'new/secret.env', origPath: 'old/secret.env' },
          { xy: ' M', path: 'src/app.ts' },
        ],
        diffText: '',
      }),
      { deniedPaths: ['old/secret.env', 'new/secret.env'] }
    )
    expect(doc.content).not.toContain('secret.env')
    expect(doc.changedFiles).toBe(1)
  })
})

function bigFileFor(name: string): string {
  return [
    'diff --git a/' + name + ' b/' + name,
    'index 1111111..2222222 100644',
    '--- a/' + name,
    '+++ b/' + name,
    ['+AWS_ACC', ['ESS_KEY_', 'ID=AKIAQZXD4PLNK7ZJBOC2'].join('')].join(''),
  ].join('\n')
}
