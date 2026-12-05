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

const DEFAULT_ALLOW_DOTFILE_NAME = '.env.example'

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
