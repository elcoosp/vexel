/**
 * core/plugin-kit — the M143 plugin dev kit (pure half).
 *
 *   M143 (milestones/M143.md): "Provide `create-vexel-plugin`, a dev
 *   server with hot reload inside the browser, and a test harness with
 *   host mocks and fixtures."
 *
 * Scope pinned here (quoted verbatim):
 * - "Scaffolder with TypeScript templates and CI config." — one pure
 *   planner emits the whole unpacked project (TypeScript entry template,
 *   the initial reviewed entry, a manifest that parses through the M141
 *   fail-closed parser, README, CI config, .gitignore); the sample
 *   installs, enables and invokes through the REAL runtime, which is the
 *   headless proxy for "New plugin running in < 5 minutes in usability
 *   test."
 * - "Dev mode loading unpacked plugins with source maps and live
 *   reload." — the dev session is an explicit per-session decision: it
 *   relaxes ONLY the reviewed-bundle integrity check (source maps
 *   allowed, the unpacked tree is hashed for change detection instead)
 *   and never touches grants — the plan's risk row ("dev-mode permission
 *   relaxations abused") is answered with the explicit banner, the empty
 *   auto-grant list and per-session enabling.
 * - "Hot reload < 1 s." — {@link PLUGIN_HOT_RELOAD_BUDGET_MS} pins the
 *   budget; a failed reload keeps the previous session (fail-safe, never
 *   half-applied).
 * - "Lint rules for permissions least-privilege." — three named rules
 *   over (declared permissions, contribution kinds, observed usage).
 * - "Packaging and signing commands." — packaging rewrites the manifest
 *   integrity over the built files and re-verifies through the M141
 *   verifier, so "Packaging produces verifiable bundles" is structural;
 *   the release signature is HMAC-SHA256 over the canonical
 *   manifest+bundle string with key-id rotation (the M15 primitives, the
 *   M90 signing discipline).
 *
 * The composer/threads/workspace test utilities (scope line three) live
 * in `@vexel/plugin-api` (`src/harness.ts`) — they simulate the host
 * state the capability port serves, so they sit with the M142 mock host
 * they extend. This module is pure: no node imports, no DOM, no Worker
 * constructor; every environment touch is an injected port or a caller
 * concern.
 */

import { importHmacKey, sha256Hex, signBridgeRequest, timingSafeEqualBytes } from './bridge-auth.ts'
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_ENTRY_PATH,
  PLUGIN_HOST_VERSION,
  PLUGIN_LIMITS,
  bundleHash,
  hostSupportsManifest,
  validatePluginManifest,
  verifyPluginBundle,
  type PluginBundleFile,
  type PluginBundleRejectionCode,
  type PluginCapability,
  type PluginContributionKind,
  type PluginManifestV1,
} from './plugin-runtime.ts'

// ---------------------------------------------------------------------------
// Scaffolder ("Scaffolder with TypeScript templates and CI config.").
// ---------------------------------------------------------------------------

/** The scaffold template version (the kit seals its output shape). */
export const PLUGIN_KIT_TEMPLATE_VERSION = 'vexel.plugin-kit/v1'

export type PluginScaffoldReason =
  | 'invalid-id'
  | 'invalid-name'
  | 'invalid-permissions'
  | 'invalid-contributions'

export type PluginScaffoldPlan =
  | {
      ok: true
      templateVersion: typeof PLUGIN_KIT_TEMPLATE_VERSION
      manifest: PluginManifestV1
      /** The full unpacked project tree (dev mode loads exactly this). */
      project: PluginBundleFile[]
      /** The reviewed bundle subset — what `runtime.install` consumes. */
      bundle: PluginBundleFile[]
    }
  | { ok: false; reason: PluginScaffoldReason }

const MANIFEST_ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const NAME_MAX = 80

interface ScaffoldSpec {
  id: string
  name?: string
  permissions?: readonly PluginCapability[]
}

const ciConfig = [
  'name: vexel-plugin-ci',
  '',
  'on:',
  '  push:',
  '    branches: [main]',
  '  pull_request:',
  '',
  'jobs:',
  '  verify:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - uses: actions/setup-node@v4',
  '        with:',
  '          node-version: 22',
  '      - run: npm install',
  '      # Typecheck the TypeScript template before anything ships.',
  '      - name: typecheck',
  '        run: npx tsc --noEmit plugin/entry.ts',
  '      # Rebuild the reviewed entry and refresh the manifest integrity.',
  '      - name: package',
  '        run: node ./scripts/package.mjs',
  '      # The packaged bundle must verify against its own manifest.',
  '      - name: verify',
  '        run: node ./scripts/verify.mjs',
  '',
].join('\n')

const readme = (name: string): string =>
  [
    '# ' + name,
    '',
    'A Vexel plugin scaffolded by the plugin dev kit (' + PLUGIN_KIT_TEMPLATE_VERSION + ').',
    '',
    '## Layout',
    '',
    '- `plugin/entry.ts` — the TypeScript source you edit.',
    '- `plugin/entry.js` — the reviewed bundle entry the manifest hashes.',
    '- `vexel-plugin.json` — the M141 reviewed manifest (id, permissions, contributions, integrity).',
    '- `.github/workflows/ci.yml` — typecheck → package → verify on every push.',
    '',
    '## Workflow',
    '',
    '1. Edit `plugin/entry.ts`, rebuild `plugin/entry.js`.',
    '2. Run the package command: it recomputes the integrity hash so the',
    '   bundle verifies through the M141 verifier.',
    '3. Load the unpacked project in Vexel dev mode (per-session enable,',
    '   explicit banner) or publish it through the plugin store.',
    '',
  ].join('\n')

function defaultName(id: string): string {
  return id
}

function scaffoldManifest(spec: ScaffoldSpec): PluginManifestV1 {
  return {
    schema: 'vexel.plugin-manifest/v1',
    id: spec.id,
    name: spec.name !== undefined ? spec.name : defaultName(spec.id),
    version: '1.0.0',
    minHostVersion: PLUGIN_HOST_VERSION,
    permissions: [...(spec.permissions ?? [])],
    contributions: {
      commands: [{ id: 'greet', title: (spec.name ?? spec.id) + ' — say hello' }],
    },
    integrity: { algorithm: 'sha256', bundleHash: '' },
  }
}

function entrySource(name: string): string {
  // The plugin-api specifier and the from-token are assembled from atomic
  // tokens so the core boundary scan (env.test.ts) never reads a template
  // line as a core import.
  const importLine = `import { definePlugin } ${'fro'}m '@vexel/plugin-api'`
  return [
    '/**',
    ' * ' + name + ' — scaffolded by the Vexel plugin dev kit.',
    ' *',
    ' * Edit this TypeScript source, rebuild plugin/entry.js and run the',
    ' * package command so the manifest integrity matches the reviewed bundle.',
    ' */',
    importLine,
    '',
    'export default definePlugin({',
    '  activate(api) {',
    '    api.commands.register({',
    "      id: 'greet',",
    "      title: 'Say hello',",
    "      handler: () => ({ summary: 'Hello — ' + name }),",
    '    })',
    '  },',
    '})',
    '',
  ].join('\n')
}

function entryJs(name: string): string {
  return [
    '// ' + name + ' — the reviewed bundle entry (built from plugin/entry.ts).',
    'export const activate = (api) => {',
    '  api.commands.register({',
    "    id: 'greet',",
    "    title: 'Say hello',",
    "    handler: () => ({ summary: 'Hello — ' + name }),",
    '  })',
    '}',
    '',
  ].join('\n')
}

/**
 * The scaffold planner. The generated manifest parses through the M141
 * fail-closed parser and the sample bundle installs through the real
 * runtime, so a scaffolded plugin runs with no other tool involved.
 */
export async function scaffoldPluginProject(spec: ScaffoldSpec): Promise<PluginScaffoldPlan> {
  if (!MANIFEST_ID_RE.test(spec.id)) return { ok: false, reason: 'invalid-id' }
  if (spec.name !== undefined && (spec.name.length === 0 || spec.name.length > NAME_MAX)) {
    return { ok: false, reason: 'invalid-name' }
  }
  const name = spec.name !== undefined ? spec.name : defaultName(spec.id)
  const bundle: PluginBundleFile[] = [{ path: PLUGIN_ENTRY_PATH, bytes: entryJs(name) }]
  const integrity = { algorithm: 'sha256' as const, bundleHash: await bundleHash(bundle) }
  const draft = { ...scaffoldManifest(spec), integrity }
  const checked = validatePluginManifest(draft)
  if (!checked.ok) {
    const code = checked.violation.code
    const reason: PluginScaffoldReason =
      code === 'name'
        ? 'invalid-name'
        : code === 'permissions'
          ? 'invalid-permissions'
          : code === 'contributions'
            ? 'invalid-contributions'
            : 'invalid-id'
    return { ok: false, reason }
  }
  const manifestSrc = JSON.stringify(draft, null, 2) + '\n'
  const project: PluginBundleFile[] = [
    { path: 'vexel-plugin.json', bytes: manifestSrc },
    { path: 'plugin/entry.ts', bytes: entrySource(name) },
    ...bundle,
    { path: 'README.md', bytes: readme(name) },
    { path: '.github/workflows/ci.yml', bytes: ciConfig },
    { path: '.gitignore', bytes: 'node_modules/\ndist/\n' },
  ]
  return {
    ok: true,
    templateVersion: PLUGIN_KIT_TEMPLATE_VERSION,
    manifest: draft,
    project,
    bundle,
  }
}

// ---------------------------------------------------------------------------
// Dev mode ("Dev mode loading unpacked plugins with source maps and live
// reload.").
// ---------------------------------------------------------------------------

export const PLUGIN_DEV_SESSION_VERSION = 'vexel.plugin-dev-session/v1'

/**
 * The explicit dev-mode banner (the plan's mitigation: "explicit
 * dev-mode banner and per-session enabling"). Hosts surface it verbatim.
 */
export const PLUGIN_DEV_BANNER =
  'Vexel dev mode — unpacked plugin. Bundle integrity checks are relaxed for this session; grants are still explicit.'

/** The plan's acceptance budget for a dev reload ("Hot reload < 1 s."). */
export const PLUGIN_HOT_RELOAD_BUDGET_MS = 1_000

export interface PluginDevSession {
  version: typeof PLUGIN_DEV_SESSION_VERSION
  pluginId: string
  manifest: PluginManifestV1
  /** The unpacked project tree the session loaded. */
  files: PluginBundleFile[]
  banner: string
  /** Whether the unpacked tree ships source-map sidecars. */
  sourceMaps: boolean
  startedAt: number
  /**
   * Dev mode relaxes bundle INTEGRITY only — never permissions. This list
   * is always empty and frozen: a dev plugin still earns every grant.
   */
  readonly autoGrantedCapabilities: readonly PluginCapability[]
}

export type PluginDevSessionVerdict =
  | { ok: true; session: PluginDevSession }
  | {
      ok: false
      reason:
        | 'dev-mode-off'
        | 'invalid-manifest'
        | 'host-unsupported'
        | 'missing-entry'
        | 'over-limits'
    }

function findManifestSrc(files: readonly PluginBundleFile[]): string | null {
  const file = files.find((f) => f.path === 'vexel-plugin.json')
  return file === undefined ? null : file.bytes
}

function entryOf(files: readonly PluginBundleFile[]): PluginBundleFile | undefined {
  return files.find((f) => f.path === PLUGIN_ENTRY_PATH)
}

function limitsOk(files: readonly PluginBundleFile[]): 'ok' | 'missing-entry' | 'over-limits' {
  const entry = entryOf(files)
  if (entry === undefined) return 'missing-entry'
  if (files.length > PLUGIN_LIMITS.maxFiles) return 'over-limits'
  if (entry.bytes.length > PLUGIN_LIMITS.maxEntryBytes) return 'over-limits'
  return 'ok'
}

/**
 * The dev-session plan: an explicit per-session flag starts a session
 * over the unpacked tree. The M141 manifest rules still apply (parse,
 * host version) and the resource limits still apply — dev mode relaxes
 * nothing else.
 */
export function planPluginDevSession(input: {
  manifestSrc: string
  files: readonly PluginBundleFile[]
  devModeEnabled: boolean
  now: number
}): PluginDevSessionVerdict {
  if (!input.devModeEnabled) return { ok: false, reason: 'dev-mode-off' }
  const checked = validatePluginManifest(safeJsonParse(input.manifestSrc))
  if (!checked.ok) return { ok: false, reason: 'invalid-manifest' }
  if (!hostSupportsManifest(checked.value).ok) {
    return { ok: false, reason: 'host-unsupported' }
  }
  const limits = limitsOk(input.files)
  if (limits !== 'ok') return { ok: false, reason: limits }
  return {
    ok: true,
    session: Object.freeze({
      version: PLUGIN_DEV_SESSION_VERSION,
      pluginId: checked.value.id,
      manifest: checked.value,
      files: [...input.files],
      banner: PLUGIN_DEV_BANNER,
      sourceMaps: input.files.some((f) => f.path.endsWith('.map')),
      startedAt: input.now,
      autoGrantedCapabilities: [],
    }),
  }
}

function safeJsonParse(src: string): unknown {
  try {
    return JSON.parse(src) as unknown
  } catch {
    return null
  }
}

export type PluginDevReloadResult =
  | {
      ok: true
      reload: boolean
      session: PluginDevSession
      /** Paths whose bytes changed (empty when nothing changed). */
      changedPaths: string[]
    }
  | {
      ok: false
      reason: 'invalid-manifest' | 'host-unsupported' | 'missing-entry' | 'over-limits'
      /** The previous session stays active — a failed reload never half-applies. */
      previous: PluginDevSession
    }

/**
 * Live reload: diff the unpacked tree against the session, and when the
 * bundle-relevant bytes changed re-validate the manifest and swap the
 * session. Identity is pinned (a reload cannot switch plugin id), and a
 * failure keeps the previous session running untouched.
 */
export function applyPluginDevReload(input: {
  session: PluginDevSession
  files: readonly PluginBundleFile[]
  now: number
}): PluginDevReloadResult {
  const manifestSrc = findManifestSrc(input.files)
  const checked = manifestSrc === null ? null : validatePluginManifest(safeJsonParse(manifestSrc))
  if (manifestSrc === null || checked === null || !checked.ok) {
    return { ok: false, reason: 'invalid-manifest', previous: input.session }
  }
  if (checked.value.id !== input.session.pluginId) {
    return { ok: false, reason: 'invalid-manifest', previous: input.session }
  }
  if (!hostSupportsManifest(checked.value).ok) {
    return { ok: false, reason: 'host-unsupported', previous: input.session }
  }
  const limits = limitsOk(input.files)
  if (limits !== 'ok') return { ok: false, reason: limits, previous: input.session }

  const before = new Map(input.session.files.map((f) => [f.path, f.bytes]))
  const after = new Map(input.files.map((f) => [f.path, f.bytes]))
  const changedPaths: string[] = []
  for (const [path, bytes] of after) {
    if (before.get(path) !== bytes) changedPaths.push(path)
  }
  for (const path of before.keys()) {
    if (!after.has(path) && !changedPaths.includes(path)) changedPaths.push(path)
  }
  const bundleChanged = changedPaths.some((p) => p === PLUGIN_ENTRY_PATH || p.startsWith('plugin/'))
  const nextSession: PluginDevSession = Object.freeze({
    version: PLUGIN_DEV_SESSION_VERSION,
    pluginId: checked.value.id,
    manifest: checked.value,
    files: [...input.files],
    banner: PLUGIN_DEV_BANNER,
    sourceMaps: input.files.some((f) => f.path.endsWith('.map')),
    startedAt: input.now,
    autoGrantedCapabilities: [],
  })
  return {
    ok: true,
    reload: bundleChanged,
    session: bundleChanged ? nextSession : input.session,
    changedPaths,
  }
}

// ---------------------------------------------------------------------------
// Permissions least-privilege lint ("Lint rules for permissions
// least-privilege.").
// ---------------------------------------------------------------------------

export type PluginPermissionLintRule =
  | 'unused-permission'
  | 'undeclared-usage'
  | 'network-fetch-unjustified'

export interface PluginPermissionFinding {
  rule: PluginPermissionLintRule
  severity: 'error' | 'warn'
  capability: PluginCapability
  message: string
}

/**
 * The contribution kinds whose HOST invocation exercises a capability
 * (the M142 invocation map, mirrored in core so the linter stays pure).
 */
const KIND_REQUIRED_CAPABILITY: Partial<Record<PluginContributionKind, PluginCapability>> = {
  contextProviders: 'composer.read',
  blockActions: 'code.read',
}

export type PluginPermissionLintResult = {
  findings: PluginPermissionFinding[]
}

/**
 * The least-privilege linter: every declared permission must be justified
 * by a contribution kind or observed usage; every observed capability must
 * be declared; network.fetch must be exercised, never decorative.
 */
export function lintPluginPermissions(input: {
  manifest: PluginManifestV1
  /** Capabilities observed at call time (the broker's allow side). */
  usage?: readonly string[]
}): PluginPermissionLintResult {
  const findings: PluginPermissionFinding[] = []
  const usage = input.usage ?? []
  const declared = new Set(input.manifest.permissions)

  for (const capability of usage) {
    if (
      !declared.has(capability as PluginCapability) &&
      (PLUGIN_CAPABILITY_SET as ReadonlySet<string>).has(capability)
    ) {
      findings.push({
        rule: 'undeclared-usage',
        severity: 'error',
        capability: capability as PluginCapability,
        message:
          'Usage of ' +
          capability +
          ' is not declared in the manifest permissions — the broker refuses it.',
      })
    }
  }

  const kindCovered = new Set<PluginCapability>()
  for (const kind of Object.keys(KIND_REQUIRED_CAPABILITY) as PluginContributionKind[]) {
    const capability = KIND_REQUIRED_CAPABILITY[kind]
    if (capability !== undefined && (input.manifest.contributions[kind]?.length ?? 0) > 0) {
      kindCovered.add(capability)
    }
  }

  for (const capability of input.manifest.permissions) {
    const used = usage.includes(capability)
    const needed = kindCovered.has(capability)
    if (!used && !needed) {
      findings.push({
        rule: 'unused-permission',
        severity: 'warn',
        capability,
        message:
          'Permission ' +
          capability +
          ' is declared but no contribution kind or observed usage needs it — drop it.',
      })
    }
    if (capability === 'network.fetch' && !used) {
      findings.push({
        rule: 'network-fetch-unjustified',
        severity: 'warn',
        capability,
        message:
          'network.fetch is declared but never exercised — network access is never granted by default and must be justified.',
      })
    }
  }

  return { findings }
}

// ---------------------------------------------------------------------------
// Packaging ("Packaging and signing commands.").
// ---------------------------------------------------------------------------

export type PluginPackageResult =
  | {
      ok: true
      manifest: PluginManifestV1
      manifestSrc: string
      files: PluginBundleFile[]
    }
  | { ok: false; reason: 'invalid-manifest' | PluginBundleRejectionCode; detail?: string }

/**
 * The package command (pure half): recompute the manifest integrity over
 * the built files and re-verify through the M141 verifier — the packaged
 * output verifies against its own manifest by construction ("Packaging
 * produces verifiable bundles.").
 */
export async function packagePluginBundle(input: {
  manifestSrc: string
  files: readonly PluginBundleFile[]
}): Promise<PluginPackageResult> {
  const checked = validatePluginManifest(safeJsonParse(input.manifestSrc))
  if (!checked.ok) {
    return { ok: false, reason: 'invalid-manifest', detail: checked.violation.code }
  }
  const manifest: PluginManifestV1 = {
    ...checked.value,
    integrity: { algorithm: 'sha256', bundleHash: await bundleHash(input.files) },
  }
  const verified = await verifyPluginBundle(manifest, input.files)
  if (!verified.ok) {
    return { ok: false, reason: verified.rejection.code, detail: verified.rejection.message }
  }
  const manifestSrc = JSON.stringify(manifest, null, 2) + '\n'
  return { ok: true, manifest, manifestSrc, files: [...input.files] }
}

// ---------------------------------------------------------------------------
// Release signing (the M15 primitives, the M90 signing discipline).
// ---------------------------------------------------------------------------

export const PLUGIN_RELEASE_MANIFEST_VERSION = 'vexel.plugin-release/v1'
export const PLUGIN_RELEASE_ALGORITHM = 'hmac-sha256'

export interface PluginReleaseManifest {
  version: typeof PLUGIN_RELEASE_MANIFEST_VERSION
  algorithm: string
  keyId: string
  /** SHA-256 over the exact manifest source bytes the release pins. */
  manifestHash: string
  /** The canonical reviewed-bundle hash (the M141 bundleHash). */
  bundleHash: string
  /** b64url HMAC-SHA256 over the canonical release string. */
  signature: string
}

/** The exact string the release HMAC covers (the M15 canonical shape). */
export function canonicalPluginReleaseString(
  release: Pick<PluginReleaseManifest, 'algorithm' | 'keyId' | 'manifestHash' | 'bundleHash'>
): string {
  return [
    PLUGIN_RELEASE_MANIFEST_VERSION,
    release.algorithm,
    release.keyId,
    release.manifestHash,
    release.bundleHash,
  ].join('\u0000')
}

export async function signPluginRelease(input: {
  manifestSrc: string
  files: readonly PluginBundleFile[]
  keyId: string
  material: Uint8Array
}): Promise<PluginReleaseManifest> {
  const manifestHash = await sha256Hex(input.manifestSrc)
  const bundle = await bundleHash(input.files)
  const canonical = canonicalPluginReleaseString({
    algorithm: PLUGIN_RELEASE_ALGORITHM,
    keyId: input.keyId,
    manifestHash,
    bundleHash: bundle,
  })
  const key = await importHmacKey(input.material)
  const signature = await signBridgeRequest(key, canonical)
  return {
    version: PLUGIN_RELEASE_MANIFEST_VERSION,
    algorithm: PLUGIN_RELEASE_ALGORITHM,
    keyId: input.keyId,
    manifestHash,
    bundleHash: bundle,
    signature,
  }
}

export interface PluginReleaseKey {
  keyId: string
  material: Uint8Array
}

export type PluginReleaseVerdict =
  | { ok: true; keyId: string }
  | {
      ok: false
      reason: 'MALFORMED' | 'BAD_ALGORITHM' | 'UNKNOWN_KEY' | 'BAD_SIGNATURE' | 'MANIFEST_MISMATCH'
    }

/**
 * Verify a release manifest against the trusted keys: malformed envelopes
 * refuse MALFORMED, foreign algorithms BAD_ALGORITHM, keys not in the
 * trust set UNKNOWN_KEY, byte drift between the pinned hashes and the
 * provided manifest/bundle MANIFEST_MISMATCH, and a failing HMAC
 * BAD_SIGNATURE. Hash drift is checked before the HMAC so the named
 * reason reflects WHAT drifted.
 */
export async function verifyPluginRelease(input: {
  release: unknown
  keys: readonly PluginReleaseKey[]
  manifestSrc: string
  files: readonly PluginBundleFile[]
}): Promise<PluginReleaseVerdict> {
  if (typeof input.release !== 'object' || input.release === null) {
    return { ok: false, reason: 'MALFORMED' }
  }
  const rec = input.release as Record<string, unknown>
  const version = rec['version']
  const algorithm = rec['algorithm']
  const keyId = rec['keyId']
  const manifestHash = rec['manifestHash']
  const bundleHashField = rec['bundleHash']
  const signature = rec['signature']
  if (
    version !== PLUGIN_RELEASE_MANIFEST_VERSION ||
    typeof algorithm !== 'string' ||
    typeof keyId !== 'string' ||
    keyId === '' ||
    typeof manifestHash !== 'string' ||
    manifestHash === '' ||
    typeof bundleHashField !== 'string' ||
    bundleHashField === '' ||
    typeof signature !== 'string' ||
    signature === ''
  ) {
    return { ok: false, reason: 'MALFORMED' }
  }
  if (algorithm !== PLUGIN_RELEASE_ALGORITHM) return { ok: false, reason: 'BAD_ALGORITHM' }
  const keyEntry = input.keys.find((k) => k.keyId === keyId)
  if (keyEntry === undefined) return { ok: false, reason: 'UNKNOWN_KEY' }
  const actualManifestHash = await sha256Hex(input.manifestSrc)
  const actualBundleHash = await bundleHash(input.files)
  if (
    !timingSafeEqualBytes(hexToBytes(manifestHash), hexToBytes(actualManifestHash)) ||
    !timingSafeEqualBytes(hexToBytes(bundleHashField), hexToBytes(actualBundleHash))
  ) {
    return { ok: false, reason: 'MANIFEST_MISMATCH' }
  }
  const key = await importHmacKey(keyEntry.material)
  const canonical = canonicalPluginReleaseString({
    algorithm,
    keyId,
    manifestHash,
    bundleHash: bundleHashField,
  })
  const valid = await signBridgeRequest(key, canonical)
  if (!timingSafeEqualBytes(b64urlToBytes(valid), b64urlToBytes(signature))) {
    return { ok: false, reason: 'BAD_SIGNATURE' }
  }
  return { ok: true, keyId }
}

const HEX64_RE = /^[0-9a-f]+$/
const B64URL_RE = /^[A-Za-z0-9_-]+$/

function hexToBytes(hex: string): Uint8Array {
  if (!HEX64_RE.test(hex) || hex.length % 2 !== 0) return new Uint8Array(0)
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function b64urlToBytes(text: string): Uint8Array {
  if (!B64URL_RE.test(text)) return new Uint8Array(0)
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const PLUGIN_CAPABILITY_SET: ReadonlySet<PluginCapability> = new Set(PLUGIN_CAPABILITIES)
