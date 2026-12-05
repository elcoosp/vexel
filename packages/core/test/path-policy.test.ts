import { describe, expect, it } from 'vitest'

import {
  checkRelativePath,
  checkWritePath,
  isInside,
  normalizeRelPath,
  splitSegments,
} from '../src/path-policy'

/**
 * M1 (milestones/M1.md) — core/path-policy acceptance tests:
 *   "Add core/path-policy.ts (normalize, segment checks, deny globs,
 *    isInside(root, p) via path.relative semantics, case-fold option)
 *    used by bridge and FS-Access code."
 */
describe('core/path-policy — splitSegments / normalizeRelPath', () => {
  it('splits on both separators', () => {
    expect(splitSegments('a/b/c')).toEqual(['a', 'b', 'c'])
    expect(splitSegments('a\\b/c')).toEqual(['a', 'b', 'c'])
    expect(splitSegments('')).toEqual([])
  })

  it('normalizes away leading and duplicated separators', () => {
    expect(normalizeRelPath('/a/b')).toBe('a/b')
    expect(normalizeRelPath('a//b')).toBe('a/b')
    expect(normalizeRelPath('a/\\b')).toBe('a/b')
    expect(normalizeRelPath('')).toBe('')
    expect(normalizeRelPath('a/b/')).toBe('a/b')
  })

  it('keeps dot-dot segments so callers can reject them explicitly', () => {
    expect(normalizeRelPath('../x')).toBe('../x')
  })
})

describe('core/path-policy — checkRelativePath (bridge resolveSafePath contract)', () => {
  it('accepts plain relative paths', () => {
    expect(checkRelativePath('src/index.ts').ok).toBe(true)
    expect(checkRelativePath('a/b/c.md').ok).toBe(true)
    expect(checkRelativePath('').ok).toBe(true)
  })

  it('rejects traversal and dot segments', () => {
    expect(checkRelativePath('../out').ok).toBe(false)
    expect(checkRelativePath('a/../..').ok).toBe(false)
    expect(checkRelativePath('..').ok).toBe(false)
    expect(checkRelativePath('.').ok).toBe(false)
    expect(checkRelativePath('a/./b').ok).toBe(false)
    // Bridge-compatible: leading slashes are stripped, never escape the root
    // (resolveSafePath contract — the path stays sandboxed inside ROOT_DIR).
    expect(checkRelativePath('/etc/passwd').ok).toBe(true)
    expect(checkRelativePath('/etc/passwd').segments).toEqual(['etc', 'passwd'])
  })

  it('rejects hidden segments by default (bridge behaviour)', () => {
    expect(checkRelativePath('.git/config').ok).toBe(false)
    expect(checkRelativePath('a/.hidden/x').ok).toBe(false)
    expect(checkRelativePath('.env').ok).toBe(false)
  })

  it('keeps the .env.example carve-out and configurable dotfile policy', () => {
    expect(checkRelativePath('.env.example').ok).toBe(true)
    expect(checkRelativePath('config/.env.example').ok).toBe(true)
    expect(checkRelativePath('.env.local', { allowDotfiles: true }).ok).toBe(true)
  })

  it('enforces deny globs (gitignore-style, from core/ignore)', () => {
    const opts = { denyGlobs: ['*.log', 'secrets/**'] }
    expect(checkRelativePath('src/app.ts', opts).ok).toBe(true)
    expect(checkRelativePath('debug.log', opts).ok).toBe(false)
    expect(checkRelativePath('secrets/key.pem', opts).ok).toBe(false)
    expect(checkRelativePath('src/secrets.txt', opts).ok).toBe(true)
  })

  it('reports the failing segment in the reason', () => {
    const res = checkRelativePath('a/.git/config')
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('.git')
  })
})

describe('core/path-policy — isInside (path.relative semantics, pure)', () => {
  it('accepts children and the root itself', () => {
    expect(isInside('/root', '/root')).toBe(true)
    expect(isInside('/root', '/root/a/b')).toBe(true)
    expect(isInside('/work/proj', '/work/proj/src/index.ts')).toBe(true)
  })

  it('rejects siblings, parents and prefix-lookalikes', () => {
    expect(isInside('/root', '/rootx')).toBe(false)
    expect(isInside('/root', '/other/x')).toBe(false)
    expect(isInside('/root/a', '/root')).toBe(false)
    expect(isInside('/root', '/root/../etc')).toBe(false)
  })

  it('normalizes separators and duplicate slashes', () => {
    expect(isInside('/root', '/root//a//b')).toBe(true)
    expect(isInside('/root/', '/root/a')).toBe(true)
  })

  it('supports case-folding for case-insensitive filesystems', () => {
    expect(isInside('/Users/El', '/Users/el/x')).toBe(false)
    expect(isInside('/Users/El', '/Users/el/x', { caseFold: true })).toBe(true)
  })

  it('works on relative roots as well', () => {
    expect(isInside('proj', 'proj/a')).toBe(true)
    expect(isInside('proj', 'projectile')).toBe(false)
  })
})

/**
 * M0 (milestones/M0.md, SEC-06 / SEC-11) — the shared write-deny policy.
 * The plan's deny list covers git internals, CI workflows, LaunchAgents /
 * StartupItems / systemd user units (login persistence), executables,
 * shell rc files, plist and desktop entries, and requires "One shared deny
 * policy in @vexel/core applied on both paths" (bridge /write-file and the
 * extension save-to-file flow).
 */
describe('core/path-policy — checkWritePath deny matrix (M0.1 SEC-06)', () => {
  it('denies git internals', () => {
    expect(checkWritePath('.git/hooks/pre-commit').ok).toBe(false)
    expect(checkWritePath('project/.git/hooks/pre-commit').ok).toBe(false)
  })

  it('denies CI workflow writes', () => {
    expect(checkWritePath('.github/workflows/pwn.yml').ok).toBe(false)
    expect(checkWritePath('app/.github/workflows/pwn.yml').ok).toBe(false)
  })

  it('denies login-persistence locations (LaunchAgents, Startup)', () => {
    expect(checkWritePath('Library/LaunchAgents/com.evil.plist').ok).toBe(false)
    expect(checkWritePath('Library/StartupItems/com.evil').ok).toBe(false)
    expect(checkWritePath('.config/system/user/service.unit').ok).toBe(false)
  })

  it('denies executables and shell rc files', () => {
    expect(checkWritePath('bin/tool.sh').ok).toBe(false)
    expect(checkWritePath('tool.exe').ok).toBe(false)
    expect(checkWritePath('run.bin').ok).toBe(false)
    expect(checkWritePath('src/normal.ts').ok).toBe(true)
  })

  it('denies macOS login items and desktop entries', () => {
    expect(checkWritePath('Library/LaunchDaemons/x.plist').ok).toBe(false)
    expect(checkWritePath('app.desktop').ok).toBe(false)
  })

  it('keeps traversal and hidden-segment rejections from checkRelativePath', () => {
    expect(checkWritePath('../outside.ts').ok).toBe(false)
    expect(checkWritePath('.zshrc').ok).toBe(false)
    expect(checkWritePath('.env.example').ok).toBe(true)
  })

  it('reports the matching rule as the reason', () => {
    const res = checkWritePath('Library/LaunchAgents/com.evil.plist')
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('write-deny')
  })
})
