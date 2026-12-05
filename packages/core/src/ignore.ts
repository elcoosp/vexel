/**
 * core/ignore — the single documented default set of ignored directory names,
 * binary extensions, packable code extensions and lockfiles, plus a
 * .gitignore-style matcher.
 *
 * M1 (milestones/M1.md): "Move IGNORED_DIRS, BINARY_EXT, ALLOWED_CODE_EXT,
 * lockfile list into core/ignore with one documented default set and
 * .gitignore-style matcher (glob → regex, negation, anchoring, directory-only
 * rules)." The sets below merge the three variants that previously drifted
 * between `packages/bridge/src/server.ts` (browse + pack), the
 * `packages/extension` pack-folder locals and `features/local-fs.ts` (PAT-03).
 */

/**
 * Directory names every consumer must skip when walking a tree.
 *
 * Documented union of the historical variants, revised by M0 BUG-12
 * (milestones/M0.md §M0.4): "IGNORED_DIRS also hides legitimate project dirs
 * at any depth: `tests`, `build`, `target`, `Public`, `Library`. … default
 * list fixed". The set now only hides generated/third-party output that is
 * conventionally never hand-written source. Source-like directories
 * (`tests`, `evals`), workspace-legitimate names (`Public`, `Library`, the
 * macOS user-home dirs) and the misspelled `pycache` entry no longer match;
 * per-directory noise above the default set belongs in `.gitignore`, which
 * the git-discovered pack path and consumers honor.
 */
export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = new Set([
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
])

/** Binary extensions that must never be packed or browsed as text. */
export const BINARY_EXT: ReadonlySet<string> = new Set([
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
])

/** Text extensions offered by `@` file browsing (bridge allowlist). */
export const ALLOWED_CODE_EXT: ReadonlySet<string> = new Set([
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
])

/** Lockfiles the packer must always skip (generated, huge, low signal). */
export const LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
])

/** True when a directory entry must be skipped by name (dotfiles + default set). */
export function isIgnoredDirName(name: string): boolean {
  return name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(name)
}

interface CompiledRule {
  negated: boolean
  dirOnly: boolean
  anchored: boolean
  re: RegExp
}

function escapeRegexChar(ch: string): string {
  return /[a-zA-Z0-9_]/.test(ch) || ch === ' ' ? ch : '\\' + ch
}

function translateGlobBody(pattern: string): string {
  let re = ''
  let i = 0
  const n = pattern.length
  while (i < n) {
    const ch = pattern[i]
    if (ch === '\\' && i + 1 < n) {
      re += escapeRegexChar(pattern[i + 1])
      i += 2
      continue
    }
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `**` — span segments depending on position.
        if (pattern[i + 2] === '/') {
          re += '(?:[^/]+/)*'
          i += 3
          continue
        }
        if (re.endsWith('/') && i + 2 >= n) {
          // `a/**` — everything below `a/`, but not `a` itself.
          re += '.*'
          i += 2
          continue
        }
        if (re === '' && n === 2) {
          re += '.*'
          i += 2
          continue
        }
        re += '[^/]*'
        i += 2
        continue
      }
      re += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      re += '[^/]'
      i += 1
      continue
    }
    if (ch === '[') {
      const end = pattern.indexOf(']', i + 1)
      if (end !== -1) {
        let inner = pattern.slice(i + 1, end)
        let negatedClass = false
        if (inner.startsWith('!') || inner.startsWith('^')) {
          negatedClass = true
          inner = inner.slice(1)
        }
        inner = inner.replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
        re += '[' + (negatedClass ? '^' : '') + inner + ']'
        i = end + 1
        continue
      }
      re += '\\['
      i += 1
      continue
    }
    re += escapeRegexChar(ch)
    i += 1
  }
  return re
}

function compileRule(rawPattern: string): CompiledRule | null {
  let p = rawPattern
  // Blank lines and comments are not patterns.
  if (p === '' || p.startsWith('#')) return null
  // Trailing spaces are insignificant unless escaped with a backslash.
  const trailing = /\s+$/.exec(p)
  if (trailing) {
    const cut = p.length - trailing[0].length
    if (cut === 0 || p[cut - 1] !== '\\') p = p.slice(0, cut)
  }
  if (p === '') return null
  let negated = false
  if (p.startsWith('!')) {
    negated = true
    p = p.slice(1)
  }
  if (p === '') return null
  let dirOnly = false
  while (p.endsWith('/')) {
    dirOnly = true
    p = p.slice(0, -1)
  }
  if (p === '') return null
  const anchored = p.includes('/')
  if (p.startsWith('/')) p = p.slice(1)
  if (p === '') return null
  const body = translateGlobBody(p)
  const re = new RegExp('^' + body + '$')
  return { negated, dirOnly, anchored, re }
}

export interface GitignoreMatcher {
  /** True when `relPath` is ignored. `isDir` matters for directory-only rules. */
  matches(relPath: string, isDir?: boolean): boolean
}

/**
 * Compile `.gitignore`-style patterns into a matcher.
 *
 * Supported subset (documented): literal names, `*` / `?` / `[...]` globs,
 * `**` spanning segments, `!` negation with git's "cannot re-include under an
 * excluded directory" rule, leading/trailing-slash anchoring and
 * directory-only rules.
 */
export function compileGitignore(patterns: readonly string[]): GitignoreMatcher {
  const rules: CompiledRule[] = []
  for (const raw of patterns) {
    const rule = compileRule(raw)
    if (rule) rules.push(rule)
  }

  const matchRule = (rule: CompiledRule, rel: string, isDir: boolean): boolean => {
    if (rule.dirOnly && !isDir) return false
    if (rule.anchored) return rule.re.test(rel)
    const base = rel.slice(rel.lastIndexOf('/') + 1)
    return rule.re.test(base)
  }

  const lastMatch = (rel: string, isDir: boolean): boolean | null => {
    let state: boolean | null = null
    for (const rule of rules) {
      if (matchRule(rule, rel, isDir)) state = !rule.negated
    }
    return state
  }

  const matches = (relPath: string, isDir = false): boolean => {
    const rel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (rel === '') return false
    // gitignore(5): a file under an excluded directory is ignored, and no
    // negation may re-include it while the parent stays excluded.
    const segments = rel.split('/')
    for (let i = 1; i < segments.length; i++) {
      const prefix = segments.slice(0, i).join('/')
      if (lastMatch(prefix, true) === true) return true
    }
    return lastMatch(rel, isDir) === true
  }

  return { matches }
}
