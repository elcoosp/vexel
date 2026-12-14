/**
 * core/plugin-runtime — the M141 sandboxed plugin runtime (pure half).
 *
 *   M141 (milestones/M141.md): "Design and build the plugin runtime:
 *   plugins run in isolated sandboxed iframes/Workers, communicate over a
 *   typed message channel, and receive only capabilities granted by the
 *   user." / "A plugin system is only acceptable for a tool with file
 *   access if isolation is structural. MV3 forbids remote code, so plugins
 *   ship as reviewed bundles."
 *
 * Scope pinned here (quoted verbatim):
 * - "Plugin manifest (vexel-plugin.json): id, version, permissions,
 *   contributions, min host version, integrity hash." — the fail-closed
 *   parser answers ONE violation per rule (the M23/M88 discipline); unknown
 *   permissions, unknown contribution kinds and unknown top-level fields
 *   all violate; the host-version gate refuses manifests that need a newer
 *   runtime.
 * - "Capability broker enforcing grants and logging to the audit log." —
 *   ONE decision table ({@link decidePluginCapability}) answers every
 *   call: unknown capability → undeclared → ungranted → session-expired,
 *   in that order, fail-closed. Every decision (allowed AND denied) is
 *   emitted as an M75 audit input on the injected sink.
 * - "Lifecycle: install, enable, update, disable, crash isolation and
 *   resource limits." — the transition table ({@link transitionPlugin})
 *   refuses invalid moves and version downgrades; {@link tickPluginBudget}
 *   bounds inbound messages per 60 s window; {@link PLUGIN_LIMITS} bounds
 *   pending calls, timeouts, restarts and storage.
 * - "Reviewed-bundle loading from extension storage with hash
 *   verification." — {@link bundleHash} canonicalizes over sorted paths,
 *   {@link verifyPluginBundle} refuses hash mismatches (timing-safe
 *   compare over the M15 primitive), path escapes, a missing entry and
 *   oversized entries.
 *
 * Isolation model (ADR 0104): the runtime NEVER executes plugin code
 * itself. Plugins run inside a sandbox bound through the
 * {@link PluginSandboxPort} — a module Worker in the extension (the real
 * binding lives in `packages/extension/src/plugins/worker-sandbox.ts`) —
 * and the sandbox channel carries only the typed messages below. There is
 * no DOM, storage or network primitive on the channel: a plugin can reach
 * the host ONLY through a capability call, and every call passes the
 * broker. Host→plugin event delivery rides the same grant table.
 *
 * Crash semantics (two classes, both answering "Crashing or looping
 * plugins are terminated without affecting the host."):
 * - Sandbox-initiated crashes (`onExit('crash')`, worker error) get the
 *   bounded restart budget — up to {@link PLUGIN_LIMITS.maxRestarts}
 *   respawns, then auto-disable.
 * - Host-initiated terminations for misbehavior (a pending call past
 *   {@link PLUGIN_LIMITS.callTimeoutMs} swept by {@link PluginRuntime.sweep},
 *   or a message flood past the budget) terminate the plugin and park it
 *   in the `crashed` state WITHOUT an automatic respawn — restarting an
 *   unresponsive plugin would only burn the budget again. The user
 *   re-enables explicitly.
 *
 * Pure logic only: no `node:` imports, no DOM, no Worker constructor —
 * every environment seam (sandbox, bundle store, grants, audit sink,
 * clock) is an injected port, so the whole table is headless-testable.
 */

import { sha256Hex, timingSafeEqualBytes } from './bridge-auth.ts'
import type { AuditEntryInput } from './audit-log.ts'

export type { AuditEntryInput }

/** The manifest schema (M141 scope: "Plugin manifest (vexel-plugin.json)"). */
export const PLUGIN_MANIFEST_SCHEMA = 'vexel.plugin-manifest/v1'

/** The runtime host version the manifest's `minHostVersion` gate compares against. */
export const PLUGIN_HOST_VERSION = '1.0.0'

/** The fixed bundle entry path a reviewed bundle must ship. */
export const PLUGIN_ENTRY_PATH = 'plugin/entry.js'

/**
 * The capability vocabulary (M141: "receive only capabilities granted by
 * the user" / acceptance: "A plugin cannot access page DOM, storage or
 * network without grant."). The list is closed — anything else is
 * `unknown-capability` — and `network.fetch` is never granted by install.
 */
export const PLUGIN_CAPABILITIES = [
  'composer.read',
  'composer.insert',
  'selection.read',
  'context.read',
  'code.read',
  'notify',
  'storage.own',
  'network.fetch',
] as const

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number]

/** The install-prompt copy per capability ("Permissions are shown at install"). */
export const PLUGIN_CAPABILITY_SUMMARIES: Record<PluginCapability, string> = {
  'composer.read': 'Read the text you typed in the composer.',
  'composer.insert': 'Insert text into the composer on your action.',
  'selection.read': 'Read the text you selected on the page.',
  'context.read': 'Receive the workspace context Vexel attaches for you.',
  'code.read': 'Read the code blocks shown in the conversation.',
  notify: 'Show notifications inside Vexel.',
  'storage.own': 'Store its own settings in a private, plugin-scoped area.',
  'network.fetch': 'Contact the network addresses you approve. Never granted by default.',
}

/** The M142 contribution kinds the manifest may declare (frozen vocabulary). */
export const PLUGIN_CONTRIBUTION_KINDS = [
  'commands',
  'contextProviders',
  'blockActions',
  'panels',
  'settings',
  'skills',
] as const

export type PluginContributionKind = (typeof PLUGIN_CONTRIBUTION_KINDS)[number]

/** The resource limits (M141: "crash isolation and resource limits"). */
export const PLUGIN_LIMITS = {
  maxMessagesPerMinute: 240,
  maxPendingCalls: 8,
  callTimeoutMs: 8_000,
  maxRestarts: 3,
  maxStorageBytes: 262_144,
  maxContributionsPerKind: 32,
  maxEntryBytes: 1_000_000,
  maxFiles: 64,
} as const

/** One declared contribution (commands, providers, panels, …). */
export interface PluginContribution {
  id: string
  title?: string
}

const MINUTE = 60_000

/** The reviewed plugin manifest, exactly as `vexel-plugin.json` parses. */
export interface PluginManifestV1 {
  schema: typeof PLUGIN_MANIFEST_SCHEMA
  id: string
  name: string
  version: string
  minHostVersion: string
  permissions: PluginCapability[]
  contributions: Partial<Record<PluginContributionKind, PluginContribution[]>>
  integrity: { algorithm: 'sha256'; bundleHash: string }
}

/** One manifest violation — one violation class per rule, named. */
export type PluginManifestViolationCode =
  | 'json'
  | 'schema'
  | 'id'
  | 'name'
  | 'version'
  | 'min-host-version'
  | 'permissions'
  | 'contributions'
  | 'integrity'

export interface PluginManifestViolation {
  code: PluginManifestViolationCode
  field: string
  message: string
}

export type PluginManifestParseResult =
  | { ok: true; value: PluginManifestV1 }
  | { ok: false; violation: PluginManifestViolation }

const MANIFEST_ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const SEMVER_RE = /^\d+\.\d+\.\d+$/
const HEX64_RE = /^[0-9a-f]{64}$/
const NAME_MAX = 80
const TITLE_MAX = 120

function violation(code: PluginManifestViolationCode, field: string, message: string) {
  return { ok: false as const, violation: { code, field, message } }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function kebabOk(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && MANIFEST_ID_RE.test(v)
}

/**
 * Compare two `x.y.z` versions numerically. Missing components count as 0.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    const ca = pa[i] ?? 0
    const cb = pb[i] ?? 0
    if (ca < cb) return -1
    if (ca > cb) return 1
  }
  return 0
}

/** The manifest's min-host gate: a manifest needing a newer runtime is refused at install. */
export function hostSupportsManifest(
  manifest: PluginManifestV1
): { ok: true } | { ok: false; reason: 'host-unsupported' } {
  return compareVersions(manifest.minHostVersion, PLUGIN_HOST_VERSION) <= 0
    ? { ok: true }
    : { ok: false, reason: 'host-unsupported' }
}

/** Validate the manifest shape fail-closed — one violation per rule. */
export function validatePluginManifest(value: unknown): PluginManifestParseResult {
  if (!isPlainObject(value)) return violation('schema', '', 'expected a JSON object')
  const known = [
    'schema',
    'id',
    'name',
    'version',
    'minHostVersion',
    'permissions',
    'contributions',
    'integrity',
  ]
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) return violation('schema', key, 'unknown field')
  }
  if (value['schema'] !== PLUGIN_MANIFEST_SCHEMA) {
    return violation('schema', 'schema', 'expected ' + PLUGIN_MANIFEST_SCHEMA)
  }
  if (!kebabOk(value['id'], 64)) return violation('id', 'id', 'expected kebab-case id ≤ 64 chars')
  const name = value['name']
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > NAME_MAX) {
    return violation('name', 'name', 'expected a non-empty name ≤ ' + String(NAME_MAX) + ' chars')
  }
  for (const [field, code] of [
    ['version', 'version'],
    ['minHostVersion', 'min-host-version'],
  ] as const) {
    const v = value[field]
    if (typeof v !== 'string' || !SEMVER_RE.test(v)) {
      return violation(code, field, 'expected x.y.z')
    }
  }
  const permissions = value['permissions']
  if (!Array.isArray(permissions))
    return violation('permissions', 'permissions', 'expected an array')
  const seen = new Set<string>()
  for (const p of permissions) {
    if (!PLUGIN_CAPABILITIES.includes(p as PluginCapability)) {
      return violation('permissions', 'permissions', 'unknown capability ' + JSON.stringify(p))
    }
    if (seen.has(p as string)) {
      return violation('permissions', 'permissions', 'duplicate capability ' + JSON.stringify(p))
    }
    seen.add(p as string)
  }
  const contributions = value['contributions']
  if (!isPlainObject(contributions)) {
    return violation(
      'contributions',
      'contributions',
      'expected an object keyed by contribution kind'
    )
  }
  for (const [kind, list] of Object.entries(contributions)) {
    if (!PLUGIN_CONTRIBUTION_KINDS.includes(kind as PluginContributionKind)) {
      return violation('contributions', 'contributions.' + kind, 'unknown contribution kind')
    }
    if (!Array.isArray(list) || list.length > PLUGIN_LIMITS.maxContributionsPerKind) {
      return violation(
        'contributions',
        'contributions.' + kind,
        'expected ≤ ' + String(PLUGIN_LIMITS.maxContributionsPerKind) + ' items'
      )
    }
    for (const item of list) {
      if (!isPlainObject(item)) {
        return violation('contributions', 'contributions.' + kind, 'expected an object')
      }
      if (!kebabOk(item['id'], 64)) {
        return violation(
          'contributions',
          'contributions.' + kind + '.id',
          'expected kebab-case id ≤ 64 chars'
        )
      }
      const title = item['title']
      if (title !== undefined && (typeof title !== 'string' || title.length > TITLE_MAX)) {
        return violation(
          'contributions',
          'contributions.' + kind + '.title',
          'expected a title ≤ ' + String(TITLE_MAX) + ' chars'
        )
      }
    }
  }
  const integrity = value['integrity']
  if (!isPlainObject(integrity) || integrity['algorithm'] !== 'sha256') {
    return violation('integrity', 'integrity.algorithm', 'expected sha256')
  }
  if (typeof integrity['bundleHash'] !== 'string' || !HEX64_RE.test(integrity['bundleHash'])) {
    return violation('integrity', 'integrity.bundleHash', 'expected a 64-char lowercase hex sha256')
  }
  return {
    ok: true,
    value: {
      schema: PLUGIN_MANIFEST_SCHEMA,
      id: value['id'] as string,
      name: name as string,
      version: value['version'] as string,
      minHostVersion: value['minHostVersion'] as string,
      permissions: [...(permissions as PluginCapability[])],
      contributions: contributions as PluginManifestV1['contributions'],
      integrity: { algorithm: 'sha256', bundleHash: integrity['bundleHash'] as string },
    },
  }
}

/** Parse `vexel-plugin.json` text fail-closed (JSON errors are named, never thrown past the seam). */
export function parsePluginManifest(src: string): PluginManifestParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(src)
  } catch {
    return violation('json', '', 'invalid JSON')
  }
  return validatePluginManifest(parsed)
}

// ---------------------------------------------------------------------------
// Reviewed bundles: canonical hash + verification (hash verification scope).
// ---------------------------------------------------------------------------

/** One reviewed-bundle text file. */
export interface PluginBundleFile {
  path: string
  bytes: string
}

/** The bundle record persisted in the extension store (the M3 storage facade owns the namespace). */
export interface PluginBundleRecord {
  manifest: PluginManifestV1
  files: PluginBundleFile[]
  installedAt: number
}

export type PluginBundleRejectionCode =
  | 'hash-mismatch'
  | 'path-unsafe'
  | 'missing-entry'
  | 'empty-bundle'
  | 'entry-too-large'
  | 'too-many-files'

export interface PluginBundleRejection {
  code: PluginBundleRejectionCode
  field: string
  message: string
}

const HEX_RE = /^[0-9a-f]+$/

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !HEX_RE.test(hex)) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) return null
    out[i] = byte
  }
  return out
}

/**
 * The canonical bundle hash: files sorted by path, `path \0 len \0 bytes`
 * joined with \1, hashed with the M15 sha256 primitive. Order-independent
 * by construction.
 */
export async function bundleHash(files: readonly PluginBundleFile[]): Promise<string> {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const material = sorted
    .map((f) => f.path + '\u0000' + String(f.bytes.length) + '\u0000' + f.bytes)
    .join('\u0001')
  return sha256Hex(material)
}

function pathIsSafe(path: string): boolean {
  if (path.length === 0 || path !== path.trim()) return false
  if (path.startsWith('/') || path.includes('\\') || path.includes('\u0000')) return false
  for (const segment of path.split('/')) {
    if (segment === '..' || segment === '') return false
  }
  return true
}

/**
 * Verify a reviewed bundle against its manifest: path safety first, then
 * the entry file, then the canonical hash — timing-safe compare over the
 * M15 primitive so a tampered hash cannot leak bits.
 */
export async function verifyPluginBundle(
  manifest: PluginManifestV1,
  files: readonly PluginBundleFile[]
): Promise<{ ok: true; hash: string } | { ok: false; rejection: PluginBundleRejection }> {
  if (files.length === 0) {
    return {
      ok: false,
      rejection: { code: 'empty-bundle', field: 'files', message: 'bundle has no files' },
    }
  }
  if (files.length > PLUGIN_LIMITS.maxFiles) {
    return {
      ok: false,
      rejection: {
        code: 'too-many-files',
        field: 'files',
        message: 'bundle exceeds ' + String(PLUGIN_LIMITS.maxFiles) + ' files',
      },
    }
  }
  const seen = new Set<string>()
  for (const file of files) {
    if (!pathIsSafe(file.path)) {
      return {
        ok: false,
        rejection: {
          code: 'path-unsafe',
          field: 'files.path',
          message: 'unsafe bundle path ' + JSON.stringify(file.path),
        },
      }
    }
    if (seen.has(file.path)) {
      return {
        ok: false,
        rejection: {
          code: 'path-unsafe',
          field: 'files.path',
          message: 'duplicate bundle path ' + JSON.stringify(file.path),
        },
      }
    }
    seen.add(file.path)
  }
  const entry = files.find((f) => f.path === PLUGIN_ENTRY_PATH)
  if (entry === undefined) {
    return {
      ok: false,
      rejection: { code: 'missing-entry', field: 'files', message: 'missing ' + PLUGIN_ENTRY_PATH },
    }
  }
  if (entry.bytes.length > PLUGIN_LIMITS.maxEntryBytes) {
    return {
      ok: false,
      rejection: {
        code: 'entry-too-large',
        field: 'files',
        message: 'entry exceeds ' + String(PLUGIN_LIMITS.maxEntryBytes) + ' chars',
      },
    }
  }
  const hash = await bundleHash(files)
  const expected = hexToBytes(manifest.integrity.bundleHash)
  const actual = hexToBytes(hash)
  if (expected === null || actual === null || !timingSafeEqualBytes(expected, actual)) {
    return {
      ok: false,
      rejection: {
        code: 'hash-mismatch',
        field: 'integrity.bundleHash',
        message: 'bundle hash does not match the manifest',
      },
    }
  }
  return { ok: true, hash }
}

// ---------------------------------------------------------------------------
// Capability broker (fail-closed decision table) + grants.
// ---------------------------------------------------------------------------

/** User grants for one plugin (the extension settings surface owns persistence). */
export interface PluginGrants {
  pluginId: string
  capabilities: PluginCapability[]
  scope: 'session' | 'always'
  sessionEpoch: number
  grantedAt: number
}

export type PluginGrantRefusal =
  | 'unknown-capability'
  | 'undeclared'
  | 'ungranted'
  | 'session-expired'

export type PluginGrantDecision =
  | { ok: true; capability: PluginCapability }
  | { ok: false; reason: PluginGrantRefusal; capability: string }

/**
 * The ONE call-time decision table ("Permissions are shown at install and
 * enforced at call time."). Order is fail-closed: unknown capability →
 * not declared in the reviewed manifest → not granted by the user →
 * expired session grant. A capability the user granted but the manifest
 * never declared is still refused — the reviewed bundle is the ceiling.
 */
export function decidePluginCapability(input: {
  manifest: PluginManifestV1
  grants: PluginGrants | null
  capability: string
  sessionEpoch: number
}): PluginGrantDecision {
  const capability = input.capability
  if (!PLUGIN_CAPABILITIES.includes(capability as PluginCapability)) {
    return { ok: false, reason: 'unknown-capability', capability }
  }
  if (!input.manifest.permissions.includes(capability as PluginCapability)) {
    return { ok: false, reason: 'undeclared', capability }
  }
  const grants = input.grants
  if (grants === null || !grants.capabilities.includes(capability as PluginCapability)) {
    return { ok: false, reason: 'ungranted', capability }
  }
  if (grants.scope === 'session' && grants.sessionEpoch !== input.sessionEpoch) {
    return { ok: false, reason: 'session-expired', capability }
  }
  return { ok: true, capability: capability as PluginCapability }
}

// ---------------------------------------------------------------------------
// Resource budgets.
// ---------------------------------------------------------------------------

/** Per-plugin runtime budget (messages per 60 s window, pending calls, restarts). */
export interface PluginBudgetState {
  pluginId: string
  windowStart: number
  messages: number
  pending: number
  restarts: number
}

export function emptyPluginBudget(pluginId: string): PluginBudgetState {
  return { pluginId, windowStart: 0, messages: 0, pending: 0, restarts: 0 }
}

export type PluginBudgetTick =
  | { ok: true; state: PluginBudgetState }
  | { ok: false; state: PluginBudgetState; reason: 'message-budget' }

/**
 * Tick one inbound message against the 60 s fixed window ("crash
 * isolation and resource limits" — a looping plugin floods and is cut).
 */
export function tickPluginBudget(
  state: PluginBudgetState,
  now: number,
  cost = 1
): PluginBudgetTick {
  const windowStart = now - (now % MINUTE)
  const messages = windowStart === state.windowStart ? state.messages + cost : cost
  const next: PluginBudgetState = { ...state, windowStart, messages }
  if (messages > PLUGIN_LIMITS.maxMessagesPerMinute) {
    return { ok: false, state: next, reason: 'message-budget' }
  }
  return { ok: true, state: next }
}

export type PluginStorageWritePlanResult =
  | { ok: true; nextBytes: number }
  | { ok: false; reason: 'over-budget' | 'invalid-value' }

/**
 * Plan one plugin-scoped storage write against
 * {@link PLUGIN_LIMITS.maxStorageBytes} (the host store enforces the plan;
 * the keyspace is namespaced by plugin id — the M141 storage seam).
 */
export function pluginStorageWritePlan(
  currentBytes: number,
  key: string,
  value: unknown
): PluginStorageWritePlanResult {
  if (key.length === 0 || key.length > 128) return { ok: false, reason: 'invalid-value' }
  let serialized: string
  try {
    serialized = JSON.stringify(value) ?? ''
  } catch {
    return { ok: false, reason: 'invalid-value' }
  }
  const nextBytes = currentBytes + key.length + serialized.length
  if (nextBytes > PLUGIN_LIMITS.maxStorageBytes) return { ok: false, reason: 'over-budget' }
  return { ok: true, nextBytes }
}

// ---------------------------------------------------------------------------
// Lifecycle state machine.
// ---------------------------------------------------------------------------

export type PluginLifecycleState = 'uninstalled' | 'disabled' | 'enabled' | 'crashed'

export type PluginLifecycleEvent =
  | 'install'
  | 'enable'
  | 'disable'
  | 'crash'
  | 'restart'
  | 'update'
  | 'uninstall'

export type PluginTransitionRejection =
  | 'invalid-transition'
  | 'downgrade-refused'
  | 'host-unsupported'

/**
 * The M141 transition table: "Lifecycle: install, enable, update,
 * disable, crash isolation and resource limits." Updates refuse version
 * downgrades; every other invalid move is named, never guessed.
 */
export function transitionPlugin(
  current: PluginLifecycleState,
  event: PluginLifecycleEvent,
  ctx?: { newVersion?: string; previousVersion?: string }
): { ok: true; state: PluginLifecycleState } | { ok: false; reason: PluginTransitionRejection } {
  const allow = (state: PluginLifecycleState) => ({ ok: true as const, state })
  const refuse = (reason: PluginTransitionRejection) => ({ ok: false as const, reason })
  switch (event) {
    case 'install':
      return current === 'uninstalled' ? allow('disabled') : refuse('invalid-transition')
    case 'enable':
      return current === 'disabled' || current === 'crashed'
        ? allow('enabled')
        : refuse('invalid-transition')
    case 'disable':
      return current === 'enabled' || current === 'crashed'
        ? allow('disabled')
        : refuse('invalid-transition')
    case 'crash':
      return current === 'enabled' ? allow('crashed') : refuse('invalid-transition')
    case 'restart':
      return current === 'crashed' ? allow('enabled') : refuse('invalid-transition')
    case 'update': {
      if (current !== 'enabled' && current !== 'disabled' && current !== 'crashed') {
        return refuse('invalid-transition')
      }
      if (ctx?.newVersion !== undefined && ctx?.previousVersion !== undefined) {
        if (compareVersions(ctx.newVersion, ctx.previousVersion) <= 0)
          return refuse('downgrade-refused')
      }
      return allow('disabled')
    }
    case 'uninstall':
      return allow('uninstalled')
  }
}

// ---------------------------------------------------------------------------
// The typed message channel.
// ---------------------------------------------------------------------------

/**
 * Plugin → host messages. The ONLY surface a sandbox can produce: a
 * capability request (broker-gated), the answer to a host invocation, and
 * bounded observability text.
 */
export type PluginToHostMessage =
  | { kind: 'ready'; pluginId: string }
  | { kind: 'call'; callId: string; capability: string; payload?: unknown }
  | { kind: 'invoke-result'; callId: string; ok: boolean; value?: unknown; error?: string }
  | { kind: 'log'; level: 'debug' | 'info' | 'warn'; message: string }
  | { kind: 'error'; message: string }

/**
 * Host → plugin messages. `call-result` answers a capability request,
 * `invoke` runs a declared contribution inside the sandbox, `event`
 * delivers a capability-gated topic, `halt` is the kill notice.
 */
export type HostToPluginMessage =
  | { kind: 'init'; pluginId: string; hostVersion: string; limits: typeof PLUGIN_LIMITS }
  | { kind: 'call-result'; callId: string; ok: boolean; value?: unknown; error?: string }
  | { kind: 'invoke'; callId: string; method: string; payload?: unknown }
  | { kind: 'event'; topic: string; payload?: unknown }
  | { kind: 'halt'; reason: string }

const MESSAGE_TEXT_MAX = 2_000
const ID_TEXT_MAX = 64
const LOG_LEVELS = new Set(['debug', 'info', 'warn'])

function isBoundedString(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= max
}

function isBoundedOptionalText(v: unknown): boolean {
  return v === undefined || (typeof v === 'string' && v.length <= MESSAGE_TEXT_MAX)
}

/** Fail-closed inbound guard: unknown kinds, oversized text and missing ids never enter the host. */
export function isPluginToHostMessage(value: unknown): value is PluginToHostMessage {
  if (!isPlainObject(value)) return false
  switch (value['kind']) {
    case 'ready':
      return isBoundedString(value['pluginId'], ID_TEXT_MAX)
    case 'call':
      return (
        isBoundedString(value['callId'], ID_TEXT_MAX) &&
        typeof value['capability'] === 'string' &&
        value['capability'].length > 0 &&
        value['capability'].length <= ID_TEXT_MAX
      )
    case 'invoke-result':
      return (
        isBoundedString(value['callId'], ID_TEXT_MAX) &&
        typeof value['ok'] === 'boolean' &&
        isBoundedOptionalText(value['error'])
      )
    case 'log':
      return (
        typeof value['level'] === 'string' &&
        LOG_LEVELS.has(value['level']) &&
        typeof value['message'] === 'string' &&
        value['message'].length <= MESSAGE_TEXT_MAX
      )
    case 'error':
      return typeof value['message'] === 'string' && value['message'].length <= MESSAGE_TEXT_MAX
    default:
      return false
  }
}

// ---------------------------------------------------------------------------
// Ports (the environment seams).
// ---------------------------------------------------------------------------

/** A live sandbox handle. `terminate` is the host's kill switch. */
export interface PluginSandboxHandle {
  post(msg: HostToPluginMessage): void
  terminate(): void
}

export interface PluginSandboxEvents {
  onMessage(msg: PluginToHostMessage): void
  /** 'crash' — the sandbox died on its own; 'stopped' — the host terminated it. */
  onExit(reason: 'crash' | 'stopped'): void
}

/**
 * The sandbox seam (M141: "plugins run in isolated sandboxed iframes/
 * Workers"). The extension binds it to a module Worker
 * (`packages/extension/src/plugins/worker-sandbox.ts`); tests bind a fake.
 * The port receives the bundle entry path and returns a handle.
 */
export interface PluginSandboxPort {
  spawn(pluginId: string, entryUrl: string, events: PluginSandboxEvents): PluginSandboxHandle
}

/** The extension-storage seam for reviewed bundles (M3 storage facade namespace). */
export interface PluginBundleStorePort {
  load(id: string): Promise<PluginBundleRecord | null>
  save(record: PluginBundleRecord): Promise<void>
  remove(id: string): Promise<void>
  list(): Promise<PluginBundleRecord[]>
}

/**
 * The capability execution seam: what a granted capability DOES. The
 * extension binds the real feature implementations (composer, selection,
 * notifications — the M74-style surfaces); tests bind a recorder. The
 * broker runs BEFORE the port is ever reached.
 */
export interface PluginCapabilityPort {
  execute(
    pluginId: string,
    capability: PluginCapability,
    payload: unknown
  ): Promise<{ ok: boolean; value?: unknown; error?: string }>
}

/** Everything the runtime needs from the host — all injectable, all fake-able. */
export interface PluginRuntimePorts {
  sandbox: PluginSandboxPort
  store: PluginBundleStorePort
  capabilities: PluginCapabilityPort
  grants(pluginId: string): PluginGrants | null
  audit(entry: AuditEntryInput): void | Promise<void>
  now(): number
  sessionEpoch(): number
}

// ---------------------------------------------------------------------------
// Install prompt ("Permissions are shown at install").
// ---------------------------------------------------------------------------

export interface PluginInstallPrompt {
  pluginId: string
  name: string
  version: string
  permissions: { capability: PluginCapability; summary: string }[]
  contributions: { kind: PluginContributionKind; ids: string[] }[]
  risk: 'low' | 'medium' | 'high'
}

const HIGH_RISK_CAPS = new Set<PluginCapability>(['network.fetch'])
const MEDIUM_RISK_CAPS = new Set<PluginCapability>(['composer.insert', 'storage.own'])

/** The deterministic install-prompt plan: every declared permission, its copy, one risk class. */
export function planPluginInstallPrompt(manifest: PluginManifestV1): PluginInstallPrompt {
  const risk = manifest.permissions.some((p) => HIGH_RISK_CAPS.has(p))
    ? 'high'
    : manifest.permissions.some((p) => MEDIUM_RISK_CAPS.has(p))
      ? 'medium'
      : 'low'
  const contributions = PLUGIN_CONTRIBUTION_KINDS.filter(
    (kind) => (manifest.contributions[kind]?.length ?? 0) > 0
  ).map((kind) => ({ kind, ids: (manifest.contributions[kind] ?? []).map((c) => c.id) }))
  return {
    pluginId: manifest.id,
    name: manifest.name,
    version: manifest.version,
    permissions: manifest.permissions.map((capability) => ({
      capability,
      summary: PLUGIN_CAPABILITY_SUMMARIES[capability],
    })),
    contributions,
    risk,
  }
}

/** Parse + prompt in one step for the install surface (the options page renders the prompt). */
export function planInstallPromptForBundle(
  manifestSrc: string
): { ok: true; prompt: PluginInstallPrompt } | { ok: false; violation: PluginManifestViolation } {
  const parsed = parsePluginManifest(manifestSrc)
  if (!parsed.ok) return parsed
  return { ok: true, prompt: planPluginInstallPrompt(parsed.value) }
}

// ---------------------------------------------------------------------------
// The runtime controller.
// ---------------------------------------------------------------------------

export type BrokerCallRefusal =
  | 'not-installed'
  | 'not-enabled'
  | 'unknown-capability'
  | 'undeclared'
  | 'ungranted'
  | 'session-expired'
  | 'over-budget'
  | 'too-many-pending'

export type BrokerCallResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: BrokerCallRefusal | 'plugin-error'; detail?: string }

export type InvokeRefusal =
  | 'not-installed'
  | 'not-enabled'
  | 'undeclared-method'
  | 'too-many-pending'
  | 'timeout'
  | 'plugin-error'
  | 'sandbox-gone'

export type PluginInvokeResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: InvokeRefusal; detail?: string }

export type PluginPublishRefusal =
  | 'not-installed'
  | 'not-enabled'
  | 'unknown-topic'
  | 'ungranted'
  | 'session-expired'

export type PluginPublishResult = { ok: true } | { ok: false; reason: PluginPublishRefusal }

/** Host→plugin topics and the capability each one exercises (events are capability-gated too). */
export const PLUGIN_EVENT_TOPICS: Record<string, PluginCapability> = {
  'composer.changed': 'composer.read',
  'selection.changed': 'selection.read',
  'code.updated': 'code.read',
}

export type PluginInstallResult =
  | { ok: true; manifest: PluginManifestV1; prompt: PluginInstallPrompt }
  | {
      ok: false
      reason:
        | 'invalid-manifest'
        | 'host-unsupported'
        | 'already-installed'
        | PluginBundleRejectionCode
      detail?: string
    }

export type PluginUpdateResult =
  | { ok: true; manifest: PluginManifestV1 }
  | {
      ok: false
      reason:
        | 'not-installed'
        | 'invalid-manifest'
        | 'host-unsupported'
        | 'downgrade-refused'
        | PluginBundleRejectionCode
      detail?: string
    }

export type PluginSimpleResult =
  | { ok: true }
  | { ok: false; reason: 'not-installed' | 'invalid-transition' }

export interface PluginRuntimeSnapshot {
  id: string
  state: PluginLifecycleState
  restarts: number
}

interface RuntimeEntry {
  state: PluginLifecycleState
  restarts: number
  manifest: PluginManifestV1 | null
  record: PluginBundleRecord | null
  sandbox: PluginSandboxHandle | null
  budget: PluginBudgetState
}

interface PendingInvoke {
  pluginId: string
  method: string
  startedAt: number
  resolve(result: PluginInvokeResult): void
}

export interface PluginRuntime {
  install(input: { manifestSrc: string; files: PluginBundleFile[] }): Promise<PluginInstallResult>
  update(
    pluginId: string,
    input: { manifestSrc: string; files: PluginBundleFile[] }
  ): Promise<PluginUpdateResult>
  enable(pluginId: string): Promise<PluginSimpleResult>
  disable(pluginId: string): PluginSimpleResult
  uninstall(pluginId: string): Promise<PluginSimpleResult>
  /** Evaluate a plugin capability request through the broker and execute it over the capability port. */
  call(pluginId: string, capability: string, payload?: unknown): Promise<BrokerCallResult>
  /** Invoke a declared contribution inside the sandbox (commands, providers, panels, …). */
  invoke(pluginId: string, method: string, payload?: unknown): Promise<PluginInvokeResult>
  publish(pluginId: string, topic: string, payload?: unknown): PluginPublishResult
  plugins(): PluginRuntimeSnapshot[]
  sweep(): void
  dispose(): void
}

const DENIED_AUDIT_REASONS = new Set<BrokerCallRefusal>([
  'unknown-capability',
  'undeclared',
  'ungranted',
  'session-expired',
  'over-budget',
  'too-many-pending',
  'not-enabled',
  'not-installed',
])

function pluginAudit(entry: Omit<AuditEntryInput, 'actor' | 'capability'>): AuditEntryInput {
  return { actor: 'extension', capability: 'plugin', ...entry }
}

/** Every contribution id the manifest declares — the invoke surface's contract. */
function declaredMethods(manifest: PluginManifestV1): Set<string> {
  const ids = new Set<string>()
  for (const kind of PLUGIN_CONTRIBUTION_KINDS) {
    for (const contribution of manifest.contributions[kind] ?? []) ids.add(contribution.id)
  }
  return ids
}

/**
 * The M141 runtime controller. Owns the lifecycle table, the broker, the
 * budgets, the pending-call registry and crash isolation over the
 * injected ports. Every environment touch goes through
 * {@link PluginRuntimePorts} — this file itself never touches DOM,
 * Workers, storage or the network.
 */
export function createPluginRuntime(ports: PluginRuntimePorts): PluginRuntime {
  const entries = new Map<string, RuntimeEntry>()
  const pending = new Map<string, PendingInvoke>()
  let callSeq = 0

  const snapshot = (entry: RuntimeEntry, id: string): PluginRuntimeSnapshot => ({
    id,
    state: entry.state,
    restarts: entry.budget.restarts,
  })

  const resolvePendingFor = (
    pluginId: string,
    result: (p: PendingInvoke) => PluginInvokeResult
  ): void => {
    for (const [callId, p] of pending) {
      if (p.pluginId === pluginId) {
        pending.delete(callId)
        p.resolve(result(p))
      }
    }
  }

  const terminateMisbehaving = (pluginId: string, detail: string): void => {
    const entry = entries.get(pluginId)
    if (entry === undefined || entry.state !== 'enabled') return
    entry.sandbox?.terminate()
    entry.sandbox = null
    const transition = transitionPlugin('enabled', 'crash')
    if (transition.ok) entry.state = transition.state
    resolvePendingFor(pluginId, () => ({ ok: false, reason: 'plugin-error', detail }))
    void ports.audit(
      pluginAudit({
        action: 'runtime.misbehavior',
        target: 'plugin:' + pluginId,
        outcome: 'error',
        detail,
      })
    )
  }

  /** Sandbox-initiated crash: bounded restart budget, then auto-disable. */
  const onCrash = (pluginId: string): void => {
    const entry = entries.get(pluginId)
    if (entry === undefined || entry.state !== 'enabled') return
    entry.sandbox = null
    const transition = transitionPlugin('enabled', 'crash')
    if (transition.ok) entry.state = transition.state
    resolvePendingFor(pluginId, () => ({ ok: false, reason: 'sandbox-gone' }))
    entry.budget = { ...entry.budget, restarts: entry.budget.restarts + 1 }
    if (entry.budget.restarts >= PLUGIN_LIMITS.maxRestarts) {
      const disable = transitionPlugin('crashed', 'disable')
      if (disable.ok) entry.state = disable.state
      void ports.audit(
        pluginAudit({
          action: 'runtime.restart-budget',
          target: 'plugin:' + pluginId,
          outcome: 'error',
          detail: 'restart budget exhausted — plugin disabled',
        })
      )
      return
    }
    spawnSandbox(pluginId, entry)
  }

  const spawnSandbox = (pluginId: string, entry: RuntimeEntry): void => {
    const handle = ports.sandbox.spawn(pluginId, PLUGIN_ENTRY_PATH, {
      onMessage: (raw) => {
        if (!isPluginToHostMessage(raw)) return
        const tick = tickPluginBudget(entry.budget, ports.now())
        if (!tick.ok) {
          entry.budget = tick.state
          terminateMisbehaving(pluginId, 'message budget exceeded')
          return
        }
        entry.budget = tick.state
        handleInbound(pluginId, raw)
      },
      onExit: (reason) => {
        if (reason === 'stopped') return
        onCrash(pluginId)
      },
    })
    entry.sandbox = handle
    entry.state = 'enabled'
    handle.post({ kind: 'init', pluginId, hostVersion: PLUGIN_HOST_VERSION, limits: PLUGIN_LIMITS })
  }

  const handleInbound = (pluginId: string, msg: PluginToHostMessage): void => {
    if (msg.kind === 'invoke-result') {
      const p = pending.get(msg.callId)
      if (p === undefined) return
      pending.delete(msg.callId)
      const entry = entries.get(pluginId)
      if (entry !== undefined)
        entry.budget = { ...entry.budget, pending: Math.max(0, entry.budget.pending - 1) }
      const durationMs = Math.max(0, ports.now() - p.startedAt)
      if (msg.ok) {
        void ports.audit(
          pluginAudit({
            action: 'invoke:' + p.method,
            target: 'plugin:' + pluginId,
            outcome: 'ok',
            durationMs,
          })
        )
        p.resolve({ ok: true, value: msg.value })
        return
      }
      void ports.audit(
        pluginAudit({
          action: 'invoke:' + p.method,
          target: 'plugin:' + pluginId,
          outcome: 'error',
          durationMs,
          detail: msg.error,
        })
      )
      p.resolve({ ok: false, reason: 'plugin-error', detail: msg.error })
      return
    }
    if (msg.kind === 'call') {
      const sandbox = entries.get(pluginId)?.sandbox ?? null
      void brokerCall(pluginId, msg.capability, msg.payload).then((result) => {
        sandbox?.post(
          result.ok
            ? { kind: 'call-result', callId: msg.callId, ok: true, value: result.value }
            : { kind: 'call-result', callId: msg.callId, ok: false, error: result.reason }
        )
      })
      return
    }
    if (msg.kind === 'error') {
      terminateMisbehaving(pluginId, msg.message)
      return
    }
    // 'ready' and 'log' are observability only — bounded text, no effects.
  }

  const verifyAndParse = async (input: {
    manifestSrc: string
    files: PluginBundleFile[]
  }): Promise<
    | { ok: true; manifest: PluginManifestV1; hash: string }
    | {
        ok: false
        reason: 'invalid-manifest' | 'host-unsupported' | PluginBundleRejectionCode
        detail?: string
      }
  > => {
    const parsed = parsePluginManifest(input.manifestSrc)
    if (!parsed.ok) return { ok: false, reason: 'invalid-manifest', detail: parsed.violation.code }
    const host = hostSupportsManifest(parsed.value)
    if (!host.ok) return { ok: false, reason: 'host-unsupported' }
    const verified = await verifyPluginBundle(parsed.value, input.files)
    if (!verified.ok)
      return { ok: false, reason: verified.rejection.code, detail: verified.rejection.message }
    return { ok: true, manifest: parsed.value, hash: verified.hash }
  }

  /**
   * The broker: evaluate one capability request against the fail-closed
   * decision table, then execute over the capability port. Used both by
   * the sandbox channel (a plugin's {kind:'call'} message) and directly
   * by host code. Every verdict is audited.
   */
  const brokerCall = async (
    pluginId: string,
    capability: string,
    payload?: unknown
  ): Promise<BrokerCallResult> => {
    const entry = entries.get(pluginId)
    if (entry === undefined || entry.record === null || entry.manifest === null) {
      void ports.audit(
        pluginAudit({
          action: capability,
          target: 'plugin:' + pluginId,
          outcome: 'denied',
          detail: 'not installed',
        })
      )
      return { ok: false, reason: 'not-installed' }
    }
    const deny = (reason: BrokerCallRefusal, detail?: string): BrokerCallResult => {
      if (DENIED_AUDIT_REASONS.has(reason)) {
        void ports.audit(
          pluginAudit({
            action: capability,
            target: 'plugin:' + pluginId,
            outcome: 'denied',
            detail,
          })
        )
      }
      return { ok: false, reason, ...(detail !== undefined ? { detail } : {}) }
    }
    if (entry.state !== 'enabled') return deny('not-enabled', 'state ' + entry.state)
    if (entry.budget.pending >= PLUGIN_LIMITS.maxPendingCalls) return deny('too-many-pending')
    const decision = decidePluginCapability({
      manifest: entry.manifest,
      grants: ports.grants(pluginId),
      capability,
      sessionEpoch: ports.sessionEpoch(),
    })
    if (!decision.ok) return deny(decision.reason)
    entry.budget = { ...entry.budget, pending: entry.budget.pending + 1 }
    const startedAt = ports.now()
    try {
      const executed = await ports.capabilities.execute(
        pluginId,
        decision.capability,
        payload ?? null
      )
      const durationMs = Math.max(0, ports.now() - startedAt)
      void ports.audit(
        pluginAudit({
          action: capability,
          target: 'plugin:' + pluginId,
          outcome: executed.ok ? 'ok' : 'error',
          durationMs,
          ...(executed.error !== undefined ? { detail: executed.error } : {}),
        })
      )
      if (executed.ok) return { ok: true, value: executed.value ?? null }
      return {
        ok: false,
        reason: 'plugin-error',
        detail: executed.error ?? 'capability execution failed',
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      void ports.audit(
        pluginAudit({ action: capability, target: 'plugin:' + pluginId, outcome: 'error', detail })
      )
      return { ok: false, reason: 'plugin-error', detail }
    } finally {
      entry.budget = { ...entry.budget, pending: Math.max(0, entry.budget.pending - 1) }
    }
  }

  return {
    async install(input) {
      const verified = await verifyAndParse(input)
      if (!verified.ok) return verified
      if (entries.has(verified.manifest.id)) return { ok: false, reason: 'already-installed' }
      const record: PluginBundleRecord = {
        manifest: verified.manifest,
        files: [...input.files],
        installedAt: ports.now(),
      }
      await ports.store.save(record)
      entries.set(verified.manifest.id, {
        state: 'disabled',
        restarts: 0,
        manifest: verified.manifest,
        record,
        sandbox: null,
        budget: emptyPluginBudget(verified.manifest.id),
      })
      void ports.audit(
        pluginAudit({
          action: 'runtime.install',
          target: 'plugin:' + verified.manifest.id,
          outcome: 'ok',
        })
      )
      return {
        ok: true,
        manifest: verified.manifest,
        prompt: planPluginInstallPrompt(verified.manifest),
      }
    },

    async update(pluginId, input) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null)
        return { ok: false, reason: 'not-installed' }
      const verified = await verifyAndParse(input)
      if (!verified.ok) return verified
      if (verified.manifest.id !== pluginId)
        return { ok: false, reason: 'invalid-manifest', detail: 'id mismatch' }
      if (compareVersions(verified.manifest.version, entry.record.manifest.version) <= 0) {
        return { ok: false, reason: 'downgrade-refused' }
      }
      const transition = transitionPlugin(entry.state, 'update', {
        newVersion: verified.manifest.version,
        previousVersion: entry.record.manifest.version,
      })
      if (!transition.ok)
        return {
          ok: false,
          reason: transition.reason === 'invalid-transition' ? 'not-installed' : transition.reason,
        }
      entry.sandbox?.terminate()
      entry.sandbox = null
      resolvePendingFor(pluginId, () => ({ ok: false, reason: 'sandbox-gone' }))
      const record: PluginBundleRecord = {
        manifest: verified.manifest,
        files: [...input.files],
        installedAt: ports.now(),
      }
      await ports.store.save(record)
      entry.record = record
      entry.manifest = verified.manifest
      entry.state = transition.state
      void ports.audit(
        pluginAudit({
          action: 'runtime.update',
          target: 'plugin:' + pluginId,
          outcome: 'ok',
          detail: '→ ' + verified.manifest.version,
        })
      )
      return { ok: true, manifest: verified.manifest }
    },

    async enable(pluginId) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null)
        return { ok: false, reason: 'not-installed' }
      const transition = transitionPlugin(entry.state, 'enable')
      if (!transition.ok) return { ok: false, reason: 'invalid-transition' }
      entry.state = transition.state
      entry.budget = { ...entry.budget, restarts: 0 }
      spawnSandbox(pluginId, entry)
      void ports.audit(
        pluginAudit({ action: 'runtime.enable', target: 'plugin:' + pluginId, outcome: 'ok' })
      )
      return { ok: true }
    },

    disable(pluginId) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null)
        return { ok: false, reason: 'not-installed' }
      const transition = transitionPlugin(entry.state, 'disable')
      if (!transition.ok) return { ok: false, reason: 'invalid-transition' }
      entry.sandbox?.terminate()
      entry.sandbox = null
      entry.state = transition.state
      resolvePendingFor(pluginId, () => ({ ok: false, reason: 'sandbox-gone' }))
      void ports.audit(
        pluginAudit({ action: 'runtime.disable', target: 'plugin:' + pluginId, outcome: 'ok' })
      )
      return { ok: true }
    },

    async uninstall(pluginId) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null)
        return { ok: false, reason: 'not-installed' }
      const transition = transitionPlugin(entry.state, 'uninstall')
      if (!transition.ok) return { ok: false, reason: 'invalid-transition' }
      entry.sandbox?.terminate()
      entry.sandbox = null
      resolvePendingFor(pluginId, () => ({ ok: false, reason: 'sandbox-gone' }))
      await ports.store.remove(pluginId)
      entries.delete(pluginId)
      void ports.audit(
        pluginAudit({ action: 'runtime.uninstall', target: 'plugin:' + pluginId, outcome: 'ok' })
      )
      return { ok: true }
    },

    call: brokerCall,

    async invoke(pluginId, method, payload) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null || entry.manifest === null) {
        return { ok: false, reason: 'not-installed' }
      }
      if (entry.state !== 'enabled') return { ok: false, reason: 'not-enabled' }
      if (entry.budget.pending >= PLUGIN_LIMITS.maxPendingCalls) {
        return { ok: false, reason: 'too-many-pending' }
      }
      if (!declaredMethods(entry.manifest).has(method)) {
        void ports.audit(
          pluginAudit({
            action: 'invoke:' + method,
            target: 'plugin:' + pluginId,
            outcome: 'denied',
            detail: 'method not declared',
          })
        )
        return { ok: false, reason: 'undeclared-method' }
      }
      entry.budget = { ...entry.budget, pending: entry.budget.pending + 1 }
      callSeq += 1
      const callId = pluginId + ':' + String(callSeq)
      const startedAt = ports.now()
      const sandbox = entry.sandbox
      return new Promise<PluginInvokeResult>((resolve) => {
        pending.set(callId, { pluginId, method, startedAt, resolve })
        sandbox?.post({
          kind: 'invoke',
          callId,
          method,
          ...(payload !== undefined ? { payload } : {}),
        })
      })
    },

    publish(pluginId, topic, payload) {
      const entry = entries.get(pluginId)
      if (entry === undefined || entry.record === null)
        return { ok: false, reason: 'not-installed' }
      if (entry.state !== 'enabled') return { ok: false, reason: 'not-enabled' }
      const capability = PLUGIN_EVENT_TOPICS[topic]
      if (capability === undefined) return { ok: false, reason: 'unknown-topic' }
      const decision = decidePluginCapability({
        manifest: entry.manifest!,
        grants: ports.grants(pluginId),
        capability,
        sessionEpoch: ports.sessionEpoch(),
      })
      if (!decision.ok) {
        void ports.audit(
          pluginAudit({
            action: 'event:' + topic,
            target: 'plugin:' + pluginId,
            outcome: 'denied',
            detail: decision.reason,
          })
        )
        return {
          ok: false,
          reason:
            decision.reason === 'unknown-capability' || decision.reason === 'undeclared'
              ? 'ungranted'
              : decision.reason,
        }
      }
      entry.sandbox?.post({ kind: 'event', topic, ...(payload !== undefined ? { payload } : {}) })
      return { ok: true }
    },

    plugins() {
      return [...entries.entries()].map(([id, entry]) => snapshot(entry, id))
    },

    sweep() {
      const now = ports.now()
      for (const [callId, p] of pending) {
        if (now - p.startedAt > PLUGIN_LIMITS.callTimeoutMs) {
          pending.delete(callId)
          const entry = entries.get(p.pluginId)
          if (entry !== undefined)
            entry.budget = { ...entry.budget, pending: Math.max(0, entry.budget.pending - 1) }
          p.resolve({ ok: false, reason: 'timeout' })
          terminateMisbehaving(
            p.pluginId,
            'call timed out after ' + String(PLUGIN_LIMITS.callTimeoutMs) + ' ms'
          )
        }
      }
    },

    dispose() {
      for (const entry of entries.values()) {
        entry.sandbox?.terminate()
        entry.sandbox = null
      }
      resolvePendingFor('', () => ({ ok: false, reason: 'sandbox-gone' }))
      pending.clear()
      entries.clear()
    },
  }
}
