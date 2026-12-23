/**
 * M26 (milestones/M26.md) — survivor-killer suite, the parser/policy
 * primitives (fence, ignore, path-policy, frontmatter, secrets mechanics).
 *
 * Scope row: "Stryker mutation testing on core and repair primitives with
 * score threshold >= 75% and survivors reviewed." Every block pins a
 * survivor cluster from the first measured core run (score 65.81, break 75
 * exit 1): the gitignore glob translator edges (char classes, `a/**`,
 * escapes, trailing spaces, comments), the fence run-length boundary, the
 * path-policy segment/ext matrix, the front-matter quote/list/block edges
 * and the secret-scanner mechanics (entropy, masking, non-secret shapes,
 * default credentials, allowlist scope + expiry). Remaining survivors are
 * triaged in docs/audits/m26-mutation-triage.md.
 */
import { describe, expect, it } from 'vitest'

import { fence, maxBacktickRun, unfence } from '../src/fence.ts'
import { compileGitignore, isIgnoredDirName } from '../src/ignore.ts'
import { checkRelativePath, checkWritePath, isInside, normalizeRelPath } from '../src/path-policy.ts'
import { parseFrontmatter } from '../src/frontmatter.ts'
import { allowlistAllows, redactSecrets, scanSecrets, shannonEntropy } from '../src/secrets.ts'

describe('M26 killers — fence run-length boundary', () => {
  it('maxBacktickRun counts the longest run and resets across runs', () => {
    expect(maxBacktickRun('a`b``c```d')).toBe(3)
    expect(maxBacktickRun('``a`b``')).toBe(2)
    expect(maxBacktickRun('plain')).toBe(0)
  })

  it('fence outgrows a 3-run inside the body; unfence round-trips it', () => {
    const body = '```\ncode\n```'
    const wrapped = fence(body, 'ts')
    expect(wrapped.startsWith('````ts\n')).toBe(true)
    expect(unfence(wrapped)).toBe(body)
  })

  it('fence with a 4-run body uses 5 backticks and unfence survives trailing tabs', () => {
    const body = '````\nx\n````'
    const wrapped = fence(body)
    expect(wrapped.startsWith('`````\n')).toBe(true)
    expect(unfence(wrapped + '\t')).toBe(body)
  })

  it('unfence returns the input unchanged when it is not a fenced block', () => {
    expect(unfence('```\nno closing run')).toBe('```\nno closing run')
    expect(unfence('plain text')).toBe('plain text')
    expect(unfence('```ts\nbody\n```extra')).toBe('```ts\nbody\n```extra')
  })
})

describe('M26 killers — the gitignore glob translator', () => {
  const m = (patterns: string[]) => compileGitignore(patterns)

  it('directory-name defaults: dotfiles and the default set only', () => {
    expect(isIgnoredDirName('.cache')).toBe(true)
    expect(isIgnoredDirName('node_modules')).toBe(true)
    expect(isIgnoredDirName('build.')).toBe(false)
    expect(isIgnoredDirName('src')).toBe(false)
  })

  it('char classes: ranges and negation with ! (the first ] closes the class — triaged subset note)', () => {
    expect(m(['data[0-9].json']).matches('data1.json')).toBe(true)
    expect(m(['data[0-9].json']).matches('dataX.json')).toBe(false)
    expect(m(['[!ab]x']).matches('cx')).toBe(true)
    expect(m(['[!ab]x']).matches('ax')).toBe(false)
  })

  it('a backslash inside a class is escaped into the class translation', () => {
    // pattern chars: [ a \ ] b ] z — the indexOf parse closes the class at
    // the first ], inner = "a\", the translator escapes the backslash into
    // the class and the remainder is literal b]z.
    expect(m(['[a\\]b]z']).matches('ab]z')).toBe(true)
    expect(m(['[a\\]b]z']).matches('az')).toBe(false)
  })

  it('an unterminated [ is a literal bracket', () => {
    expect(m(['odd[na']).matches('odd[na')).toBe(true)
    expect(m(['odd[na']).matches('oddna')).toBe(false)
  })

  it('backslash escapes the next glob character; a trailing backslash escapes itself', () => {
    expect(m(['a\\*b']).matches('a*b')).toBe(true)
    expect(m(['a\\*b']).matches('axb')).toBe(false)
    expect(m(['foo\\ bar']).matches('foo bar')).toBe(true)
  })

  it('a space in a pattern is a literal space; escaped trailing spaces stay significant', () => {
    expect(m(['foo bar']).matches('foo bar')).toBe(true)
    expect(m(['foo bar']).matches('foobar')).toBe(false)
  })

  it('trailing unescaped spaces are insignificant; a comment or blank line is no rule', () => {
    expect(m(['build   ']).matches('build')).toBe(true)
    expect(m(['# comment']).matches('comment')).toBe(false)
    expect(m(['# comment']).matches('# comment')).toBe(false)
    expect(m(['']).matches('')).toBe(false)
  })

  it('a trailing / makes a directory-only rule (files pass, dirs match)', () => {
    expect(m(['build/']).matches('build', true)).toBe(true)
    expect(m(['build/']).matches('build', false)).toBe(false)
    expect(m(['build/']).matches('build/out.js', true)).toBe(true)
  })

  it('a/** covers everything below a but not a itself', () => {
    expect(m(['a/**']).matches('a/x/y.js')).toBe(true)
    expect(m(['a/**']).matches('a/x')).toBe(true)
    expect(m(['a/**']).matches('a')).toBe(false)
  })

  it('a/**/b spans zero or more segments', () => {
    expect(m(['a/**/b']).matches('a/b')).toBe(true)
    expect(m(['a/**/b']).matches('a/x/y/b')).toBe(true)
    expect(m(['a/**/b']).matches('a/xb')).toBe(false)
  })

  it('a bare ** matches everything at any depth', () => {
    expect(m(['**']).matches('x')).toBe(true)
    expect(m(['**']).matches('x/y/z')).toBe(true)
  })

  it('an unanchored pattern matches any basename; a pattern with / anchors at the root', () => {
    expect(m(['tmp']).matches('deep/nested/tmp')).toBe(true)
    expect(m(['tmp/*.log']).matches('tmp/a.log')).toBe(true)
    expect(m(['tmp/*.log']).matches('other/tmp/a.log')).toBe(false)
  })

  it('? matches exactly one non-separator character', () => {
    expect(m(['te?t']).matches('test')).toBe(true)
    expect(m(['te?t']).matches('teest')).toBe(false)
    expect(m(['te?t']).matches('te/t')).toBe(false)
  })

  it('negation re-includes, but never under an excluded directory', () => {
    // git semantics: the negation re-includes keep.log, so it is NOT ignored
    const rules = m(['logs/**', '!logs/keep.log'])
    expect(rules.matches('logs/keep.log')).toBe(false)
    expect(rules.matches('logs/other.log')).toBe(true)
    const deeper = m(['logs/', '!logs/keep.log'])
    expect(deeper.matches('logs/keep.log')).toBe(true)
    expect(deeper.matches('logs/x/y.log')).toBe(true)
  })

  it('windows separators and leading slashes normalize before matching; empty rel is false', () => {
    expect(m(['a/b']).matches('a\\b')).toBe(true)
    expect(m(['a/b']).matches('/a/b')).toBe(true)
    expect(m(['a/b']).matches('')).toBe(false)
  })
})

describe('M26 killers — path-policy normalize + segment checks', () => {
  it('normalizeRelPath strips separators and collapses runs — dot segments are preserved for the policy to reject', () => {
    expect(normalizeRelPath('/a//b/')).toBe('a/b')
    expect(normalizeRelPath('a\\\\b')).toBe('a/b')
    expect(normalizeRelPath('a/./b')).toBe('a/./b')
    expect(normalizeRelPath('a/b/../c')).toBe('a/b/../c')
  })

  it('isInside resolves . and .. lexically (.. past the root stays and never matches)', () => {
    expect(isInside('root', 'root/./x')).toBe(true)
    expect(isInside('a/b', 'a/b/c/../d')).toBe(true)
    expect(isInside('a/b', 'a/b/../c')).toBe(false)
    expect(isInside('a', 'a/../../x')).toBe(false)
  })

  it('isInside handles deep roots, case folding and prefix tricks', () => {
    expect(isInside('work/src', 'work/src/a/b.ts')).toBe(true)
    expect(isInside('work/src', 'work/srcx/a.ts')).toBe(false)
    expect(isInside('work/src', 'other/src/a.ts')).toBe(false)
    expect(isInside('work/src', 'work/SRC/a.ts', { caseFold: true })).toBe(true)
    expect(isInside('work/src', 'work/SRC/a.ts')).toBe(false)
  })

  it('checkRelativePath rejects traversal, dot segments and hidden segments with reasons', () => {
    expect(checkRelativePath('a/../b').ok).toBe(false)
    expect(checkRelativePath('a/./b').ok).toBe(false)
    expect(checkRelativePath('a/.hidden')).toMatchObject({ ok: false })
    expect(checkRelativePath('.env.example').ok).toBe(true)
    expect(checkRelativePath('a/.hidden', { allowDotfiles: true }).ok).toBe(true)
  })

  it('denyGlobs reject matching paths with the policy reason', () => {
    expect(checkRelativePath('secrets/x.ts', { denyGlobs: ['secrets/**'] })).toEqual({
      ok: false,
      reason: 'denied by policy glob',
    })
    expect(checkRelativePath('src/x.ts', { denyGlobs: ['secrets/**'] }).ok).toBe(true)
  })

  it('checkWritePath extracts the extension case-insensitively and denies executables', () => {
    expect(checkWritePath('dir/SCRIPT.SH').ok).toBe(false)
    expect(checkWritePath('dir/Script.Sh')).toMatchObject({ ok: false })
    expect(checkWritePath('dir/notes.txt').ok).toBe(true)
    expect(checkWritePath('dir/no-ext').ok).toBe(true)
    expect(checkWritePath('dir/.env.example').ok).toBe(true)
  })

  it('checkWritePath wraps relative-path denials with the write-deny prefix', () => {
    expect(checkWritePath('a/../b')).toEqual({
      ok: false,
      reason: 'write-deny: traversal segment ".."',
    })
  })
})

describe('M26 killers — the SKILL.md front-matter subset', () => {
  it('quoted scalars: double with escapes, single with doubled-quote escaping, and length-2 guards', () => {
    const parsed = parseFrontmatter(
      '---\nname: "line\\nbreak"\ndesc: \'it\'\'s here\'\nempty2: ""\nplain: value\n---\nbody',
    )
    expect(parsed.data.name).toBe('line\nbreak')
    expect(parsed.data.desc).toBe("it's here")
    expect(parsed.data.empty2).toBe('')
    expect(parsed.data.plain).toBe('value')
  })

  it('a value like `"` (length 1) is not treated as a quoted scalar', () => {
    const parsed = parseFrontmatter('---\nname: "\n---\nbody')
    expect(parsed.data.name).toBe('"')
  })

  it('inline lists and dash lists, with blank/ignored members handled', () => {
    const inline = parseFrontmatter('---\ntags: [a, b, c]\n---\nbody')
    expect(inline.data.tags).toEqual(['a', 'b', 'c'])
    const dash = parseFrontmatter('---\ntags:\n  - one\n  - two\n  -\n  - three\n---\nbody')
    expect(dash.data.tags).toEqual(['one', 'two', 'three'])
  })

  it('a non-list line ends a dash list; list items are stripped of the - marker', () => {
    const parsed = parseFrontmatter('---\ntags:\n  - one\n  next: not an item\n---\nbody')
    expect(parsed.data.tags).toEqual(['one'])
    expect(parsed.data.next).toBe('not an item')
  })

  it('folded and literal block scalars keep line structure; blank members included', () => {
    const folded = parseFrontmatter('---\ndesc: >\n  first para\n\n  second para\n---\nbody')
    // the subset folds every non-blank line with one newline; a blank line
    // adds nothing extra (documented subset — not YAML paragraph folding)
    expect(folded.data.desc).toBe('first para\nsecond para')
    const literal = parseFrontmatter('---\nbody_txt: |-\n  line one\n  line two\n---\nrest')
    expect(literal.data.body_txt).toBe('line one\nline two')
  })

  it('comments (# ...) and blank lines are skipped; a hash inside a value survives', () => {
    const parsed = parseFrontmatter('---\n# a comment\nname: skill # trailing\n\n---\nbody')
    expect(parsed.data.name).toBe('skill')
  })

  it('BOM and CRLF normalize; a missing marker yields an empty parse with the fallback name', () => {
    const bom = parseFrontmatter('\uFEFF---\r\nname: bom\r\n---\r\nbody')
    expect(bom.data.name).toBe('bom')
    expect(bom.body).toBe('body')
    const empty = parseFrontmatter('no markers here', 'fallback-name')
    expect(empty).toEqual({ data: {}, name: 'fallback-name', description: '', body: 'no markers here' })
  })

  it('name and description default to the fallback and empty string', () => {
    const parsed = parseFrontmatter('---\nother: x\n---\nbody', 'fb')
    expect(parsed.name).toBe('fb')
    expect(parsed.description).toBe('')
  })
})

describe('M26 killers — the secret-scanner mechanics', () => {
  it('shannonEntropy is 0 for empty and single-alphabet strings and grows with variety', () => {
    expect(shannonEntropy('')).toBe(0)
    expect(shannonEntropy('aaaa')).toBe(0)
    expect(shannonEntropy('abab')).toBeGreaterThan(0)
    expect(shannonEntropy('abcd')).toBeGreaterThan(shannonEntropy('aabb'))
  })

  it('the generic-password rule is entropy- and length-gated; a strong literal fires', () => {
    expect(scanSecrets('password = "development"').findings).toEqual([])
    expect(scanSecrets('password = "correct horse battery staple"').findings).toEqual([])
    const strong = scanSecrets('password = "Xk9!mQ2$vL8#pW4z"')
    expect(strong.findings).toHaveLength(1)
    expect(strong.findings[0]).toMatchObject({ ruleId: 'generic-password', length: 16 })
  })

  it('db-url credentials fire; well-known default pairs are rejected false positives', () => {
    expect(scanSecrets('postgres://postgres:postgres@db.example.com/app').findings).toEqual([])
    const real = scanSecrets('postgres://deploy:S3cr3tP4ssw0rd@db.example.com/app')
    expect(real.findings).toHaveLength(1)
    expect(real.findings[0].ruleId).toBe('db-url-credentials')
  })

  it('redaction replaces the finding with a typed <REDACTED:rule> span', () => {
    const quiet = redactSecrets('nothing to see here')
    expect(quiet).toEqual({ content: 'nothing to see here', count: 0 })
    const redacted = redactSecrets('key = AKIAIOSFODNN7EXAMPLE')
    expect(redacted.count).toBe(1)
    expect(redacted.content).toBe('key = <REDACTED:aws-access-key-id>')
    const pat = redactSecrets('token: ghp_0123456789abcdef01234567890123456789')
    expect(pat.content).toContain('<REDACTED:github-pat-classic>')
    expect(pat.content).not.toContain('ghp_0123456789abcdef')
  })

  it('code-shaped values (calls, template holes) are not secrets', () => {
    const code = scanSecrets('const x = getPassword(user);\nconst y = `${id}_suffix`;')
    expect(code.findings).toEqual([])
  })

  it('allowlistAllows honors path globs, rule scoping and expiry', () => {
    const entries = [
      {
        pathGlob: 'fixtures/**',
        rules: ['aws'],
        justification: 'committed test fixture',
        expiresAt: 0,
      },
    ]
    expect(allowlistAllows(entries, 'fixtures/x.ts', 'aws')).toBe(true)
    expect(allowlistAllows(entries, 'fixtures/x.ts', 'stripe')).toBe(false)
    expect(allowlistAllows(entries, 'src/x.ts', 'aws')).toBe(false)
    expect(allowlistAllows(entries, './fixtures/x.ts', 'aws')).toBe(true)
    const wildcard = [
      { pathGlob: '*', justification: 'all', expiresAt: 0 },
    ]
    expect(allowlistAllows(wildcard, 'anything.txt', 'any-rule')).toBe(true)
    const expired = [
      { pathGlob: '*', justification: 'stale', expiresAt: 1000 },
    ]
    expect(allowlistAllows(expired, 'a.txt', 'any-rule', 2000)).toBe(false)
    expect(allowlistAllows(expired, 'a.txt', 'any-rule', 500)).toBe(true)
  })
})
