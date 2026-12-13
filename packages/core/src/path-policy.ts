/**
 * core/path-policy — relative-path checks with path.relative semantics.
 *
 * M1 (milestones/M1.md): "Add core/path-policy.ts (normalize, segment
 * checks, deny globs, `isInside(root, p)` via path.relative semantics,
 * case-fold option) used by bridge and FS-Access code."
 *
 * Pure string/segment logic: no `node:path`, no DOM — the same policy runs
 * in the bridge, the extension and (later) the companion.
 */

import { compileGitignore } from './ignore.ts'

export interface PathCheckOptions {
  /** gitignore-style patterns that must never pass (matched on the normalized path). */
  denyGlobs?: readonly string[]
  /** Allow dotted segments (off by default). */
  allowDotfiles?: boolean
  /** A single dotted file name that is always allowed (default `.env.example`). */
  allowDotfileName?: string
}

export interface PathCheckResult {
  ok: boolean
  /** Present when `ok` is false; names the offending segment or rule. */
  reason?: string
  /** The normalized segments when the path is acceptable. */
  segments?: string[]
}

/** Split on both separators, dropping empties. */
export function splitSegments(rel: string): string[] {
  return rel.split(/[/\\]+/).filter((s) => s !== '')
}

/**
 * Normalize a relative path: strip leading separators, collapse duplicated
 * separators, always use `/`. `..` segments are preserved so callers can
 * reject them explicitly.
 */
export function normalizeRelPath(rel: string): string {
  return splitSegments(rel.replace(/^[/\\]+/, '')).join('/')
}

interface ResolvedSegments {
  segments: string[]
}

/** Resolve `.`/`..` segments lexically (path.relative-style normalization). */
function resolveSegments(parts: string[]): ResolvedSegments {
  const out: string[] = []
  for (const seg of parts) {
    if (seg === '.') continue
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else out.push('..')
      continue
    }
    out.push(seg)
  }
  return { segments: out }
}

export interface IsInsideOptions {
  /** Compare case-insensitively (case-preserving filesystems like macOS). */
  caseFold?: boolean
}

/**
 * True when `p` is `root` itself or lives underneath it, using path.relative
 * semantics (`..` resolved lexically, never string-prefix comparison).
 */
export function isInside(root: string, p: string, opts?: IsInsideOptions): boolean {
  const norm = (v: string): string[] =>
    resolveSegments(splitSegments(v.replace(/^[/\\]+/, ''))).segments
  const rootSegs = norm(root)
  const pSegs = norm(p)
  const fold = (v: string): string => (opts?.caseFold ? v.toLowerCase() : v)
  if (pSegs.length < rootSegs.length) return false
  for (let i = 0; i < rootSegs.length; i++) {
    if (fold(rootSegs[i]) !== fold(pSegs[i])) return false
  }
  return true
}

/**
 * The platform's default filesystem case class (M102 matrix input): win32
 * and darwin mount case-insensitive filesystems by default, linux (ext4,
 * and the WSL2 ext4 side) is case-sensitive. The policy's `caseFold` option
 * is how a caller matches this class when comparing paths lexically.
 */
export function isCaseSensitive(platform: 'linux' | 'darwin' | 'win32'): boolean {
  return platform === 'linux'
}

const DEFAULT_ALLOW_DOTFILE_NAME = '.env.example'

/**
 * M0.1 (milestones/M0.md, SEC-06): the write deny list from the plan —
 * git internals, CI workflow directories, LaunchAgents / LaunchDaemons /
 * StartupItems (login persistence), shell rc files, plist and desktop
 * entries — expressed as gitignore-style globs matched on the normalized
 * relative path; executables are additionally handled by extension below.
 */
export const WRITE_DENY_GLOBS: readonly string[] = [
  '.git/',
  '**/.git/',
  '.github/workflows/',
  '**/.github/workflows/',
  'Library/LaunchAgents/',
  'Library/LaunchDaemons/',
  'Library/StartupItems/',
  '**/LaunchAgents/',
  '**/LaunchDaemons/',
  '**/StartupItems/',
  '.config/system/user/',
  '**/.config/system/user/',
  '*.plist',
  '**/*.plist',
  '*.desktop',
  '**/*.desktop',
  '*.sh',
  '**/*.sh',
  '*.bash',
  '**/*.bash',
  '*.exe',
  '**/*.exe',
  '*.msi',
  '**/*.msi',
  '*.apk',
  '**/*.apk',
  '*.dll',
  '**/*.dll',
  '*.so',
  '**/*.so',
  '*.dylib',
  '**/*.dylib',
  '*.bin',
  '**/*.bin',
  '*.command',
  '**/*.command',
  '*.bat',
  '**/*.bat',
  '*.cmd',
  '**/*.cmd',
  '*.ps1',
  '**/*.ps1',
  '*.jar',
  '**/*.jar',
]

/**
 * Executable / native-machine-code extensions that must never be written by
 * the AI save flow, independent of any glob (SEC-06: "executables").
 */
export const EXECUTABLE_WRITE_EXTS: ReadonlySet<string> = new Set([
  '.exe',
  '.msi',
  '.apk',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.command',
  '.bat',
  '.cmd',
  '.ps1',
  '.jar',
  '.sh',
  '.bash',
])

/**
 * M0.1 (SEC-06 / SEC-11): the ONE write policy shared by the bridge
 * `/write-file` endpoint and the extension save-to-file path. Combines the
 * segment rules from `checkRelativePath` (traversal, hidden segments, deny
 * globs) with the write-specific deny matrix above.
 *
 * Returns `{ok: false, reason: 'write-deny: …'}` so callers can surface a
 * stable policy denial instead of a raw filesystem error.
 */
export function checkWritePath(rel: string, opts?: PathCheckOptions): PathCheckResult {
  const base = checkRelativePath(rel, opts)
  if (!base.ok) return { ok: false, reason: 'write-deny: ' + base.reason }
  const cleaned = normalizeRelPath(rel)
  const denyOpts = opts?.denyGlobs ? [...WRITE_DENY_GLOBS, ...opts.denyGlobs] : WRITE_DENY_GLOBS
  const matcher = compileGitignore(denyOpts)
  if (matcher.matches(cleaned)) {
    return { ok: false, reason: 'write-deny: path is on the SEC-06 deny list' }
  }
  const last = cleaned.lastIndexOf('/')
  const fileName = last === -1 ? cleaned : cleaned.slice(last + 1)
  const dotIdx = fileName.lastIndexOf('.')
  const ext = dotIdx > -1 ? fileName.slice(dotIdx).toLowerCase() : ''
  if (EXECUTABLE_WRITE_EXTS.has(ext)) {
    return { ok: false, reason: 'write-deny: executable files are never written (SEC-06)' }
  }
  return { ok: true, segments: base.segments }
}

/**
 * Check a relative path against the shared policy:
 * traversal (`..`), `.` segments and hidden segments are rejected (with the
 * documented `.env.example` carve-out), and optional `denyGlobs` are enforced.
 * Leading separators are stripped (bridge `resolveSafePath` contract) so the
 * path stays sandboxed inside the caller's root.
 */
export function checkRelativePath(rel: string, opts?: PathCheckOptions): PathCheckResult {
  const cleaned = normalizeRelPath(rel)
  const segments = splitSegments(cleaned)
  const dotAllow =
    opts?.allowDotfileName === undefined ? DEFAULT_ALLOW_DOTFILE_NAME : opts.allowDotfileName
  for (const seg of segments) {
    if (seg === '..') return { ok: false, reason: 'traversal segment ".."' }
    if (seg === '.') return { ok: false, reason: 'dot segment "."' }
    if (seg.startsWith('.')) {
      if (opts?.allowDotfiles) continue
      if (dotAllow !== null && seg === dotAllow) continue
      return { ok: false, reason: 'hidden segment "' + seg + '"' }
    }
  }
  if (opts?.denyGlobs && opts.denyGlobs.length > 0) {
    const matcher = compileGitignore(opts.denyGlobs)
    if (matcher.matches(cleaned)) {
      return { ok: false, reason: 'denied by policy glob' }
    }
  }
  return { ok: true, segments }
}
