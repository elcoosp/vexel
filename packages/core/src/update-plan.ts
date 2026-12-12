/**
 * core/update-plan — the M69 companion auto-update decision tables (pure
 * half).
 *
 * M69 (milestones/M69.md) scope, quoted verbatim:
 *   - "Signed update manifest (ed25519), staged rollout channels
 *     (stable/beta), rollback on failed health check."
 *   - "Atomic binary swap and restart handoff."
 *   - "Handshake returns {protocol, capabilities, minExtension}; extension
 *     shows actionable messages."
 *   - "Delta/grace policy: supports N-1 minor versions."
 *   - "Update opt-out and pinning for enterprises."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Failed update rolls back automatically." — `planUpdateRollback`
 *     restores the previous binary and quarantines the failed version.
 *   - "Mismatched versions show a specific fix, never a generic error." —
 *     `describeVersionMismatch` names the concrete versions, the side to
 *     update and the exact command when one applies.
 *   - "Update downloads verified against signature." — the manifest
 *     signature AND the payload digest must both verify before any swap;
 *     every failure answers a specific rejection reason.
 *
 * The manifest format mirrors the M188 drift-patch envelope discipline:
 * canonical bytes over a fixed field order, Ed25519 verification riding
 * an injected port (`@vexel/core` stays zero-dependency), fail-closed
 * parsing (nothing coerced, no unknown-version tolerance), and a decision
 * table that returns a skip/reject reason instead of guessing. The
 * companion half (companion/src/update.ts) owns the ports: the channel
 * fetch, the payload digest, the atomic swap, the restart handoff, the
 * health check and the rollback rename — the tables here decide, the
 * executor there acts.
 *
 * Pure and isomorphic: no `node:` imports, no DOM, no process.
 */

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface UpdateSemVer {
  major: number
  minor: number
  patch: number
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/

/** Strict three-part semver parse (no ranges, no prerelease, no leading zeros). */
export function parseUpdateSemVer(text: unknown): UpdateSemVer | null {
  if (typeof text !== 'string') return null
  const m = SEMVER_RE.exec(text)
  if (m === null) return null
  const parts = [m[1], m[2], m[3]]
  if (parts.some((p) => p.length > 1 && p[0] === '0')) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

/** The wire shape of a manifest version: a {major, minor, patch} object. */
function parseUpdateSemVerObject(raw: unknown): UpdateSemVer | null {
  if (!isPlainObject(raw)) return null
  const parts = [raw['major'], raw['minor'], raw['patch']]
  if (parts.some((p) => typeof p !== 'number' || !Number.isInteger(p) || (p as number) < 0)) {
    return null
  }
  return {
    major: raw['major'] as number,
    minor: raw['minor'] as number,
    patch: raw['patch'] as number,
  }
}

/** The exact wire string (`1.2.3`, never re-prefixed with `v`). */
export function formatUpdateSemVer(v: UpdateSemVer): string {
  return v.major + '.' + v.minor + '.' + v.patch
}

/** -1 / 0 / 1 by major → minor → patch. */
export function compareUpdateSemVer(a: UpdateSemVer, b: UpdateSemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return 0
}

// ---------------------------------------------------------------------------
// The signed update manifest (ed25519 over canonical bytes, M188 discipline)
// ---------------------------------------------------------------------------

export type UpdateChannel = 'stable' | 'beta'

export interface CompanionUpdateManifestV1 {
  v: 1
  channel: UpdateChannel
  version: UpdateSemVer
  /** ISO timestamp of the release (informational; freshness is version-based). */
  releasedAt: string
  /** sha256 over the binary payload, lowercase hex — the signature covers THIS. */
  sha256: string
  /** Payload size in bytes; the download must match exactly. */
  sizeBytes: number
  /** Short release notes (optional; signed so they cannot be swapped). */
  notes?: string
}

export interface CompanionUpdateEnvelope {
  manifest: CompanionUpdateManifestV1
  /** Base64 Ed25519 signature over `canonicalUpdateManifestBytes(manifest)`. */
  signature: string
  keyId: string
}

/** The Ed25519 verification seam — node:crypto in the companion, test doubles in the suite. */
export type UpdateVerifyPort = (
  bytes: Uint8Array,
  signature: string,
  keyId: string
) => Promise<boolean>

/**
 * The exact bytes a signature covers: stable field order, `notes` present
 * only when defined, the version triple inlined — two JSON texts of the
 * same manifest canonically agree, so re-serialization never breaks a
 * signature.
 */
export function canonicalUpdateManifestBytes(m: CompanionUpdateManifestV1): Uint8Array {
  const canonical: Record<string, unknown> = {
    channel: m.channel,
    releasedAt: m.releasedAt,
    sha256: m.sha256,
    sizeBytes: m.sizeBytes,
    v: m.v,
    version: { major: m.version.major, minor: m.version.minor, patch: m.version.patch },
  }
  if (m.notes !== undefined) canonical['notes'] = m.notes
  return new TextEncoder().encode(JSON.stringify(canonical))
}

const SHA256_RE = /^[0-9a-f]{64}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse an envelope fail-closed: every field shape-checked, nothing
 * coerced, no unknown-version tolerance. Anything malformed answers
 * `{ok: false, reason}` so the caller keeps the running binary — the
 * fallback is the absence of an update, never a degraded half-state.
 */
export function parseUpdateEnvelope(
  text: string
): { ok: true; envelope: CompanionUpdateEnvelope } | { ok: false; reason: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid JSON' }
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: 'not an object' }
  const m = parsed['manifest']
  if (!isPlainObject(m)) return { ok: false, reason: 'manifest missing' }
  if (m['v'] !== 1) return { ok: false, reason: 'unsupported manifest version' }
  const channel = m['channel']
  if (channel !== 'stable' && channel !== 'beta')
    return { ok: false, reason: 'channel must be stable or beta' }
  const version = parseUpdateSemVerObject(m['version'])
  if (version === null)
    return { ok: false, reason: 'version must be a {major, minor, patch} object' }
  if (typeof m['releasedAt'] !== 'string' || Number.isNaN(Date.parse(m['releasedAt'])))
    return { ok: false, reason: 'releasedAt must be an ISO date' }
  if (typeof m['sha256'] !== 'string' || !SHA256_RE.test(m['sha256']))
    return { ok: false, reason: 'sha256 must be 64 lowercase hex chars' }
  if (typeof m['sizeBytes'] !== 'number' || !Number.isInteger(m['sizeBytes']) || m['sizeBytes'] < 1)
    return { ok: false, reason: 'sizeBytes must be a positive integer' }
  if (m['notes'] !== undefined && typeof m['notes'] !== 'string')
    return { ok: false, reason: 'notes must be a string' }
  if (typeof parsed['signature'] !== 'string' || parsed['signature'].length === 0)
    return { ok: false, reason: 'signature missing' }
  if (typeof parsed['keyId'] !== 'string' || parsed['keyId'].length === 0)
    return { ok: false, reason: 'keyId missing' }
  const envelope: CompanionUpdateEnvelope = {
    manifest: {
      v: 1,
      channel,
      version,
      releasedAt: m['releasedAt'] as string,
      sha256: m['sha256'] as string,
      sizeBytes: m['sizeBytes'] as number,
      ...(m['notes'] !== undefined ? { notes: m['notes'] as string } : {}),
    },
    signature: parsed['signature'] as string,
    keyId: parsed['keyId'] as string,
  }
  return { ok: true, envelope }
}

// ---------------------------------------------------------------------------
// Policy — opt-out and pinning for enterprises
// ---------------------------------------------------------------------------

export interface UpdatePolicy {
  /** The enterprise kill switch: no check, no download, no swap. */
  disabled: boolean
  /** Exact `major.minor.patch` — only this version installs (the repair path). */
  pinnedVersion: string | null
  /** Which staged channel the host follows. */
  channel: UpdateChannel
}

export const DEFAULT_UPDATE_POLICY: UpdatePolicy = {
  disabled: false,
  pinnedVersion: null,
  channel: 'stable',
}

/**
 * Parse the policy file/flags fail-closed: malformed fields fall back to
 * the safe default (enabled, stable, unpinned) — garbage never disables
 * updates, and a broken pin never pins to garbage.
 */
export function resolveUpdatePolicy(raw: unknown): UpdatePolicy {
  if (!isPlainObject(raw)) return { ...DEFAULT_UPDATE_POLICY }
  const disabled = raw['disabled'] === true
  const pinnedRaw = raw['pinnedVersion']
  const pinned =
    typeof pinnedRaw === 'string' && parseUpdateSemVer(pinnedRaw) !== null ? pinnedRaw : null
  const channel = raw['channel'] === 'beta' ? 'beta' : 'stable'
  return { disabled, pinnedVersion: pinned, channel }
}

// ---------------------------------------------------------------------------
// The install decision — two stages: download, then verify-and-swap
// ---------------------------------------------------------------------------

export type UpdateSkipReason =
  | 'policy-disabled'
  | 'pinned-version'
  | 'channel-mismatch'
  | 'already-current'
  | 'not-newer'
  | 'quarantined-version'

export type UpdateRejectionReason =
  | 'invalid-envelope'
  | 'untrusted-key-id'
  | 'bad-signature'
  | 'digest-mismatch'
  | 'size-mismatch'

export type CompanionUpdateDecision =
  | {
      action: 'install'
      /** 'download' = fetch the payload; 'swap' = digest verified, swap + restart. */
      stage: 'download' | 'swap'
      version: UpdateSemVer
      channel: UpdateChannel
      detail: string
    }
  | { action: 'skip'; reason: UpdateSkipReason; detail: string }
  | { action: 'reject'; reason: UpdateRejectionReason; detail: string }

export interface CompanionUpdateInput {
  policy: UpdatePolicy
  /** The version of the running binary. */
  currentVersion: UpdateSemVer
  /** The untrusted envelope text straight off the channel. */
  envelopeText: string
  verify: UpdateVerifyPort
  /** sha256 (hex) of the downloaded payload; null = nothing downloaded yet. */
  downloadSha256: string | null
  /** Size in bytes of the downloaded payload; null = nothing downloaded yet. */
  downloadSizeBytes: number | null
  /** Versions that failed their health check before — never offered again. */
  quarantined: readonly string[]
  /** The trusted manifest-signing key ids (fail closed on anything else). */
  trustedKeyIds: readonly string[]
  now: number
}

/**
 * The install decision for one channel check. Stage 1 (no payload yet)
 * answers `install/download` with the signed manifest's expectations;
 * stage 2 (payload fetched) re-runs the table with the digest and size —
 * only an exact digest + size match against the SIGNED manifest reaches
 * `install/swap`. Everything else answers a specific skip/reject reason;
 * the executor never acts on a decision it was not given.
 */
export async function planCompanionUpdate(
  input: CompanionUpdateInput
): Promise<CompanionUpdateDecision> {
  if (input.policy.disabled) {
    return { action: 'skip', reason: 'policy-disabled', detail: 'updates are disabled by policy' }
  }
  const parsed = parseUpdateEnvelope(input.envelopeText)
  if (!parsed.ok) {
    return { action: 'reject', reason: 'invalid-envelope', detail: parsed.reason }
  }
  const envelope = parsed.envelope
  const manifest = envelope.manifest
  if (!input.trustedKeyIds.includes(envelope.keyId)) {
    return {
      action: 'reject',
      reason: 'untrusted-key-id',
      detail: 'manifest key id ' + envelope.keyId + ' is not a trusted signing key',
    }
  }
  const bytes = canonicalUpdateManifestBytes(manifest)
  let verified: boolean
  try {
    verified = await input.verify(bytes, envelope.signature, envelope.keyId)
  } catch {
    verified = false
  }
  if (!verified) {
    return {
      action: 'reject',
      reason: 'bad-signature',
      detail: 'the manifest signature does not verify against ' + envelope.keyId,
    }
  }
  if (manifest.channel !== input.policy.channel) {
    return {
      action: 'skip',
      reason: 'channel-mismatch',
      detail:
        'the host follows the ' +
        input.policy.channel +
        ' channel; the manifest is ' +
        manifest.channel,
    }
  }
  const versionText = formatUpdateSemVer(manifest.version)
  if (input.quarantined.includes(versionText)) {
    return {
      action: 'skip',
      reason: 'quarantined-version',
      detail: versionText + ' failed a health check before and is quarantined',
    }
  }
  if (input.policy.pinnedVersion !== null) {
    if (input.policy.pinnedVersion !== versionText) {
      return {
        action: 'skip',
        reason: 'pinned-version',
        detail:
          'policy pins ' + input.policy.pinnedVersion + '; the manifest offers ' + versionText,
      }
    }
    if (compareUpdateSemVer(input.currentVersion, manifest.version) === 0) {
      return {
        action: 'skip',
        reason: 'already-current',
        detail: 'the running binary is exactly the pinned ' + versionText,
      }
    }
    // Pin repair: install the pinned version even though it is not newer
    // (that is what pinning is for — a broken machine converges to the pin).
    return installDecision(manifest, input, 'policy pins ' + versionText)
  }
  const comparison = compareUpdateSemVer(manifest.version, input.currentVersion)
  if (comparison === 0) {
    return { action: 'skip', reason: 'already-current', detail: 'running ' + versionText }
  }
  if (comparison < 0) {
    return {
      action: 'skip',
      reason: 'not-newer',
      detail: 'running ' + formatUpdateSemVer(input.currentVersion) + ' ≥ offered ' + versionText,
    }
  }
  return installDecision(manifest, input, 'newer release')
}

function installDecision(
  manifest: CompanionUpdateManifestV1,
  input: CompanionUpdateInput,
  why: string
): CompanionUpdateDecision {
  if (input.downloadSha256 === null || input.downloadSizeBytes === null) {
    return {
      action: 'install',
      stage: 'download',
      version: manifest.version,
      channel: manifest.channel,
      detail:
        why +
        ': fetch the payload, then re-check with its sha256 and size (' +
        manifest.sizeBytes +
        ' bytes expected)',
    }
  }
  if (input.downloadSha256 !== manifest.sha256) {
    return {
      action: 'reject',
      reason: 'digest-mismatch',
      detail: 'payload sha256 does not match the signed manifest',
    }
  }
  if (input.downloadSizeBytes !== manifest.sizeBytes) {
    return {
      action: 'reject',
      reason: 'size-mismatch',
      detail:
        'payload is ' + input.downloadSizeBytes + ' bytes; the manifest says ' + manifest.sizeBytes,
    }
  }
  return {
    action: 'install',
    stage: 'swap',
    version: manifest.version,
    channel: manifest.channel,
    detail:
      'signature and digest verified — swap atomically, restart, health-check, roll back on failure',
  }
}

// ---------------------------------------------------------------------------
// The rollback table — "Failed update rolls back automatically."
// ---------------------------------------------------------------------------

export type UpdateRollbackDecision =
  | { action: 'rollback'; restoreVersion: UpdateSemVer; quarantine: string; detail: string }
  | { action: 'quarantine-only'; quarantine: string; detail: string }
  | { action: 'keep'; detail: string }

export interface UpdateRollbackInput {
  /** The binary to restore; null = no previous binary on this host. */
  previousVersion: UpdateSemVer | null
  /** The version whose health check just ran. */
  appliedVersion: UpdateSemVer
  healthCheckPassed: boolean
}

/**
 * The health-check verdict. A passing check keeps the new binary; a
 * failing one rolls back to the previous version and quarantines the
 * failed one so the channel never offers it again (the acceptance bar is
 * automatic — no user decision in the loop). Without a previous binary
 * there is nothing to restore, so the verdict is quarantine-only and the
 * executor must surface the error instead of leaving a broken binary.
 */
export function planUpdateRollback(input: UpdateRollbackInput): UpdateRollbackDecision {
  const applied = formatUpdateSemVer(input.appliedVersion)
  if (input.healthCheckPassed) {
    return { action: 'keep', detail: applied + ' passed the health check' }
  }
  if (input.previousVersion === null) {
    return {
      action: 'quarantine-only',
      quarantine: applied,
      detail:
        applied +
        ' failed the health check and no previous binary exists — quarantine it and report the failure',
    }
  }
  return {
    action: 'rollback',
    restoreVersion: input.previousVersion,
    quarantine: applied,
    detail:
      applied +
      ' failed the health check — restore ' +
      formatUpdateSemVer(input.previousVersion) +
      ' and quarantine ' +
      applied,
  }
}

// ---------------------------------------------------------------------------
// Version-mismatch messages — "a specific fix, never a generic error"
// ---------------------------------------------------------------------------

export type VersionMismatchCode =
  | 'daemon-older'
  | 'extension-older'
  | 'extension-below-min'
  | 'major-gap'
  | 'capability-missing'
  | 'none'

export interface VersionMismatchMessage {
  code: VersionMismatchCode
  /** What happened, with the concrete versions (or capability). */
  summary: string
  /** The specific fix — names the side to update and why. */
  fix: string
  /** The exact command when one applies; null for store updates. */
  command: string | null
}

export interface VersionMismatchInput {
  /** The extension's protocol version (what it sent in `hello`). */
  local: { major: number; minor: number }
  /** What the peer advertised on the handshake (ready or its hello). */
  peer: { major: number; minor: number }
  /** The minor the session NEEDS (a pinned feature) — drives the verdict. */
  requiredMinor?: number
  /** The capability the session needed but the peer did not provide. */
  missingCapability?: string
  /** The `minExtension` floor the peer advertised on `ready` (M69). */
  minExtension?: number
}

const UPDATE_COMMAND = 'vexel-companion update'

/**
 * The handshake-mismatch table. Within the same major the protocol
 * degrades to the lower minor (the N-1 grace, docs/companion-protocol.md
 * §Handshake) — equal or lower negotiated minors are NOT a mismatch, so
 * the verdict is `none` with an empty fix. Everything else names the
 * concrete versions, the side that must move, and the exact command when
 * one applies: never "version mismatch" alone.
 */
export function describeVersionMismatch(input: VersionMismatchInput): VersionMismatchMessage {
  const localText = 'v' + formatUpdateSemVerLike(input.local)
  const peerText = 'v' + formatUpdateSemVerLike(input.peer)
  if (input.missingCapability !== undefined) {
    return {
      code: 'capability-missing',
      summary:
        'the companion does not provide the ' +
        input.missingCapability +
        ' capability' +
        ' (it speaks ' +
        peerText +
        ')',
      fix:
        'update the companion to a version that provides ' +
        input.missingCapability +
        ' — the capability list is the daemon side of the handshake',
      command: UPDATE_COMMAND,
    }
  }
  if (input.peer.major !== input.local.major) {
    const daemonOlder = input.peer.major < input.local.major
    return {
      code: 'major-gap',
      summary:
        'protocol major gap: the companion speaks ' + peerText + ', the extension ' + localText,
      fix: daemonOlder
        ? 'update the companion to major ' +
          String(input.local.major) +
          ' — no v' +
          String(input.peer.major) +
          ' session can serve this extension'
        : 'update the extension from the store — the companion requires major ' +
          String(input.peer.major),
      command: daemonOlder ? UPDATE_COMMAND : null,
    }
  }
  if (input.minExtension !== undefined && input.local.minor < input.minExtension) {
    return {
      code: 'extension-below-min',
      summary:
        'the companion requires protocol ≥ v1.' +
        String(input.minExtension) +
        ' (it serves ' +
        peerText +
        ') and the extension speaks ' +
        localText,
      fix:
        'update the extension from the store — the daemon refuses clients below v1.' +
        String(input.minExtension),
      command: null,
    }
  }
  if (input.requiredMinor !== undefined && input.peer.minor < input.requiredMinor) {
    return {
      code: 'daemon-older',
      summary:
        'the session needs protocol v1.' +
        String(input.requiredMinor) +
        ' but the companion serves ' +
        peerText,
      fix:
        'update the companion to ≥ v1.' +
        String(input.requiredMinor) +
        ' — the pinned feature rides the newer minor',
      command: UPDATE_COMMAND,
    }
  }
  if (input.requiredMinor !== undefined && input.local.minor < input.requiredMinor) {
    return {
      code: 'extension-older',
      summary:
        'the session needs protocol v1.' +
        String(input.requiredMinor) +
        ' but the extension speaks ' +
        localText,
      fix: 'update the extension from the store — the extension is the older side of the handshake',
      command: null,
    }
  }
  if (input.peer.minor < input.local.minor) {
    return {
      code: 'daemon-older',
      summary: 'the companion speaks ' + peerText + ', the extension ' + localText,
      fix:
        'update the companion — features above v1.' +
        String(input.peer.minor) +
        ' are unavailable until it catches up',
      command: UPDATE_COMMAND,
    }
  }
  if (input.peer.minor > input.local.minor) {
    return {
      code: 'extension-older',
      summary: 'the extension speaks ' + localText + ', the companion ' + peerText,
      fix:
        'update the extension from the store — the session degrades to v1.' +
        String(input.local.minor) +
        ' (the N-1 grace) until it catches up',
      command: null,
    }
  }
  return {
    code: 'none',
    summary: 'protocol versions agree (' + localText + ' ↔ ' + peerText + ')',
    fix: '',
    command: null,
  }
}

/** Format a {major, minor} pair (no patch — the protocol has none). */
function formatUpdateSemVerLike(v: { major: number; minor: number }): string {
  return v.major + '.' + v.minor
}

// ---------------------------------------------------------------------------
// Bounded channel cadence (the M188 poll discipline, applied to updates)
// ---------------------------------------------------------------------------

/** The hard ceiling between channel checks (a daemon is not a busy loop). */
export const UPDATE_MAX_POLL_MS = 24 * 60 * 60 * 1000
/** The minimum honest cadence (checks are cheap but not free). */
export const UPDATE_MIN_POLL_MS = 30 * 60 * 1000

export interface UpdatePollInput {
  now: number
  /** Last completed check (ms epoch); null = never checked. */
  lastCheckAt: number | null
  /** Consecutive failed checks (drive the backoff). */
  failedChecks: number
}

export interface UpdatePollPlan {
  checkNow: boolean
  /** 0 when checkNow; else ms until the next check (bounded). */
  nextCheckInMs: number
  detail: string
}

/**
 * The channel schedule: first check immediate, then a base cadence that
 * doubles per consecutive failure and saturates at the hard ceiling —
 * a flapping channel must slow down, never spin.
 */
export function planUpdatePoll(input: UpdatePollInput): UpdatePollPlan {
  if (input.lastCheckAt === null) {
    return { checkNow: true, nextCheckInMs: 0, detail: 'first check runs immediately' }
  }
  const elapsed = Math.max(0, input.now - input.lastCheckAt)
  const backoff = Math.min(
    UPDATE_MAX_POLL_MS,
    UPDATE_MIN_POLL_MS * Math.pow(2, Math.max(0, input.failedChecks))
  )
  if (elapsed >= backoff) {
    return { checkNow: true, nextCheckInMs: 0, detail: 'cadence elapsed — check the channel' }
  }
  return {
    checkNow: false,
    nextCheckInMs: backoff - elapsed,
    detail:
      'next check in ' +
      Math.round((backoff - elapsed) / 1000) +
      's (backoff x' +
      String(Math.pow(2, Math.max(0, input.failedChecks))) +
      ')',
  }
}
