/**
 * workspace-config — the per-workspace config loader (bridge half of the
 * `.vexel/config.toml` schema, M70; consumed by the M76 command routes).
 *
 * Mirrors packages/companion/src/workspace-config.ts exactly (the parity
 * discipline): the two policy layers — the M16 `.vexel/policy.toml`
 * subset and the M70 `.vexel/config.toml` schema — merge deny-wins over
 * the core parser. Absent files are safe defaults; a malformed file
 * throws with its `config.toml:` / `policy.toml:` detail and the route
 * answers `E_INVALID` (fail closed, never silent drift).
 */
import fsSync from 'node:fs'
import path from 'node:path'
import {
  mergeWorkspaceConfig,
  parseConfigToml,
  parsePolicyToml,
  policyToConfig,
  type WorkspaceConfig,
} from '@vexel/core'

export type ConfigReadFile = (absPath: string) => string | null

export function defaultConfigReadFile(absPath: string): string | null {
  try {
    return fsSync.readFileSync(absPath, 'utf8')
  } catch {
    return null
  }
}

export function loadWorkspaceConfig(
  wsPath: string,
  readFile: ConfigReadFile = defaultConfigReadFile
): WorkspaceConfig {
  const policyRaw = readFile(path.join(wsPath, '.vexel', 'policy.toml'))
  const configRaw = readFile(path.join(wsPath, '.vexel', 'config.toml'))
  const m16 = policyRaw !== null ? parsePolicyToml(policyRaw) : undefined
  const m70 = configRaw !== null ? parseConfigToml(configRaw) : undefined
  return mergeWorkspaceConfig(policyToConfig(m16), m70)
}
