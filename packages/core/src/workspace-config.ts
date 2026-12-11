/**
 * core/workspace-config — the `.vexel/config.toml` workspace policy file
 * (M70).
 *
 * M70 (milestones/M70.md): "`.vexel/config.toml` schema: deny globs,
 * commands, formatters, size caps, readonly." The M16 `.vexel/policy.toml`
 * subset (readonly, max_file_size, deny_globs) stays valid; the M70 file is
 * the wider schema layered over it with deny-wins precedence:
 *
 *   `deny_globs`     — extra gitignore-style deny globs (M16 field)
 *   `max_file_size`  — per-file write cap in bytes (M16 field)
 *   `readonly`       — deny every write (M16 field)
 *   `commands_allow` — command prefixes the M76 runner may execute
 *   `formatter`      — the workspace's default formatter id (M57 service)
 *
 * Same discipline as the M16 parser (core/workspace.ts): flat keys only,
 * comments (`#`), booleans, non-negative integers and single-line arrays of
 * double-quoted strings. Sections, unknown keys, duplicate keys and
 * multi-line values are rejected with the offending detail — a typo can
 * never silently widen a workspace.
 *
 * Pure string logic only: no `node:` imports, no DOM.
 */

import type { WorkspacePolicy } from './workspace.ts'

/** The M70 config surface (the M16 policy fields plus the two new keys). */
export interface WorkspaceConfig {
  /** Deny every write regardless of path. */
  readonly?: boolean
  /** Per-file write cap in bytes (denies the write, not a silent truncation). */
  maxFileBytes?: number
  /** Extra gitignore-style deny globs, merged over the shared default list. */
  denyGlobs?: string[]
  /** Command prefixes the M76 opt-in runner may execute (none = deny-all). */
  commandsAllow?: string[]
  /** The workspace's default formatter id (resolved by the M57 service). */
  formatter?: string
}

type ConfigKey = 'readonly' | 'max_file_size' | 'deny_globs' | 'commands_allow' | 'formatter'

/** Recognized bare keys; anything else must fail closed (no silent drift). */
function recognizedKey(raw: string): ConfigKey | null {
  if (
    raw === 'readonly' ||
    raw === 'max_file_size' ||
    raw === 'deny_globs' ||
    raw === 'commands_allow' ||
    raw === 'formatter'
  ) {
    return raw
  }
  return null
}

/** Parse one TOML basic string body (`"..."` with `\"` / `\\` escapes). */
function parseTomlString(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
    throw new Error('config.toml: expected a double-quoted string, got ' + raw)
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
    throw new Error('config.toml: unsupported escape \\' + (next ?? ''))
  }
  return out
}

/** Split `["a", "b"]` inner list on top-level commas (no nesting allowed). */
function splitTomlArray(inner: string, key: string): string[] {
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
  if (inString) throw new Error('config.toml: unterminated string in ' + key)
  if (current.trim() !== '') parts.push(current)
  return parts
}

function parseStringArray(valueRaw: string, key: string, lineNo: number): string[] {
  if (!valueRaw.startsWith('[') || !valueRaw.endsWith(']')) {
    throw new Error('config.toml:' + lineNo + ': ' + key + ' must be an array of strings')
  }
  const inner = valueRaw.slice(1, -1).trim()
  const out: string[] = []
  if (inner === '') return out
  for (const part of splitTomlArray(inner, key)) {
    try {
      out.push(parseTomlString(part.trim()))
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error('config.toml:' + lineNo + ': ' + key + ' — ' + detail)
    }
  }
  return out
}

/**
 * Parse the M70 per-workspace config file. Fails closed on sections,
 * unknown keys, duplicate keys and malformed values so a typo can never
 * silently widen a workspace.
 */
export function parseConfigToml(src: string): WorkspaceConfig {
  const cfg: WorkspaceConfig = {}
  const seen = new Set<string>()
  const lines = src.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1
    const line = lines[idx].trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      throw new Error('config.toml:' + lineNo + ': sections are not supported (flat keys only)')
    }
    const eq = line.indexOf('=')
    if (eq === -1) {
      throw new Error('config.toml:' + lineNo + ': expected `key = value`')
    }
    const keyRaw = line.slice(0, eq).trim()
    const valueRaw = line.slice(eq + 1).trim()
    const key = recognizedKey(keyRaw)
    if (!key) {
      throw new Error('config.toml:' + lineNo + ': unknown key "' + keyRaw + '"')
    }
    if (seen.has(key)) {
      throw new Error('config.toml:' + lineNo + ': duplicate key "' + keyRaw + '"')
    }
    seen.add(key)
    if (key === 'readonly') {
      if (valueRaw !== 'true' && valueRaw !== 'false') {
        throw new Error('config.toml:' + lineNo + ': readonly must be true or false')
      }
      cfg.readonly = valueRaw === 'true'
      continue
    }
    if (key === 'max_file_size') {
      const size = Number(valueRaw)
      if (!/^\d+$/.test(valueRaw) || !Number.isSafeInteger(size) || size <= 0) {
        throw new Error('config.toml:' + lineNo + ': max_file_size must be a positive integer')
      }
      cfg.maxFileBytes = size
      continue
    }
    if (key === 'formatter') {
      if (!valueRaw.startsWith('"') || !valueRaw.endsWith('"') || valueRaw.length < 2) {
        throw new Error(
          'config.toml:' + lineNo + ': formatter must be a double-quoted string, got ' + valueRaw
        )
      }
      const value = parseTomlString(valueRaw)
      if (value.trim() === '') {
        throw new Error('config.toml:' + lineNo + ': formatter must be a non-empty string')
      }
      cfg.formatter = value
      continue
    }
    // deny_globs / commands_allow: single-line arrays of double-quoted strings.
    const values = parseStringArray(valueRaw, key, lineNo)
    if (key === 'deny_globs') cfg.denyGlobs = values
    else cfg.commandsAllow = values
  }
  return cfg
}

/**
 * Merge config layers (defaults ← M16 policy.toml ← M70 config.toml ←
 * caller overrides). Precedence: deny globs and command allowlists UNION
 * (a deny/allow is additive), `maxFileBytes` takes the minimum, `readonly`
 * is sticky — `readonly = true` can never be un-set by a later layer, and
 * the formatter is last-wins.
 */
export function mergeWorkspaceConfig(
  ...layers: readonly (WorkspaceConfig | undefined)[]
): WorkspaceConfig {
  const merged: WorkspaceConfig = {}
  const globs: string[] = []
  const commands: string[] = []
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
    for (const command of layer.commandsAllow ?? []) commands.push(command)
    if (typeof layer.formatter === 'string') merged.formatter = layer.formatter
  }
  if (globs.length > 0) merged.denyGlobs = globs
  if (commands.length > 0) merged.commandsAllow = commands
  return merged
}

/** Lift the M16 `.vexel/policy.toml` subset into the M70 config surface. */
export function policyToConfig(policy: WorkspacePolicy | undefined): WorkspaceConfig {
  if (!policy) return {}
  const cfg: WorkspaceConfig = {}
  if (policy.readonly) cfg.readonly = true
  if (typeof policy.maxFileBytes === 'number') cfg.maxFileBytes = policy.maxFileBytes
  if (policy.denyGlobs) cfg.denyGlobs = [...policy.denyGlobs]
  return cfg
}
