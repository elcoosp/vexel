/**
 * core/workspace — explicit workspaces, per-workspace policy and platform
 * path rules (M16).
 *
 * M16 (milestones/M16.md): "Replace the `$HOME` default root with
 * user-registered workspaces, enforce `realpath`-based confinement on every
 * filesystem operation, and add per-workspace deny rules." This module is the
 * pure half the bridge FsGuard is built on: the policy file format, the
 * policy merge precedence, the shared default deny list, the platform
 * segment rules (Windows reserved names / alternate data streams) and the
 * workspace selection + registry-envelope validation.
 *
 * Pure string/JSON logic only: no `node:` imports, no DOM — the same code
 * runs in the bridge (Node) and the extension (browser).
 */

import { WRITE_DENY_GLOBS } from './path-policy.ts'

/** Registry envelope version (`workspaces.json`, bumped on breaking change). */
export const WORKSPACE_CONFIG_VERSION = 1

/** A registered workspace: the unit of trust (ROADMAP §A glossary). */
export interface WorkspaceRecord {
  /** Stable selector (`w-<kebab-name>`), what routes address with `ws=`. */
  id: string
  /** Human label shown in the picker / browse `rootLabel`. */
  name: string
  /** Absolute realpath of the workspace root (confinement boundary). */
  path: string
  /** Write-through disabled for this workspace (policy-level deny). */
  readonly?: boolean
}

/** Per-workspace policy (`.vexel/policy.toml`, safe defaults when absent). */
export interface WorkspacePolicy {
  /** Deny every write regardless of path. */
  readonly?: boolean
  /** Per-file write cap in bytes (denies the write, not a silent truncation). */
  maxFileBytes?: number
  /** Extra gitignore-style deny globs, merged over the shared default list. */
  denyGlobs?: string[]
}

/**
 * M16: "Default deny list (shared from core): the `.git` internals, the
 * CI workflow directories, `.ssh`, `.env` files, `*.pem` / `*.key` key
 * material, the LaunchAgents persistence family, and executables." The
 * executables, plists and shell-rc families come from the M0.1 write
 * matrix (`WRITE_DENY_GLOBS`); M16 adds the credential families so a
 * *read-oriented* policy merge still denies them on writes when callers
 * widen segment rules. The globs are spelled out verbatim in the array
 * below (kept out of this comment: a double-star slash run would close a
 * block comment).
 */
export const DEFAULT_WORKSPACE_DENY_GLOBS: readonly string[] = [
  '.git/**',
  '**/.git/**',
  '.github/workflows/**',
  '**/.github/workflows/**',
  '.ssh',
  '**/.ssh',
  '.env*',
  '**/.env*',
  '*.pem',
  '**/*.pem',
  '*.key',
  '**/*.key',
  '*.p12',
  '**/*.p12',
  '**/LaunchAgents/**',
  '**/LaunchDaemons/**',
  ...WRITE_DENY_GLOBS,
]

// ---------------------------------------------------------------------------
// .vexel/policy.toml — a deliberately tiny, fail-closed TOML subset.
// ---------------------------------------------------------------------------

interface PolicyKey {
  key: 'readonly' | 'max_file_size' | 'deny_globs'
}

/** Recognized bare keys; anything else must fail closed (no silent drift). */
function recognizedKey(raw: string): PolicyKey['key'] | null {
  if (raw === 'readonly' || raw === 'max_file_size' || raw === 'deny_globs') return raw
  return null
}

/** Parse one TOML basic string body (`"..."` with `\"` / `\\` escapes). */
function parseTomlString(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
    throw new Error('policy.toml: expected a double-quoted string, got ' + raw)
  }
  const body = raw.slice(1, -1)
  let out = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = body[i + 1]
    if (next === '"' || next === '\\') {
      out += next
      i += 1
      continue
    }
    throw new Error('policy.toml: unsupported escape \\' + (next ?? ''))
  }
  return out
}

/**
 * Parse the per-workspace policy file. Supported subset: comments (`#`),
 * the three documented bare keys, booleans, non-negative integers and
 * single-line arrays of double-quoted strings. Sections, unknown keys,
 * duplicate keys and multi-line values are rejected with the offending
 * detail so a typo can never silently widen a workspace.
 */
export function parsePolicyToml(src: string): WorkspacePolicy {
  const policy: WorkspacePolicy = {}
  const seen = new Set<string>()
  const lines = src.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1
    const line = lines[idx].trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      throw new Error('policy.toml:' + lineNo + ': sections are not supported (flat keys only)')
    }
    const eq = line.indexOf('=')
    if (eq === -1) {
      throw new Error('policy.toml:' + lineNo + ': expected `key = value`')
    }
    const keyRaw = line.slice(0, eq).trim()
    const valueRaw = line.slice(eq + 1).trim()
    const key = recognizedKey(keyRaw)
    if (!key) {
      throw new Error('policy.toml:' + lineNo + ': unknown key "' + keyRaw + '"')
    }
    if (seen.has(key)) {
      throw new Error('policy.toml:' + lineNo + ': duplicate key "' + keyRaw + '"')
    }
    seen.add(key)
    if (key === 'readonly') {
      if (valueRaw !== 'true' && valueRaw !== 'false') {
        throw new Error('policy.toml:' + lineNo + ': readonly must be true or false')
      }
      policy.readonly = valueRaw === 'true'
      continue
    }
    if (key === 'max_file_size') {
      const size = Number(valueRaw)
      if (!/^\d+$/.test(valueRaw) || !Number.isSafeInteger(size) || size <= 0) {
        throw new Error('policy.toml:' + lineNo + ': max_file_size must be a positive integer')
      }
      policy.maxFileBytes = size
      continue
    }
    // deny_globs: single-line array of double-quoted strings.
    if (!valueRaw.startsWith('[') || !valueRaw.endsWith(']')) {
      throw new Error('policy.toml:' + lineNo + ': deny_globs must be an array of strings')
    }
    const inner = valueRaw.slice(1, -1).trim()
    const globs: string[] = []
    if (inner !== '') {
      for (const part of splitTomlArray(inner)) {
        globs.push(parseTomlString(part.trim()))
      }
    }
    policy.denyGlobs = globs
  }
  return policy
}

/** Split `["a", "b"]` inner list on top-level commas (no nesting allowed). */
function splitTomlArray(inner: string): string[] {
  const parts: string[] = []
  let current = ''
  let inString = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === '"' || (ch === '\\' && inString)) {
      inString = ch === '"' ? !inString : inString
      current += ch
      continue
    }
    if (ch === ',' && !inString) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (inString) throw new Error('policy.toml: unterminated string in deny_globs')
  if (current.trim() !== '') parts.push(current)
  return parts
}

/**
 * Merge policy layers (defaults ← workspace file ← caller overrides).
 * Precedence: deny globs UNION (a deny always wins), `maxFileBytes` takes
 * the minimum, `readonly` is sticky — `readonly = true` can never be
 * un-set by a later layer.
 */
export function mergeWorkspacePolicy(
  ...layers: readonly (WorkspacePolicy | undefined)[]
): WorkspacePolicy {
  const merged: WorkspacePolicy = {}
  const globs: string[] = []
  for (const layer of layers) {
    if (!layer) continue
    if (layer.readonly) merged.readonly = true
    if (typeof layer.maxFileBytes === 'number') {
      merged.maxFileBytes =
        merged.maxFileBytes === undefined
          ? layer.maxFileBytes
          : Math.min(merged.maxFileBytes, layer.maxFileBytes)
    }
    for (const glob of layer.denyGlobs ?? []) globs.push(glob)
  }
  if (globs.length > 0) merged.denyGlobs = globs
  return merged
}

// ---------------------------------------------------------------------------
// Platform segment rules (M16 acceptance: Windows / macOS cases).
// ---------------------------------------------------------------------------

/** Windows reserved device names, case-insensitive, with or without extension. */
const WINDOWS_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 9 }, (_, i) => 'COM' + String(i + 1)),
  ...Array.from({ length: 9 }, (_, i) => 'LPT' + String(i + 1)),
])

export interface PlatformRuleResult {
  ok: boolean
  reason?: string
}

/**
 * Platform-specific segment rules (M16: "reject Windows reserved names and
 * alternate data streams"). Applied by the FsGuard with the runtime
 * platform; POSIX platforms only get the universal rules.
 */
export function checkPlatformSegments(
  segments: readonly string[],
  platform: 'windows' | 'macos' | 'linux' | string
): PlatformRuleResult {
  if (platform !== 'windows') return { ok: true }
  for (const seg of segments) {
    // NTFS alternate data streams (`file.ts:stream`) and drive-absolute
    // forms (`C:`) both live in a colon.
    if (seg.includes(':')) {
      return { ok: false, reason: 'colon in segment "' + seg + '" (ADS / drive form)' }
    }
    const base = seg.slice(0, seg.lastIndexOf('.') === -1 ? seg.length : seg.indexOf('.'))
    if (WINDOWS_RESERVED_NAMES.has(base.toUpperCase())) {
      return { ok: false, reason: 'reserved Windows device name "' + seg + '"' }
    }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Workspace selection and the registry envelope.
// ---------------------------------------------------------------------------

export interface WorkspaceLike {
  id: string
  name: string
}

/**
 * Resolve a user-facing workspace selector: exact id, exact name, then a
 * UNIQUE id prefix. Empty selects the first workspace (back-compat with the
 * single-root era). Unknown or ambiguous selectors return null — the caller
 * answers `E_DENIED` (M16: "Operations outside registered workspaces fail
 * with `E_DENIED`").
 */
export function selectWorkspace<T extends WorkspaceLike>(
  workspaces: readonly T[],
  requested: string
): T | null {
  const req = requested.trim()
  if (req === '') return workspaces[0] ?? null
  for (const ws of workspaces) {
    if (ws.id === req) return ws
  }
  for (const ws of workspaces) {
    if (ws.name === req) return ws
  }
  const prefixMatches = workspaces.filter((ws) => ws.id.startsWith(req))
  return prefixMatches.length === 1 ? prefixMatches[0] : null
}

interface RegistryFile {
  version: number
  workspaces: WorkspaceRecord[]
}

/**
 * Validate a registry file body. Fails closed on wrong versions,
 * non-object envelopes, malformed records and duplicate ids/paths — a
 * corrupted config must never widen what the bridge exposes.
 */
export function parseWorkspaceConfig(src: string): WorkspaceRecord[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(src)
  } catch (err: unknown) {
    throw new Error(
      'workspaces.json: invalid JSON (' + (err instanceof Error ? err.message : String(err)) + ')'
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('workspaces.json: expected a JSON object envelope')
  }
  const envelope = parsed as { version?: unknown; workspaces?: unknown }
  if (envelope.version !== WORKSPACE_CONFIG_VERSION) {
    throw new Error('workspaces.json: unsupported version ' + String(envelope.version))
  }
  if (!Array.isArray(envelope.workspaces)) {
    throw new Error('workspaces.json: "workspaces" must be an array')
  }
  const records: WorkspaceRecord[] = []
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const raw of envelope.workspaces) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('workspaces.json: each workspace must be an object')
    }
    const rec = raw as Record<string, unknown>
    const id = rec.id
    const name = rec.name
    const wsPath = rec.path
    if (typeof id !== 'string' || !/^w-[a-z0-9][a-z0-9-]*$/.test(id)) {
      throw new Error(
        'workspaces.json: workspace id must match w-<kebab> (got ' +
          JSON.stringify(id ?? null) +
          ')'
      )
    }
    if (typeof name !== 'string' || name.trim() === '') {
      throw new Error('workspaces.json: workspace name must be a non-empty string')
    }
    if (typeof wsPath !== 'string' || !pathLikeIsAbsolute(wsPath)) {
      throw new Error(
        'workspaces.json: workspace path must be absolute (got ' +
          JSON.stringify(wsPath ?? null) +
          ')'
      )
    }
    if (ids.has(id)) throw new Error('workspaces.json: duplicate workspace id "' + id + '"')
    if (paths.has(wsPath))
      throw new Error('workspaces.json: duplicate workspace path "' + wsPath + '"')
    ids.add(id)
    paths.add(wsPath)
    const record: WorkspaceRecord = { id, name: name.trim(), path: wsPath }
    if (rec.readonly === true) record.readonly = true
    records.push(record)
  }
  return records
}

/** Absolute-path shape check without `node:path` (POSIX + Windows drive forms). */
function pathLikeIsAbsolute(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
}

/** Serialize the registry envelope (stable key order, trailing newline). */
export function serializeWorkspaceConfig(records: readonly WorkspaceRecord[]): string {
  const file: RegistryFile = { version: WORKSPACE_CONFIG_VERSION, workspaces: [...records] }
  return JSON.stringify(file, null, 2) + '\n'
}

/** Derive the registry id from a display name (`w-` + kebab-case). */
export function workspaceIdFromName(name: string): string {
  const kebab = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return 'w-' + (kebab === '' ? 'workspace' : kebab)
}
