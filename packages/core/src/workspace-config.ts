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
 * M76 (milestones/M76.md) adds the command definition family — "Commands
 * defined only in trusted `.vexel/config.toml` (name, argv array, cwd, env
 * allowlist, timeout)". Flat keys stay (sections are still rejected); one
 * command is a `command_<name>` key group:
 *
 *   `command_test             = ["pnpm", "vitest", "run"]`  (argv, required)
 *   `command_test_cwd         = "packages/core"`            (safe relative)
 *   `command_test_env         = ["CI", "PATH"]`             (env allowlist)
 *   `command_test_timeout_ms  = 120000`                     (clamped at plan)
 *
 * The `_cwd` / `_env` / `_timeout_ms` suffixes are reserved: a command
 * named `test_cwd` is rejected as ambiguous instead of silently meaning
 * one or the other.
 *
 * Same discipline as the M16 parser (core/workspace.ts): flat keys only,
 * comments (`#`), booleans, non-negative integers and single-line arrays of
 * double-quoted strings. Sections, unknown keys, duplicate keys and
 * multi-line values are rejected with the offending detail — a typo can
 * never silently widen a workspace.
 *
 * Pure string logic only: no `node:` imports, no DOM.
 */

import { SANDBOX_PROFILES } from './sandbox-policy.ts'
import type { WorkspacePolicy } from './workspace.ts'

/** One M76 command definition (the argv is the config bytes, nothing else). */
export interface CommandDef {
  /** The exact argv to exec; argv[0] must be covered by `commands_allow`. */
  argv: string[]
  /** Safe relative directory inside the workspace (optional). */
  cwd?: string
  /** Env keys inherited from the companion process (optional; default none). */
  env?: string[]
  /** Wall-clock budget in ms (optional; clamped by COMMAND_RUN_LIMITS). */
  timeoutMs?: number
  /** M77 sandbox profile (optional; default 'off' = the M76 behavior). */
  sandbox?: string
}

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
  /** The M76 named command definitions, keyed by exact name. */
  commands?: Record<string, CommandDef>
}

type ConfigKey = 'readonly' | 'max_file_size' | 'deny_globs' | 'commands_allow' | 'formatter'

/** The M76 command name grammar (fail-closed: a typo is an error, not a command). */
export const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** The reserved per-command field suffixes (`command_<name>_<suffix>`). */
const COMMAND_FIELD_SUFFIXES = ['cwd', 'env', 'timeout_ms', 'sandbox'] as const

type CommandField = (typeof COMMAND_FIELD_SUFFIXES)[number]

/**
 * Split a `command_*` key into its name and optional field suffix. The
 * suffixes are reserved — a name that itself ends in one is ambiguous and
 * rejected, so `command_test_cwd` can only ever mean the cwd of `test`.
 */
function splitCommandKey(raw: string): { name: string; field: CommandField | null } | null {
  if (!raw.startsWith('command_')) return null
  const rest = raw.slice('command_'.length)
  for (const suffix of COMMAND_FIELD_SUFFIXES) {
    if (rest.endsWith('_' + suffix)) {
      const name = rest.slice(0, -(suffix.length + 1))
      if (!COMMAND_NAME_PATTERN.test(name)) return null
      return { name, field: suffix }
    }
  }
  if (!COMMAND_NAME_PATTERN.test(rest)) return null
  return { name: rest, field: null }
}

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
      // M76: the command definition family rides before the unknown-key
      // refusal — a recognized `command_*` key never falls through.
      const command = splitCommandKey(keyRaw)
      if (command) {
        parseCommandEntry(cfg, seen, keyRaw, command, valueRaw, lineNo)
        continue
      }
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

/** M76 argv shape caps (a config file cannot ask for unbounded argv). */
const COMMAND_ARGV_MAX = 32
const COMMAND_ARG_MAX = 4096
const COMMAND_ENV_MAX = 32

/**
 * Parse one `command_*` entry into `cfg.commands`. Fail-closed shapes:
 * the argv is a non-empty single-line array of short strings, the cwd a
 * safe relative path, the env a string array, the timeout a positive
 * integer. Duplicate keys (raw) are refused by the caller's `seen` set.
 */
function parseCommandEntry(
  cfg: WorkspaceConfig,
  seen: Set<string>,
  keyRaw: string,
  command: { name: string; field: CommandField | null },
  valueRaw: string,
  lineNo: number
): void {
  if (seen.has(keyRaw)) {
    throw new Error('config.toml:' + lineNo + ': duplicate key "' + keyRaw + '"')
  }
  seen.add(keyRaw)
  const { name, field } = command
  const def: CommandDef = cfg.commands?.[name] ?? { argv: [] }
  if (field === null) {
    const argv = parseStringArray(valueRaw, keyRaw, lineNo)
    if (argv.length === 0 || argv.length > COMMAND_ARGV_MAX) {
      throw new Error(
        'config.toml:' +
          lineNo +
          ': ' +
          keyRaw +
          ' must list 1..' +
          COMMAND_ARGV_MAX +
          ' argv entries'
      )
    }
    for (const part of argv) {
      if (part === '' || part.length > COMMAND_ARG_MAX) {
        throw new Error(
          'config.toml:' +
            lineNo +
            ': ' +
            keyRaw +
            ' argv entries must be non-empty (≤ ' +
            COMMAND_ARG_MAX +
            ' chars)'
        )
      }
    }
    def.argv = argv
  } else if (field === 'cwd') {
    if (!valueRaw.startsWith('"') || !valueRaw.endsWith('"')) {
      throw new Error(
        'config.toml:' + lineNo + ': ' + keyRaw + ' must be a double-quoted relative path'
      )
    }
    const cwd = parseTomlString(valueRaw)
    if (!isSafeRelCwd(cwd)) {
      throw new Error(
        'config.toml:' +
          lineNo +
          ': ' +
          keyRaw +
          ' must be a safe relative path inside the workspace'
      )
    }
    def.cwd = cwd
  } else if (field === 'sandbox') {
    if (!valueRaw.startsWith('"') || !valueRaw.endsWith('"')) {
      throw new Error(
        'config.toml:' + lineNo + ': ' + keyRaw + ' must be a double-quoted profile name'
      )
    }
    const profile = parseTomlString(valueRaw)
    if (!(SANDBOX_PROFILES as readonly string[]).includes(profile)) {
      throw new Error(
        'config.toml:' + lineNo + ': ' + keyRaw + ' must be one of ' + SANDBOX_PROFILES.join(', ')
      )
    }
    def.sandbox = profile
  } else if (field === 'env') {
    const env = parseStringArray(valueRaw, keyRaw, lineNo)
    if (env.length > COMMAND_ENV_MAX) {
      throw new Error(
        'config.toml:' + lineNo + ': ' + keyRaw + ' allows at most ' + COMMAND_ENV_MAX + ' env keys'
      )
    }
    def.env = env
  } else {
    const ms = Number(valueRaw)
    if (!/^\d+$/.test(valueRaw) || !Number.isSafeInteger(ms) || ms <= 0) {
      throw new Error('config.toml:' + lineNo + ': ' + keyRaw + ' must be a positive integer (ms)')
    }
    def.timeoutMs = ms
  }
  const commands = cfg.commands ?? {}
  commands[name] = def
  cfg.commands = commands
}

/** A cwd is safe when it is relative, non-escaping and has clean segments. */
function isSafeRelCwd(cwd: string): boolean {
  if (cwd === '' || cwd === '.') return true
  if (cwd.startsWith('/') || cwd.includes('\\')) return false
  return cwd.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
}

/**
 * Merge config layers (defaults ← M16 policy.toml ← M70 config.toml ←
 * caller overrides). Precedence: deny globs and command allowlists UNION
 * (a deny/allow is additive), `maxFileBytes` takes the minimum, `readonly`
 * is sticky — `readonly = true` can never be un-set by a later layer, the
 * formatter is last-wins, and M76 command definitions merge per name with
 * the later layer's definition replacing an earlier one wholesale (a layer
 * never splices another layer's argv — a definition is the config bytes).
 */
export function mergeWorkspaceConfig(
  ...layers: readonly (WorkspaceConfig | undefined)[]
): WorkspaceConfig {
  const merged: WorkspaceConfig = {}
  const globs: string[] = []
  const commands: string[] = []
  const commandDefs: Record<string, CommandDef> = {}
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
    for (const [name, def] of Object.entries(layer.commands ?? {})) {
      commandDefs[name] = def
    }
  }
  if (globs.length > 0) merged.denyGlobs = globs
  if (commands.length > 0) merged.commandsAllow = commands
  if (Object.keys(commandDefs).length > 0) merged.commands = commandDefs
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
