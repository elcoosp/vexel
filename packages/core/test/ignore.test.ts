import { describe, expect, it } from 'vitest'

import {
  ALLOWED_CODE_EXT,
  BINARY_EXT,
  DEFAULT_IGNORED_DIRS,
  LOCKFILES,
  compileGitignore,
  isIgnoredDirName,
} from '../src/ignore'

/**
 * M1 (ROADMAP.md §P1, milestones/M1.md) — core/ignore acceptance tests.
 *
 * Acceptance criterion pinned by the plan:
 *   "Move IGNORED_DIRS, BINARY_EXT, ALLOWED_CODE_EXT, lockfile list into core/ignore
 *    with one documented default set and .gitignore-style matcher
 *    (glob → regex, negation, anchoring, directory-only rules)."
 *
 * The gitignore vectors below follow the semantics documented in gitignore(5).
 */
interface Vector {
  pattern: string
  path: string
  isDir?: boolean
  ignored: boolean
}

const VECTORS: Vector[] = [
  // Literal names match at any depth (no slash in pattern).
  { pattern: 'foo', path: 'foo', ignored: true },
  { pattern: 'foo', path: 'a/foo', ignored: true },
  { pattern: 'foo', path: 'a/b/foo', ignored: true },
  { pattern: 'foo', path: 'a/foo/', isDir: true, ignored: true },
  { pattern: 'foo', path: 'foobar', ignored: false },
  { pattern: 'foo', path: 'a/foob', ignored: false },
  { pattern: 'foo', path: 'afoo/bar', ignored: false },
  // Directory-only rules (trailing slash).
  { pattern: 'build/', path: 'build', isDir: true, ignored: true },
  { pattern: 'build/', path: 'build', ignored: false },
  { pattern: 'build/', path: 'build/out.js', ignored: true },
  { pattern: 'build/', path: 'a/build', isDir: true, ignored: true },
  { pattern: 'build/', path: 'a/build', ignored: false },
  // Globs within a segment.
  { pattern: '*.log', path: 'debug.log', ignored: true },
  { pattern: '*.log', path: 'a/b/c.log', ignored: true },
  { pattern: '*.log', path: 'logs', ignored: false },
  { pattern: '*.log/', path: 'x.log', ignored: false },
  { pattern: '*.log/', path: 'x.log', isDir: true, ignored: true },
  { pattern: 'foo?.txt', path: 'foob.txt', ignored: true },
  { pattern: 'foo?.txt', path: 'foo.txt', ignored: false },
  { pattern: 'foo?.txt', path: 'fooba.txt', ignored: false },
  // Character classes and ranges.
  { pattern: '[abc].txt', path: 'a.txt', ignored: true },
  { pattern: '[abc].txt', path: 'd.txt', ignored: false },
  { pattern: '[a-c].txt', path: 'b.txt', ignored: true },
  { pattern: '[a-c].txt', path: 'd.txt', ignored: false },
  { pattern: '[!a].txt', path: 'b.txt', ignored: true },
  { pattern: '[!a].txt', path: 'a.txt', ignored: false },
  { pattern: '*.py[cod]', path: 'x.pyc', ignored: true },
  { pattern: '*.py[cod]', path: 'x.pyo', ignored: true },
  { pattern: '*.py[cod]', path: 'x.pyd', ignored: true },
  { pattern: '*.py[cod]', path: 'x.py', ignored: false },
  // Escaping.
  { pattern: '\\#comment', path: '#comment', ignored: true },
  { pattern: '\\#comment', path: 'xcomment', ignored: false },
  { pattern: '\\!important', path: '!important', ignored: true },
  { pattern: '\\!important', path: 'important', ignored: false },
  { pattern: 'foo\\*bar', path: 'foo*bar', ignored: true },
  { pattern: 'foo\\*bar', path: 'fooXbar', ignored: false },
  // Trailing spaces are stripped unless escaped.
  { pattern: 'foo   ', path: 'foo', ignored: true },
  { pattern: 'foo\\ ', path: 'foo ', ignored: true },
  // Anchoring: a leading or embedded slash pins the pattern to the root.
  { pattern: '/foo', path: 'foo', ignored: true },
  { pattern: '/foo', path: 'a/foo', ignored: false },
  { pattern: 'a/foo', path: 'a/foo', ignored: true },
  { pattern: 'a/foo', path: 'x/a/foo', ignored: false },
  { pattern: 'doc/*.txt', path: 'doc/a.txt', ignored: true },
  { pattern: 'doc/*.txt', path: 'doc/sub/a.txt', ignored: false },
  // Double-asterisk.
  { pattern: '**/foo', path: 'foo', ignored: true },
  { pattern: '**/foo', path: 'a/foo', ignored: true },
  { pattern: '**/foo', path: 'a/b/foo', ignored: true },
  { pattern: 'foo/**', path: 'foo/x', ignored: true },
  { pattern: 'foo/**', path: 'foo/x/y', ignored: true },
  { pattern: 'foo/**', path: 'foo', ignored: false },
  { pattern: 'a/**/b', path: 'a/b', ignored: true },
  { pattern: 'a/**/b', path: 'a/x/b', ignored: true },
  { pattern: 'a/**/b', path: 'a/x/y/b', ignored: true },
  { pattern: 'a/**/b', path: 'x/a/b', ignored: false },
  { pattern: '**/foo/bar', path: 'foo/bar', ignored: true },
  { pattern: '**/foo/bar', path: 'a/foo/bar', ignored: true },
  { pattern: '**', path: 'anything/at/all', ignored: true },
  // Comments and blank lines are not patterns.
  { pattern: '# just a comment', path: '# just a comment', ignored: false },
  { pattern: '', path: 'foo', ignored: false },
  // Negation: later rules win.
  { pattern: '!keep.log', path: 'keep.log', ignored: false },
  { pattern: '!keep.log', path: 'other.log', ignored: false },
]

const MULTI: Array<{ patterns: string[]; path: string; isDir?: boolean; ignored: boolean }> = [
  { patterns: ['*.log', '!keep.log'], path: 'keep.log', ignored: false },
  { patterns: ['*.log', '!keep.log'], path: 'noise.log', ignored: true },
  { patterns: ['!keep.log', '*.log'], path: 'keep.log', ignored: true },
  {
    // A file under an excluded directory cannot be re-included (gitignore(5)).
    patterns: ['build/', '!build/keep.txt'],
    path: 'build/keep.txt',
    ignored: true,
  },
  {
    // Re-including a directory lets its children through.
    patterns: ['logs/*', '!logs/keep/'],
    path: 'logs/keep/x.txt',
    ignored: false,
  },
  { patterns: ['logs/*', '!logs/keep/'], path: 'logs/drop/x.txt', ignored: true },
  { patterns: ['foo', '!foo', 'foo'], path: 'foo', ignored: true },
  { patterns: ['*.md', '!README.md'], path: 'README.md', ignored: false },
  { patterns: ['*.md', '!README.md'], path: 'docs/other.md', ignored: true },
  { patterns: ['/build/', 'dist/'], path: 'a/build', isDir: true, ignored: false },
  { patterns: ['/build/', 'dist/'], path: 'build', isDir: true, ignored: true },
  { patterns: ['node_modules/**'], path: 'node_modules/pkg/index.js', ignored: true },
  { patterns: ['node_modules/'], path: 'node_modules/pkg/index.js', ignored: true },
]

describe('core/ignore — gitignore-style matcher', () => {
  for (const v of VECTORS) {
    it(`${JSON.stringify(v.pattern)} vs ${v.path}${v.isDir ? ' (dir)' : ''}`, () => {
      const m = compileGitignore([v.pattern])
      expect(m.matches(v.path, v.isDir ?? false)).toBe(v.ignored)
    })
  }
  for (const v of MULTI) {
    it(`${JSON.stringify(v.patterns)} vs ${v.path}${v.isDir ? ' (dir)' : ''}`, () => {
      const m = compileGitignore(v.patterns)
      expect(m.matches(v.path, v.isDir ?? false)).toBe(v.ignored)
    })
  }

  it('treats windows-style separators like the rest of core (forward slashes)', () => {
    const m = compileGitignore(['build/'])
    expect(m.matches('a\\build/out.js')).toBe(true)
  })

  it('matcher against an empty pattern list ignores nothing', () => {
    const m = compileGitignore([])
    expect(m.matches('anything')).toBe(false)
  })
})

describe('core/ignore — one documented default set (M1 acceptance)', () => {
  it('keeps the generated/build-system directories hidden', () => {
    // Generated or third-party output: still hidden at any depth because they
    // are conventionally never hand-written source.
    for (const name of [
      'node_modules',
      '.git',
      '__pycache__',
      'dist',
      'build',
      'target',
      '.next',
      '.astro',
      '.svelte-kit',
      '.turbo',
      '.cache',
      '.venv',
      'vendor',
      'coverage',
    ]) {
      expect(DEFAULT_IGNORED_DIRS.has(name)).toBe(true)
    }
  })

  it('stops hiding legitimate project directories at any depth (M0 BUG-12)', () => {
    // M0 (milestones/M0.md §M0.4, BUG-12) acceptance:
    //   "`IGNORED_DIRS` also hides legitimate project dirs at any depth:
    //    `tests`, `build`, `target`, `Public`, `Library`. … default list fixed;
    //    tests with a `src/Library` dir and `__pycache__`."
    // The macOS user-home noise dirs were only meaningful for the pre-M0.1
    // `$HOME` default root; SEC-06 made roots explicit workspaces, where
    // `Library`, `Public`, `Movies`, … are legitimate project names.
    for (const name of [
      'tests',
      'evals',
      'pycache',
      'Library',
      'Applications',
      'Movies',
      'Music',
      'Pictures',
      'Public',
      '.Trash',
    ]) {
      expect(DEFAULT_IGNORED_DIRS.has(name)).toBe(false)
    }
  })

  it('covers the python bytecode directory with its real name only', () => {
    // BUG-12 (M0 rationale): bridge ignored 'pycache' while python emits '__pycache__';
    // the misspelled entry also hid any legit directory literally named `pycache`.
    expect(DEFAULT_IGNORED_DIRS.has('__pycache__')).toBe(true)
    expect(DEFAULT_IGNORED_DIRS.has('pycache')).toBe(false)
  })

  it('BINARY_EXT merges the bridge pack set and the extension set', () => {
    for (const ext of [
      '.png',
      '.jpg',
      '.jpeg',
      '.gif',
      '.webp',
      '.ico',
      '.pdf',
      '.zip',
      '.tar',
      '.gz',
      '.woff',
      '.woff2',
      '.ttf',
      '.eot',
      '.mp4',
      '.mp3',
      '.mov',
      '.exe',
      '.dll',
      '.so',
      '.dylib',
      '.lock',
    ]) {
      expect(BINARY_EXT.has(ext)).toBe(true)
    }
    expect(BINARY_EXT.has('.ts')).toBe(false)
  })

  it('ALLOWED_CODE_EXT keeps the bridge browse allowlist', () => {
    for (const ext of [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
      '.rs',
      '.go',
      '.py',
      '.zig',
      '.c',
      '.cpp',
      '.h',
      '.hpp',
      '.md',
      '.mdx',
      '.json',
      '.toml',
      '.yaml',
      '.yml',
      '.html',
      '.css',
      '.scss',
      '.sql',
      '.sh',
      '.astro',
      '.svelte',
      '.vue',
      '.txt',
    ]) {
      expect(ALLOWED_CODE_EXT.has(ext)).toBe(true)
    }
    expect(ALLOWED_CODE_EXT.has('.png')).toBe(false)
  })

  it('LOCKFILES lists every lockfile the packer must skip', () => {
    for (const name of [
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lockb',
      'Cargo.lock',
    ]) {
      expect(LOCKFILES.has(name)).toBe(true)
    }
  })

  it('isIgnoredDirName rejects dotted and default-ignored directory names', () => {
    expect(isIgnoredDirName('node_modules')).toBe(true)
    expect(isIgnoredDirName('.git')).toBe(true)
    expect(isIgnoredDirName('.venv')).toBe(true)
    expect(isIgnoredDirName('src')).toBe(false)
  })
})
