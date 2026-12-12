/**
 * core/secret-refs — the M86 OS keychain decision tables (pure half).
 *
 * M86 (milestones/M86.md) scope, quoted verbatim:
 *   - "Backends: macOS Keychain, Windows Credential Manager,
 *     libsecret/kwallet with encrypted-file fallback."
 *   - "Secret reference API (`secret://github/default`) usable by
 *     services, never returned to the browser."
 *   - "Audit entries on access."
 *   - "Rotation reminders."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Secret values never appear in logs, storage or messages (canary
 *     scan)." — the reference type has NO value field anywhere, and the
 *     canary scan (`assertNoSecretValue`) flags any payload that carries
 *     one of the probed values. Values live ONLY inside the companion's
 *     backend; the extension sees `secret://` references and never a
 *     token.
 *   - "Works on all three OSes." — the backend table resolves a concrete
 *     store for darwin/win32/linux and degrades to the encrypted file
 *     (the M86 risk mitigation for "headless Linux without secret
 *     service") instead of failing.
 *   - "Removing a secret revokes dependent features gracefully." — the
 *     removal plan names the dependent features to disable; a caller
 *     that cannot name its dependents refuses (fail closed — no silent
 *     feature breakage).
 *
 * The extension-side UI half rides `maskSecret` (the masked-input
 * discipline: the value is never rendered, not even truncated) and the
 * rotation planner for the "rotate this token" affordance.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

// ---------------------------------------------------------------------------
// The reference format — "Secret reference API (`secret://github/default`)"
// ---------------------------------------------------------------------------

/** The scheme every reference carries. */
export const SECRET_REF_PREFIX = 'secret://'

/** The segment bounds (fail-closed sizing at every boundary). */
export const SECRET_SERVICE_MAX = 64
export const SECRET_ACCOUNT_MAX = 64

/** The parsed reference. There is NO value field — by construction. */
export interface SecretRef {
  /** The credential service (`github`, `npm`, a provider id …). */
  readonly service: string
  /** The account/key within the service (`default`, a user handle …). */
  readonly account: string
}

const REF_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export type SecretRefParse = { ok: true; ref: SecretRef } | { ok: false; reason: string }

/**
 * Parse and validate one reference. Fails closed on: the wrong scheme,
 * a missing or extra segment, empty segments, path-unsafe `..` shapes,
 * oversized segments and characters outside the safe set — a malformed
 * reference must never reach a backend lookup.
 */
export function parseSecretRef(value: string): SecretRefParse {
  const raw = value.trim()
  if (!raw.startsWith(SECRET_REF_PREFIX)) {
    return { ok: false, reason: 'a secret reference must start with ' + SECRET_REF_PREFIX }
  }
  const rest = raw.slice(SECRET_REF_PREFIX.length)
  const parts = rest.split('/')
  if (parts.length !== 2) {
    return { ok: false, reason: 'a secret reference is secret://<service>/<account>' }
  }
  const [service, account] = parts
  if (
    service === '' ||
    account === '' ||
    service.length > SECRET_SERVICE_MAX ||
    account.length > SECRET_ACCOUNT_MAX ||
    !REF_SEGMENT_RE.test(service) ||
    !REF_SEGMENT_RE.test(account)
  ) {
    return {
      ok: false,
      reason:
        'the reference segments must be 1–' +
        String(SECRET_ACCOUNT_MAX) +
        ' chars of [A-Za-z0-9._-] (no path escapes)',
    }
  }
  return { ok: true, ref: { service, account } }
}

/** Render one reference (the only serialization there is). */
export function formatSecretRef(service: string, account: string): string {
  return SECRET_REF_PREFIX + service + '/' + account
}

// ---------------------------------------------------------------------------
// Backend selection — "Works on all three OSes."
// ---------------------------------------------------------------------------

/** The concrete stores the companion can mount (M86's backend list). */
export type KeychainBackendId =
  | 'macos-keychain'
  | 'windows-credential-manager'
  | 'libsecret'
  | 'encrypted-file'

/** The availability probes the host runs before asking the planner. */
export interface KeychainProbes {
  /** /usr/bin/security exists (macOS). */
  hasSecurityCli?: boolean
  /** secret-tool exists (libsecret). */
  hasSecretTool?: boolean
  /** PowerShell CredentialManager module reachable (Windows). */
  hasCredentialManager?: boolean
}

export interface KeychainBackendPlan {
  readonly backend: KeychainBackendId
  /** Why (the honest fallback explanation the doctor page renders). */
  readonly reason?: string
}

/**
 * The backend decision. Native store per OS when its probe answers; the
 * encrypted file otherwise (the milestone's headless-Linux mitigation:
 * "Mitigation: encrypted file with user passphrase option"). An unknown
 * platform never invents a native store.
 */
export function planKeychainBackend(platform: string, probes: KeychainProbes): KeychainBackendPlan {
  if (platform === 'darwin') {
    if (probes.hasSecurityCli === true) return { backend: 'macos-keychain' }
    return {
      backend: 'encrypted-file',
      reason: 'the macOS security CLI was not found — using the encrypted file fallback',
    }
  }
  if (platform === 'win32') {
    if (probes.hasCredentialManager === true) return { backend: 'windows-credential-manager' }
    return {
      backend: 'encrypted-file',
      reason:
        'the Windows Credential Manager was not reachable — using the encrypted file fallback',
    }
  }
  if (platform === 'linux') {
    if (probes.hasSecretTool === true) return { backend: 'libsecret' }
    return {
      backend: 'encrypted-file',
      reason:
        'no secret service (secret-tool not found) — using the encrypted file fallback; pass a passphrase to unlock',
    }
  }
  return {
    backend: 'encrypted-file',
    reason: 'no native keychain on this platform — using the encrypted file fallback',
  }
}

// ---------------------------------------------------------------------------
// The canary — "Secret values never appear in logs, storage or messages"
// ---------------------------------------------------------------------------

export interface SecretCanary {
  readonly ok: boolean
  readonly reason?: string
}

/**
 * The canary scan: ok ONLY when at least one probe value was given
 * (scanning against nothing proves nothing — fail closed) and the
 * payload carries none of them. The companion runs it over audit
 * targets, error texts and wire answers in tests; the storage backend
 * runs its own equivalent on the persisted bytes.
 */
export function assertNoSecretValue(payload: string, values: readonly string[]): SecretCanary {
  // `every` covers the empty set too — an empty probe set proves nothing.
  if (values.every((v) => v === '')) {
    return { ok: false, reason: 'the canary scan needs at least one probe value (fail closed)' }
  }
  for (const value of values) {
    if (value !== '' && payload.includes(value)) {
      return { ok: false, reason: 'the payload carries a secret value' }
    }
  }
  return { ok: true }
}

/** The masked-input constant — the UI renders THIS, never the value. */
export const MASKED_SECRET = '••••••••'

/** The masked input rendering (the value is never echoed, even truncated). */
export function maskSecret(): string {
  return MASKED_SECRET
}

// ---------------------------------------------------------------------------
// Rotation reminders — "Rotation reminders."
// ---------------------------------------------------------------------------

/** The default rotation policy (days). */
export const ROTATION_POLICY_DAYS = 90

/** The reminder fires at 80% of the policy window. */
const REMIND_RATIO = 0.8

export interface RotationPlan {
  readonly action: 'ok' | 'remind' | 'overdue'
  /** Whole days since the last rotation (when one is known). */
  readonly daysSince?: number
  readonly reason?: string
}

export interface RotationPlanInput {
  /** The ISO timestamp of the last rotation; unknown when never set. */
  readonly lastRotatedAt?: string
  /** Now (ISO). */
  readonly now: string
  /** The policy window in days; defaults to ROTATION_POLICY_DAYS. */
  readonly policyDays?: number
}

/**
 * The rotation decision. Unknown age reminds (never silently healthy);
 * past 80% of the window reminds; past the window is overdue. The
 * timestamps that fail to parse fail closed to `remind` too.
 */
export function planRotationReminder(input: RotationPlanInput): RotationPlan {
  const policy = input.policyDays ?? ROTATION_POLICY_DAYS
  if (input.lastRotatedAt === undefined) {
    return { action: 'remind', reason: 'the last rotation is unknown — set or rotate the secret' }
  }
  const rotated = Date.parse(input.lastRotatedAt)
  const now = Date.parse(input.now)
  if (!Number.isFinite(rotated) || !Number.isFinite(now)) {
    return { action: 'remind', reason: 'the rotation timestamps do not parse — verify the secret' }
  }
  const daysSince = Math.floor((now - rotated) / 86_400_000)
  if (daysSince >= policy) {
    return {
      action: 'overdue',
      daysSince,
      reason: 'the secret is ' + String(daysSince) + ' days old — rotate it now',
    }
  }
  if (daysSince >= Math.floor(policy * REMIND_RATIO)) {
    return {
      action: 'remind',
      daysSince,
      reason: 'the secret is ' + String(daysSince) + ' days old — rotate it soon',
    }
  }
  return { action: 'ok', daysSince }
}

// ---------------------------------------------------------------------------
// Removal — "Removing a secret revokes dependent features gracefully."
// ---------------------------------------------------------------------------

export interface SecretRemovalPlan {
  readonly ok: boolean
  /** The reference being removed (never a value). */
  readonly ref?: string
  /** The dependent feature ids the caller must revoke/disable. */
  readonly revoke?: readonly string[]
  /** The honest per-feature note the UI renders. */
  readonly notes?: readonly string[]
  readonly reason?: string
}

/**
 * The removal plan. A caller that cannot name what depends on the
 * secret refuses — deleting a credential with unknown blast radius is
 * exactly the silent breakage the acceptance criterion forbids. With
 * dependents named, the plan carries the revoke list and the per-feature
 * notes; the companion deletes AFTER the features are disabled.
 */
export function planSecretRemoval(ref: string, dependents: readonly string[]): SecretRemovalPlan {
  const parsed = parseSecretRef(ref)
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason }
  }
  const named = dependents.filter((d) => d.trim() !== '')
  if (named.length === 0) {
    return {
      ok: false,
      reason:
        'name the dependent features (or none — then remove their references first); refusing an unknown-blast-radius delete',
    }
  }
  return {
    ok: true,
    ref: parsed.ref.service + '/' + parsed.ref.account,
    revoke: named,
    notes: named.map((feature) => 'disable ' + feature + ' — it reads ' + ref),
  }
}
