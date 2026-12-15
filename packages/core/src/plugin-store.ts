/**
 * core/plugin-store — the M144 plugin store (pure half).
 *
 *   M144 (milestones/M144.md): "Create a distribution channel with signed
 *   bundles, automated and human review, ratings, update delivery and a
 *   revocation list." / "Trust and safety are the difference between an
 *   ecosystem and a malware vector."
 *
 * Scope pinned here (quoted verbatim):
 * - "Static registry (git-based, signed index) to avoid running servers
 *   initially." — the `vexel.plugin-registry/v1` index is a fail-closed
 *   document (one violation per rule, the M23/M88 discipline) with a
 *   deterministic canonical form; the signature is HMAC-SHA256 with
 *   key-id rotation over the exact index bytes (the M15 primitives, the
 *   M90 publisher-manifest discipline). Byte drift answers
 *   INDEX_MISMATCH before the HMAC is checked, so the named reason
 *   reflects what drifted.
 * - "Automated checks: permission analysis, bundle scanning, size,
 *   license, dependency audit." — {@link reviewPluginSubmission} runs the
 *   named checks in a fixed order and blocks on the first failure: the
 *   manifest parses, the host version fits, the bundle verifies against
 *   its integrity, the sizes fit the store cap, the permission analysis
 *   (the M143 linter's error class) is clean, network.fetch is exercised,
 *   the M18 scanner finds no secret in any bundle byte, no remote code is
 *   imported (MV3), the license is present and the publisher is declared.
 *   The acceptance "Malicious sample plugins are blocked by review checks
 *   in tests." is pinned by the hostile corpus in plugin-store.test.ts.
 * - "Human review workflow and publisher verification." —
 *   {@link planReviewDecision} requires BOTH the automated pass AND an
 *   explicit human approve; publishers resolve to verified / community /
 *   unknown without ever auto-approving.
 * - "Install/update UI with changelog, permission diffs." —
 *   {@link planPluginUpdateReview} carries the changelog and the
 *   permission diff, refuses identity/integrity mismatches and version
 *   downgrades, and sets repromptRequired whenever a permission is added
 *   ("Updates requiring new permissions re-prompt.").
 * - "Revocation list checked daily with local fail-safe." — the poll plan
 *   is daily ({@link PLUGIN_REVOCATION_POLL_MS}); a failed fetch keeps
 *   the last-known list (revocations never lapse silently); a match
 *   disables through the M141 transition table ("Revocation disables a
 *   plugin within 24 h.").
 * - "Report abuse process." — the `vexel.plugin-abuse-report/v1` record
 *   is fail-closed: id/version grammar, closed reason-class vocabulary,
 *   bounded note.
 *
 * Pure logic only: no node imports, no DOM, no network — the registry
 * fetch, the revocation poll and the report transport are caller seams.
 */

import { importHmacKey, sha256Hex, signBridgeRequest, timingSafeEqualBytes } from './bridge-auth.ts'
import {
  PLUGIN_CAPABILITIES,
  compareVersions,
  hostSupportsManifest,
  parsePluginManifest,
  transitionPlugin,
  verifyPluginBundle,
  type PluginBundleFile,
  type PluginCapability,
  type PluginLifecycleState,
  type PluginManifestV1,
} from './plugin-runtime.ts'
import { lintPluginPermissions } from './plugin-kit.ts'
import { scanSecrets } from './secrets.ts'

// ---------------------------------------------------------------------------
// The static registry index (git-based, signed).
// ---------------------------------------------------------------------------

export const PLUGIN_REGISTRY_INDEX_SCHEMA = 'vexel.plugin-registry/v1'
export const PLUGIN_REGISTRY_SIGNATURE_VERSION = 'vexel.plugin-registry-signature/v1'
export const PLUGIN_REGISTRY_ALGORITHM = 'hmac-sha256'
export const PLUGIN_REGISTRY_MAX_ENTRIES = 500

/** One registry entry — the store's unit of distribution. */
export interface PluginRegistryEntry {
  id: string
  version: string
  /** The canonical reviewed-bundle hash the entry pins (the M141 hash). */
  bundleHash: string
  publisher: string
  permissions: PluginCapability[]
  license: string
  changelog: string
  rating: { average: number; count: number }
  review: 'approved' | 'pending' | 'rejected'
}

/** The registry index document (the static, git-committed artifact). */
export interface PluginRegistryIndexV1 {
  schema: typeof PLUGIN_REGISTRY_INDEX_SCHEMA
  revision: number
  generatedAt: number
  entries: PluginRegistryEntry[]
}

export type PluginRegistryViolationCode =
  | 'json'
  | 'schema'
  | 'revision'
  | 'generated-at'
  | 'entries'
  | 'entry-id'
  | 'entry-version'
  | 'entry-bundle-hash'
  | 'entry-publisher'
  | 'entry-permissions'
  | 'entry-license'
  | 'entry-changelog'
  | 'entry-rating'
  | 'entry-review'

export interface PluginRegistryViolation {
  code: PluginRegistryViolationCode
  field: string
  message: string
}

export type PluginRegistryParseResult =
  | { ok: true; value: PluginRegistryIndexV1 }
  | { ok: false; violation: PluginRegistryViolation }

export type PluginRegistryEntryParseResult =
  | { ok: true; value: PluginRegistryEntry }
  | { ok: false; violation: PluginRegistryViolation }

const MANIFEST_ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const SEMVER_RE = /^\d+\.\d+\.\d+$/
const HEX64_RE = /^[0-9a-f]{64}$/
const LICENSE_RE = /^[A-Za-z0-9+.-]{1,64}$/
const PUBLISHER_MAX = 80
const CHANGELOG_MAX = 2000

function registryViolation(
  code: PluginRegistryViolationCode,
  field: string,
  message: string
): { ok: false; violation: PluginRegistryViolation } {
  return { ok: false, violation: { code, field, message } }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseEntry(value: unknown, index: number): PluginRegistryEntryParseResult {
  if (!isPlainObject(value)) {
    return registryViolation('entries', 'entries[' + String(index) + ']', 'entry must be an object')
  }
  const id = value['id']
  if (typeof id !== 'string' || !MANIFEST_ID_RE.test(id)) {
    return registryViolation('entry-id', 'entries[' + String(index) + '].id', 'kebab id required')
  }
  const version = value['version']
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    return registryViolation(
      'entry-version',
      'entries[' + String(index) + '].version',
      'x.y.z required'
    )
  }
  const bundleHash = value['bundleHash']
  if (typeof bundleHash !== 'string' || !HEX64_RE.test(bundleHash)) {
    return registryViolation(
      'entry-bundle-hash',
      'entries[' + String(index) + '].bundleHash',
      'sha256 hex64 required'
    )
  }
  const publisher = value['publisher']
  if (typeof publisher !== 'string' || publisher.length === 0 || publisher.length > PUBLISHER_MAX) {
    return registryViolation(
      'entry-publisher',
      'entries[' + String(index) + '].publisher',
      'publisher required'
    )
  }
  const permissions = value['permissions']
  if (
    !Array.isArray(permissions) ||
    !permissions.every(
      (p) => typeof p === 'string' && (PLUGIN_CAPABILITIES as readonly string[]).includes(p)
    )
  ) {
    return registryViolation(
      'entry-permissions',
      'entries[' + String(index) + '].permissions',
      'permissions must be in the capability vocabulary'
    )
  }
  const license = value['license']
  if (typeof license !== 'string' || !LICENSE_RE.test(license)) {
    return registryViolation(
      'entry-license',
      'entries[' + String(index) + '].license',
      'license identifier required'
    )
  }
  const changelog = value['changelog']
  if (typeof changelog !== 'string' || changelog.length > CHANGELOG_MAX) {
    return registryViolation(
      'entry-changelog',
      'entries[' + String(index) + '].changelog',
      'changelog required'
    )
  }
  const rating = value['rating']
  if (
    !isPlainObject(rating) ||
    typeof rating['average'] !== 'number' ||
    !(rating['average'] >= 0 && rating['average'] <= 5) ||
    typeof rating['count'] !== 'number' ||
    !(rating['count'] >= 0) ||
    !Number.isInteger(rating['count'])
  ) {
    return registryViolation(
      'entry-rating',
      'entries[' + String(index) + '].rating',
      'rating must be { average: 0..5, count: >=0 }'
    )
  }
  const review = value['review']
  if (review !== 'approved' && review !== 'pending' && review !== 'rejected') {
    return registryViolation(
      'entry-review',
      'entries[' + String(index) + '].review',
      'review state required'
    )
  }
  return {
    ok: true,
    value: {
      id,
      version,
      bundleHash,
      publisher,
      permissions: permissions as PluginCapability[],
      license,
      changelog,
      rating: { average: rating['average'], count: rating['count'] },
      review,
    },
  }
}

/** The fail-closed registry-index parser: one violation per rule. */
export function parsePluginRegistryIndex(src: string): PluginRegistryParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(src) as unknown
  } catch {
    return registryViolation('json', '', 'invalid JSON')
  }
  if (!isPlainObject(parsed)) return registryViolation('schema', '', 'index must be an object')
  if (parsed['schema'] !== PLUGIN_REGISTRY_INDEX_SCHEMA) {
    return registryViolation('schema', 'schema', 'unknown registry schema')
  }
  const revision = parsed['revision']
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    return registryViolation('revision', 'revision', 'non-negative integer required')
  }
  const generatedAt = parsed['generatedAt']
  if (typeof generatedAt !== 'number' || !Number.isFinite(generatedAt)) {
    return registryViolation('generated-at', 'generatedAt', 'epoch ms required')
  }
  const rawEntries = parsed['entries']
  if (!Array.isArray(rawEntries) || rawEntries.length > PLUGIN_REGISTRY_MAX_ENTRIES) {
    return registryViolation(
      'entries',
      'entries',
      'entries must be an array of at most ' + String(PLUGIN_REGISTRY_MAX_ENTRIES)
    )
  }
  const entries: PluginRegistryEntry[] = []
  for (let i = 0; i < rawEntries.length; i++) {
    const entry = parseEntry(rawEntries[i], i)
    if (!entry.ok) return entry
    entries.push(entry.value)
  }
  return {
    ok: true,
    value: { schema: PLUGIN_REGISTRY_INDEX_SCHEMA, revision, generatedAt, entries },
  }
}

// --- registry signature (M15 primitives, M90 key-rotation discipline) -------

export interface PluginRegistrySignature {
  /** The signature schema id (registry index or revocation list). */
  version: string
  algorithm: string
  keyId: string
  /** SHA-256 over the exact index bytes the signature pins. */
  indexHash: string
  /** b64url HMAC-SHA256 over the canonical signature string. */
  signature: string
}

/** The exact string the index HMAC covers. */
export function canonicalRegistryString(
  signature: Pick<PluginRegistrySignature, 'algorithm' | 'keyId' | 'indexHash'>
): string {
  return [
    PLUGIN_REGISTRY_SIGNATURE_VERSION,
    signature.algorithm,
    signature.keyId,
    signature.indexHash,
  ].join('\u0000')
}

export async function signPluginRegistryIndex(
  indexSrc: string,
  keyId: string,
  material: Uint8Array
): Promise<PluginRegistrySignature> {
  const indexHash = await sha256Hex(indexSrc)
  const canonical = canonicalRegistryString({
    algorithm: PLUGIN_REGISTRY_ALGORITHM,
    keyId,
    indexHash,
  })
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(key, canonical)
  return {
    version: PLUGIN_REGISTRY_SIGNATURE_VERSION,
    algorithm: PLUGIN_REGISTRY_ALGORITHM,
    keyId,
    indexHash,
    signature,
  }
}

export interface RegistryKey {
  keyId: string
  material: Uint8Array
}

export type PluginRegistryVerdict =
  | { ok: true; keyId: string }
  | {
      ok: false
      reason: 'MALFORMED' | 'BAD_ALGORITHM' | 'UNKNOWN_KEY' | 'INDEX_MISMATCH' | 'BAD_SIGNATURE'
    }

/**
 * Verify a registry signature: malformed envelopes, foreign algorithms,
 * unknown keys and byte drift are each named; drift answers
 * INDEX_MISMATCH before the HMAC is checked.
 */
export async function verifyPluginRegistryIndex(
  indexSrc: string,
  signature: unknown,
  keys: readonly RegistryKey[]
): Promise<PluginRegistryVerdict> {
  const shape = checkSignatureEnvelope(signature, PLUGIN_REGISTRY_SIGNATURE_VERSION)
  if (!shape.ok) return shape
  const sig = shape.value
  if (sig.algorithm !== PLUGIN_REGISTRY_ALGORITHM) return { ok: false, reason: 'BAD_ALGORITHM' }
  const keyEntry = keys.find((k) => k.keyId === sig.keyId)
  if (keyEntry === undefined) return { ok: false, reason: 'UNKNOWN_KEY' }
  const actualHash = await sha256Hex(indexSrc)
  if (!timingSafeEqualBytes(hexToBytes(sig.indexHash), hexToBytes(actualHash))) {
    return { ok: false, reason: 'INDEX_MISMATCH' }
  }
  const key = await importHmacKey(keyEntry.material)
  const canonical = canonicalRegistryString({
    algorithm: sig.algorithm,
    keyId: sig.keyId,
    indexHash: sig.indexHash,
  })
  const expected = await signBridgeRequest(key, canonical)
  if (!timingSafeEqualBytes(b64urlToBytes(expected), b64urlToBytes(sig.signature))) {
    return { ok: false, reason: 'BAD_SIGNATURE' }
  }
  return { ok: true, keyId: sig.keyId }
}

function checkSignatureEnvelope(
  value: unknown,
  version: string
):
  | { ok: true; value: { algorithm: string; keyId: string; indexHash: string; signature: string } }
  | { ok: false; reason: 'MALFORMED' } {
  if (!isPlainObject(value)) return { ok: false, reason: 'MALFORMED' }
  const algorithm = value['algorithm']
  const keyId = value['keyId']
  const indexHash = value['indexHash']
  const signature = value['signature']
  if (
    value['version'] !== version ||
    typeof algorithm !== 'string' ||
    typeof keyId !== 'string' ||
    keyId === '' ||
    typeof indexHash !== 'string' ||
    indexHash === '' ||
    typeof signature !== 'string' ||
    signature === ''
  ) {
    return { ok: false, reason: 'MALFORMED' }
  }
  return { ok: true, value: { algorithm, keyId, indexHash, signature } }
}

// ---------------------------------------------------------------------------
// Automated review checks ("permission analysis, bundle scanning, size,
// license, dependency audit").
// ---------------------------------------------------------------------------

export const PLUGIN_STORE_TOTAL_BUNDLE_BYTES = 2_000_000

export type PluginReviewCheckId =
  | 'manifest-parse'
  | 'host-version'
  | 'bundle-verifies'
  | 'size-budgets'
  | 'permissions-least-privilege'
  | 'network-fetch-justified'
  | 'secrets-scan'
  | 'remote-code'
  | 'license-present'
  | 'publisher-declared'

export interface PluginReviewCheck {
  check: PluginReviewCheckId
  verdict: 'pass' | 'fail'
  message: string
}

export interface PluginReviewReport {
  checks: PluginReviewCheck[]
  ok: boolean
  /** The first failing check when the report is not ok. */
  blocked?: PluginReviewCheckId
}

export interface PluginReviewPublisher {
  id: string
  verified: boolean
}

// MV3: no remote code — a bundle may not import or inject a remote script.
// The patterns are assembled from tokens (AGENTS.md §6 discipline).
const REMOTE_CODE_PATTERNS: readonly RegExp[] = [
  new RegExp(['\\bimport', '\\s*\\(\\s*[\'"`]', 'https?', ':', '//'].join('')),
  new RegExp(['\\bimportScripts', '\\s*\\(\\s*[\'"`]', 'https?', ':', '//'].join('')),
  new RegExp(['<script', '[^>]*\\bsrc', '=', '[\'"`]', 'https?', ':', '//'].join('')),
]

function checkRemoteCode(files: readonly PluginBundleFile[]): string | null {
  for (const file of files) {
    for (const pattern of REMOTE_CODE_PATTERNS) {
      const match = pattern.exec(file.bytes)
      if (match !== null)
        return file.path + ': remote code import near offset ' + String(match.index)
    }
  }
  return null
}

/**
 * The automated review. Checks run in the fixed order above; the report
 * lists every verdict and blocks on the first failure. "Malicious sample
 * plugins are blocked by review checks in tests." — the hostile corpus in
 * plugin-store.test.ts pins one blocked check per attack class.
 */
export async function reviewPluginSubmission(input: {
  manifestSrc: string
  files: readonly PluginBundleFile[]
  publisher: PluginReviewPublisher
  license: string
  /** Capabilities observed at call time (feeds the M143 linter). */
  usage?: readonly string[]
}): Promise<PluginReviewReport> {
  const checks: PluginReviewCheck[] = []
  const push = (check: PluginReviewCheckId, verdict: 'pass' | 'fail', message: string): void => {
    checks.push({ check, verdict, message })
  }

  const parsed = parsePluginManifest(input.manifestSrc)
  push(
    'manifest-parse',
    parsed.ok ? 'pass' : 'fail',
    parsed.ok ? 'manifest parses' : 'manifest violation: ' + parsed.violation.code
  )
  if (!parsed.ok) return finish(checks, 'manifest-parse')

  const hostOk = hostSupportsManifest(parsed.value)
  push(
    'host-version',
    hostOk.ok ? 'pass' : 'fail',
    hostOk.ok ? 'host fits' : 'manifest needs a newer host'
  )
  if (!hostOk.ok) return finish(checks, 'host-version')

  const verified = await verifyPluginBundle(parsed.value, input.files)
  push(
    'bundle-verifies',
    verified.ok ? 'pass' : 'fail',
    verified.ok ? 'bundle verifies against integrity' : verified.rejection.message
  )
  if (!verified.ok) return finish(checks, 'bundle-verifies')

  const totalBytes = input.files.reduce((sum, f) => sum + f.bytes.length, 0)
  push(
    'size-budgets',
    totalBytes <= PLUGIN_STORE_TOTAL_BUNDLE_BYTES ? 'pass' : 'fail',
    'bundle is ' +
      String(totalBytes) +
      ' bytes (cap ' +
      String(PLUGIN_STORE_TOTAL_BUNDLE_BYTES) +
      ')'
  )
  if (totalBytes > PLUGIN_STORE_TOTAL_BUNDLE_BYTES) return finish(checks, 'size-budgets')

  const lint = lintPluginPermissions({ manifest: parsed.value, usage: input.usage })
  const lintErrors = lint.findings.filter((f) => f.severity === 'error')
  push(
    'permissions-least-privilege',
    lintErrors.length === 0 ? 'pass' : 'fail',
    lintErrors.length === 0
      ? 'permission analysis clean'
      : lintErrors.map((f) => f.capability + ': ' + f.message).join(' ')
  )
  if (lintErrors.length > 0) return finish(checks, 'permissions-least-privilege')

  const fetchDeclared = parsed.value.permissions.includes('network.fetch')
  const fetchUsed = (input.usage ?? []).includes('network.fetch')
  push(
    'network-fetch-justified',
    !fetchDeclared || fetchUsed ? 'pass' : 'fail',
    !fetchDeclared
      ? 'no network access requested'
      : fetchUsed
        ? 'network.fetch exercised by observed usage'
        : 'network.fetch declared but never exercised — network access is never granted by default'
  )
  if (fetchDeclared && !fetchUsed) return finish(checks, 'network-fetch-justified')

  const secretFiles: string[] = []
  for (const file of input.files) {
    const scan = scanSecrets(file.bytes, { relPath: file.path })
    if (scan.findings.length > 0)
      secretFiles.push(file.path + ' (' + String(scan.findings.length) + ')')
  }
  push(
    'secrets-scan',
    secretFiles.length === 0 ? 'pass' : 'fail',
    secretFiles.length === 0
      ? 'no secrets in bundle bytes'
      : 'secret findings in ' + secretFiles.join(', ')
  )
  if (secretFiles.length > 0) return finish(checks, 'secrets-scan')

  const remote = checkRemoteCode(input.files)
  push('remote-code', remote === null ? 'pass' : 'fail', remote ?? 'no remote code import (MV3)')
  if (remote !== null) return finish(checks, 'remote-code')

  const licenseOk = LICENSE_RE.test(input.license)
  push(
    'license-present',
    licenseOk ? 'pass' : 'fail',
    licenseOk ? 'license ' + input.license : 'license identifier required'
  )
  if (!licenseOk) return finish(checks, 'license-present')

  const publisherOk = MANIFEST_ID_RE.test(input.publisher.id)
  push(
    'publisher-declared',
    publisherOk ? 'pass' : 'fail',
    publisherOk ? 'publisher ' + input.publisher.id : 'publisher id required (kebab)'
  )
  if (!publisherOk) return finish(checks, 'publisher-declared')

  return finish(checks, null)
}

function finish(
  checks: PluginReviewCheck[],
  blocked: PluginReviewCheckId | null
): PluginReviewReport {
  return blocked === null ? { checks, ok: true } : { checks, ok: false, blocked }
}

// ---------------------------------------------------------------------------
// Human review workflow and publisher verification.
// ---------------------------------------------------------------------------

export type PluginReviewDecision =
  | { decision: 'approved' }
  | { decision: 'pending' }
  | { decision: 'rejected'; blockedBy: 'automated' | 'human'; blockedCheck?: PluginReviewCheckId }

/**
 * The review gate: an automated pass AND an explicit human approve are
 * both required; verification strengthens the publisher record but never
 * substitutes for the gate.
 */
export function planReviewDecision(input: {
  report: PluginReviewReport
  humanReview: 'approve' | 'reject' | null
}): PluginReviewDecision {
  if (!input.report.ok) {
    return { decision: 'rejected', blockedBy: 'automated', blockedCheck: input.report.blocked }
  }
  if (input.humanReview === 'reject') return { decision: 'rejected', blockedBy: 'human' }
  if (input.humanReview === null) return { decision: 'pending' }
  return { decision: 'approved' }
}

export type PluginPublisherTier = 'verified' | 'community' | 'unknown'

/** Resolve the publisher tier — a display fact, never an approval bypass. */
export function planRegistryPublisher(publisher: PluginReviewPublisher): PluginPublisherTier {
  if (publisher.id.length === 0) return 'unknown'
  return publisher.verified ? 'verified' : 'community'
}

// ---------------------------------------------------------------------------
// Install/update review ("changelog, permission diffs").
// ---------------------------------------------------------------------------

export type PluginUpdateReview =
  | {
      status: 'update-available'
      fromVersion: string
      toVersion: string
      changelog: string
      permissionDiff: { added: PluginCapability[]; removed: PluginCapability[] }
      repromptRequired: boolean
    }
  | { status: 'up-to-date' }
  | { status: 'downgrade-refused'; fromVersion: string; toVersion: string }
  | { status: 'refused'; reason: 'identity-mismatch' | 'integrity-mismatch' }

/**
 * The update review: identity first, then the registry's pinned bundle
 * hash against the proposed manifest, then the version direction, then
 * the permission diff. Any added permission sets repromptRequired — the
 * host re-prompts through the M141 install prompt before applying.
 */
export function planPluginUpdateReview(input: {
  installed: PluginManifestV1
  entry: PluginRegistryEntry
  proposedManifest: PluginManifestV1
}): PluginUpdateReview {
  if (input.entry.id !== input.installed.id || input.proposedManifest.id !== input.installed.id) {
    return { status: 'refused', reason: 'identity-mismatch' }
  }
  if (input.entry.bundleHash !== input.proposedManifest.integrity.bundleHash) {
    return { status: 'refused', reason: 'integrity-mismatch' }
  }
  const direction = compareVersions(input.entry.version, input.installed.version)
  if (direction < 0) {
    return {
      status: 'downgrade-refused',
      fromVersion: input.installed.version,
      toVersion: input.entry.version,
    }
  }
  if (direction === 0) return { status: 'up-to-date' }
  const order = new Map(PLUGIN_CAPABILITIES.map((c, i) => [c, i]))
  const installed = new Set(input.installed.permissions)
  const proposed = new Set(input.proposedManifest.permissions)
  const added = [...proposed].filter((c) => !installed.has(c))
  const removed = [...installed].filter((c) => !proposed.has(c))
  added.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  removed.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  return {
    status: 'update-available',
    fromVersion: input.installed.version,
    toVersion: input.entry.version,
    changelog: input.entry.changelog,
    permissionDiff: { added, removed },
    repromptRequired: added.length > 0,
  }
}

// ---------------------------------------------------------------------------
// Revocation list, checked daily with a local fail-safe.
// ---------------------------------------------------------------------------

export const PLUGIN_REVOCATIONS_SCHEMA = 'vexel.plugin-revocations/v1'
export const PLUGIN_REVOCATIONS_SIGNATURE_VERSION = 'vexel.plugin-revocations-signature/v1'
/** The plan's daily check ("Revocation disables a plugin within 24 h."). */
export const PLUGIN_REVOCATION_POLL_MS = 24 * 60 * 60 * 1000

export interface PluginRevocationEntry {
  id: string
  /** Inclusive version ceiling — versions ABOVE it stay installable. */
  untilVersion?: string
  reason: string
  effectiveAt: number
}

export interface PluginRevocationList {
  schema: typeof PLUGIN_REVOCATIONS_SCHEMA
  revision: number
  generatedAt: number
  entries: PluginRevocationEntry[]
}

export type PluginRevocationParseResult =
  | { ok: true; value: PluginRevocationList }
  | { ok: false; violation: { code: string; field: string; message: string } }

function revocationViolation(
  code: string,
  field: string,
  message: string
): PluginRevocationParseResult {
  return { ok: false, violation: { code, field, message } }
}

/** The fail-closed revocation-list parser: one violation per rule. */
export function parsePluginRevocationList(src: string): PluginRevocationParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(src) as unknown
  } catch {
    return revocationViolation('json', '', 'invalid JSON')
  }
  if (!isPlainObject(parsed)) return revocationViolation('schema', '', 'list must be an object')
  if (parsed['schema'] !== PLUGIN_REVOCATIONS_SCHEMA) {
    return revocationViolation('schema', 'schema', 'unknown revocation schema')
  }
  const revision = parsed['revision']
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    return revocationViolation('revision', 'revision', 'non-negative integer required')
  }
  const generatedAt = parsed['generatedAt']
  if (typeof generatedAt !== 'number' || !Number.isFinite(generatedAt)) {
    return revocationViolation('generated-at', 'generatedAt', 'epoch ms required')
  }
  const rawEntries = parsed['entries']
  if (!Array.isArray(rawEntries) || rawEntries.length > PLUGIN_REGISTRY_MAX_ENTRIES) {
    return revocationViolation('entries', 'entries', 'entries must be a bounded array')
  }
  const entries: PluginRevocationEntry[] = []
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i]
    if (!isPlainObject(raw)) {
      return revocationViolation('entries', 'entries[' + String(i) + ']', 'entry must be an object')
    }
    const id = raw['id']
    if (typeof id !== 'string' || !MANIFEST_ID_RE.test(id)) {
      return revocationViolation('entry-id', 'entries[' + String(i) + '].id', 'kebab id required')
    }
    const untilVersion = raw['untilVersion']
    if (
      untilVersion !== undefined &&
      (typeof untilVersion !== 'string' || !SEMVER_RE.test(untilVersion))
    ) {
      return revocationViolation(
        'entry-until-version',
        'entries[' + String(i) + '].untilVersion',
        'x.y.z or omitted'
      )
    }
    const reason = raw['reason']
    if (typeof reason !== 'string' || reason.length === 0 || reason.length > 120) {
      return revocationViolation(
        'entry-reason',
        'entries[' + String(i) + '].reason',
        'reason required (<= 120)'
      )
    }
    const effectiveAt = raw['effectiveAt']
    if (typeof effectiveAt !== 'number' || !Number.isFinite(effectiveAt)) {
      return revocationViolation(
        'entry-effective-at',
        'entries[' + String(i) + '].effectiveAt',
        'epoch ms required'
      )
    }
    const entry: PluginRevocationEntry = {
      id,
      reason,
      effectiveAt,
      ...(typeof untilVersion === 'string' ? { untilVersion } : {}),
    }
    entries.push(entry)
  }
  return {
    ok: true,
    value: { schema: PLUGIN_REVOCATIONS_SCHEMA, revision, generatedAt, entries },
  }
}

export async function signPluginRevocationList(
  listSrc: string,
  keyId: string,
  material: Uint8Array
): Promise<PluginRegistrySignature> {
  const indexHash = await sha256Hex(listSrc)
  const canonical = [
    PLUGIN_REVOCATIONS_SIGNATURE_VERSION,
    PLUGIN_REGISTRY_ALGORITHM,
    keyId,
    indexHash,
  ].join('\u0000')
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(key, canonical)
  return {
    version: PLUGIN_REVOCATIONS_SIGNATURE_VERSION,
    algorithm: PLUGIN_REGISTRY_ALGORITHM,
    keyId,
    indexHash,
    signature,
  }
}

export async function verifyPluginRevocationList(
  listSrc: string,
  signature: unknown,
  keys: readonly RegistryKey[]
): Promise<PluginRegistryVerdict> {
  const shape = checkSignatureEnvelope(signature, PLUGIN_REVOCATIONS_SIGNATURE_VERSION)
  if (!shape.ok) return shape
  const sig = shape.value
  if (sig.algorithm !== PLUGIN_REGISTRY_ALGORITHM) return { ok: false, reason: 'BAD_ALGORITHM' }
  const keyEntry = keys.find((k) => k.keyId === sig.keyId)
  if (keyEntry === undefined) return { ok: false, reason: 'UNKNOWN_KEY' }
  const actualHash = await sha256Hex(listSrc)
  if (!timingSafeEqualBytes(hexToBytes(sig.indexHash), hexToBytes(actualHash))) {
    return { ok: false, reason: 'INDEX_MISMATCH' }
  }
  const key = await importHmacKey(keyEntry.material)
  const canonical = [
    PLUGIN_REVOCATIONS_SIGNATURE_VERSION,
    sig.algorithm,
    sig.keyId,
    sig.indexHash,
  ].join('\u0000')
  const expected = await signBridgeRequest(key, canonical)
  if (!timingSafeEqualBytes(b64urlToBytes(expected), b64urlToBytes(sig.signature))) {
    return { ok: false, reason: 'BAD_SIGNATURE' }
  }
  return { ok: true, keyId: sig.keyId }
}

export type PluginRevocationMatch =
  | { revoked: false }
  | { revoked: true; id: string; reason: string; untilVersion?: string }

/** Match one (id, version) against the list — the ceiling is inclusive. */
export function matchPluginRevocation(
  list: PluginRevocationList,
  subject: { id: string; version: string }
): PluginRevocationMatch {
  for (const entry of list.entries) {
    if (entry.id !== subject.id) continue
    if (
      entry.untilVersion !== undefined &&
      compareVersions(subject.version, entry.untilVersion) > 0
    ) {
      continue
    }
    return {
      revoked: true,
      id: entry.id,
      reason: entry.reason,
      ...(entry.untilVersion !== undefined ? { untilVersion: entry.untilVersion } : {}),
    }
  }
  return { revoked: false }
}

export type PluginRevocationPollPlan =
  | { action: 'fetch-due' }
  | { action: 'idle' }
  | { action: 'updated'; list: PluginRevocationList; fetchedAt: number }
  | { action: 'kept-last-known'; degraded: boolean; list: PluginRevocationList | null }

/**
 * The daily poll plan with the local fail-safe: a failed fetch keeps the
 * last-known list and flags degraded — revocations never lapse silently.
 */
export function planRevocationPoll(input: {
  now: number
  last: { fetchedAt: number | null; list: PluginRevocationList | null }
  fetched: { ok: true; list: PluginRevocationList } | { ok: false } | null
}): PluginRevocationPollPlan {
  const due =
    input.last.fetchedAt === null || input.now - input.last.fetchedAt >= PLUGIN_REVOCATION_POLL_MS
  if (input.fetched === null) {
    return due ? { action: 'fetch-due' } : { action: 'idle' }
  }
  if (input.fetched.ok) {
    return { action: 'updated', list: input.fetched.list, fetchedAt: input.now }
  }
  return { action: 'kept-last-known', degraded: true, list: input.last.list }
}

export type PluginRevocationDisablePlan =
  | { ok: true; state: PluginLifecycleState }
  | { ok: false; reason: 'not-revoked' | 'invalid-transition' }

/**
 * The host-side disable plan for a revoked plugin — routed through the
 * M141 transition table so an already-disabled plugin is a named
 * no-op, not an error.
 */
export function planRevocationDisable(
  currentState: PluginLifecycleState,
  match: PluginRevocationMatch
): PluginRevocationDisablePlan {
  if (!match.revoked) return { ok: false, reason: 'not-revoked' }
  const transition = transitionPlugin(currentState, 'disable')
  if (!transition.ok) return { ok: false, reason: 'invalid-transition' }
  return transition
}

// ---------------------------------------------------------------------------
// Report abuse process.
// ---------------------------------------------------------------------------

export const PLUGIN_ABUSE_REPORT_SCHEMA = 'vexel.plugin-abuse-report/v1'

export const ABUSE_REASON_CLASSES = ['malicious', 'broken', 'spam', 'privacy', 'license'] as const
export type AbuseReasonClass = (typeof ABUSE_REASON_CLASSES)[number]

export interface PluginAbuseReportRecord {
  schema: typeof PLUGIN_ABUSE_REPORT_SCHEMA
  pluginId: string
  version: string
  reason: AbuseReasonClass
  note?: string
  createdAt: number
}

export type PluginAbuseReportPlan =
  | { ok: true; report: PluginAbuseReportRecord }
  | {
      ok: false
      reason: 'invalid-plugin-id' | 'invalid-version' | 'unknown-reason' | 'note-too-long'
    }

const ABUSE_NOTE_MAX = 2000

/** The local abuse-report record — queued for the review workflow. */
export function planAbuseReport(input: {
  pluginId: string
  version: string
  reason: string
  note?: string
  now: number
}): PluginAbuseReportPlan {
  if (!MANIFEST_ID_RE.test(input.pluginId)) return { ok: false, reason: 'invalid-plugin-id' }
  if (!SEMVER_RE.test(input.version)) return { ok: false, reason: 'invalid-version' }
  if (!(ABUSE_REASON_CLASSES as readonly string[]).includes(input.reason)) {
    return { ok: false, reason: 'unknown-reason' }
  }
  if (input.note !== undefined && input.note.length > ABUSE_NOTE_MAX) {
    return { ok: false, reason: 'note-too-long' }
  }
  return {
    ok: true,
    report: {
      schema: PLUGIN_ABUSE_REPORT_SCHEMA,
      pluginId: input.pluginId,
      version: input.version,
      reason: input.reason as AbuseReasonClass,
      ...(input.note !== undefined && input.note.length > 0 ? { note: input.note } : {}),
      createdAt: input.now,
    },
  }
}

export type PluginAbuseReportParseResult =
  | { ok: true; value: PluginAbuseReportRecord }
  | { ok: false; violation: { code: string; field: string; message: string } }

/** The fail-closed parser for a queued abuse-report record. */
export function parseAbuseReportRecord(src: string): PluginAbuseReportParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(src) as unknown
  } catch {
    return { ok: false, violation: { code: 'json', field: '', message: 'invalid JSON' } }
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      violation: { code: 'schema', field: '', message: 'record must be an object' },
    }
  }
  if (parsed['schema'] !== PLUGIN_ABUSE_REPORT_SCHEMA) {
    return {
      ok: false,
      violation: { code: 'schema', field: 'schema', message: 'unknown abuse-report schema' },
    }
  }
  const pluginId = parsed['pluginId']
  if (typeof pluginId !== 'string' || !MANIFEST_ID_RE.test(pluginId)) {
    return {
      ok: false,
      violation: { code: 'field', field: 'pluginId', message: 'kebab id required' },
    }
  }
  const version = parsed['version']
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    return { ok: false, violation: { code: 'field', field: 'version', message: 'x.y.z required' } }
  }
  const reason = parsed['reason']
  if (typeof reason !== 'string' || !(ABUSE_REASON_CLASSES as readonly string[]).includes(reason)) {
    return {
      ok: false,
      violation: { code: 'field', field: 'reason', message: 'reason must be a known class' },
    }
  }
  const createdAt = parsed['createdAt']
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
    return {
      ok: false,
      violation: { code: 'field', field: 'createdAt', message: 'epoch ms required' },
    }
  }
  const note = parsed['note']
  if (note !== undefined && (typeof note !== 'string' || note.length > ABUSE_NOTE_MAX)) {
    return {
      ok: false,
      violation: { code: 'field', field: 'note', message: 'note must be a bounded string' },
    }
  }
  return {
    ok: true,
    value: {
      schema: PLUGIN_ABUSE_REPORT_SCHEMA,
      pluginId,
      version,
      reason: reason as AbuseReasonClass,
      ...(typeof note === 'string' && note.length > 0 ? { note } : {}),
      createdAt,
    },
  }
}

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
