/**
 * M18 (milestones/M18.md) — the bridge-side secret-scan policy.
 *
 *   "Modes: off / warn (default) / redact / block; per-workspace allowlist
 *    with justification and expiry."
 *
 * The policy is server-scoped (one mode for the whole daemon, the mode the
 * operator booted with) and the allowlist lives here so the `/v1/secrets/
 * allow` route can add entries at runtime; every entry carries its
 * justification and expiry, and expired entries stop allowing without any
 * cleanup pass. The scanning itself is the pure `@vexel/core` engine —
 * this module only holds the decision inputs and the wire outcome.
 */
import {
  applySecretPolicy,
  type SecretAllowEntry,
  type SecretFinding,
  type SecretMode,
} from '@vexel/core'

export type { SecretAllowEntry, SecretFinding, SecretMode }

/** Findings attached to a wire response (masked previews only). */
export interface SecretsWireReport {
  readonly mode: SecretMode
  readonly findings: readonly SecretFinding[]
  /** True when the response content was rewritten by redact mode. */
  readonly redacted?: boolean
}

export interface SecretsPolicyOptions {
  /** Defaults to 'warn' (M18: "warn (default)"). */
  mode?: SecretMode
  /** Preloaded allowlist entries (tests / config boot). */
  allowlist?: readonly SecretAllowEntry[]
}

export class SecretsPolicy {
  readonly mode: SecretMode
  private allowlist: SecretAllowEntry[]

  constructor(opts: SecretsPolicyOptions = {}) {
    this.mode = opts.mode ?? 'warn'
    this.allowlist = [...(opts.allowlist ?? [])]
  }

  /** The effective allowlist (for the allow-route response and tests). */
  listAllowlist(): readonly SecretAllowEntry[] {
    return [...this.allowlist]
  }

  /**
   * M20: the Forget-everything flow clears the whole runtime allowlist —
   * "justified" exceptions are user data and must not survive "Clear all
   * Vexel data".
   */
  resetAllowlist(): void {
    this.allowlist = []
  }

  /**
   * Add an allowlist entry. `ttlDays` is the M18 "justification and
   * expiry" contract: the entry stops allowing when the TTL lapses.
   * Returns the stored entry (with the computed absolute expiry).
   */
  addAllowlistEntry(entry: {
    pathGlob: string
    rules?: readonly string[]
    justification: string
    ttlDays?: number
  }): SecretAllowEntry {
    const ttl = entry.ttlDays ?? 30
    const stored: SecretAllowEntry = {
      pathGlob: entry.pathGlob,
      justification: entry.justification,
      expiresAt: ttl > 0 ? Date.now() + ttl * 24 * 3_600_000 : 0,
      ...(entry.rules ? { rules: [...entry.rules] } : {}),
    }
    this.allowlist.push(stored)
    return stored
  }

  /**
   * The one outbound decision (M18): `block` carries EMPTY content so no
   * caller can forward the secret by accident, `redact` returns the
   * rewritten document, `warn` returns the findings next to the content.
   */
  outbound(
    content: string,
    opts: { relPath?: string } = {}
  ): {
    action: 'pass' | 'warn' | 'redacted' | 'blocked'
    content: string
    report?: SecretsWireReport
  } {
    const outcome = applySecretPolicy(content, this.mode, {
      relPath: opts.relPath,
      allowlist: this.allowlist,
    })
    if (outcome.action === 'pass') return { action: 'pass', content: outcome.content }
    const report: SecretsWireReport = {
      mode: this.mode,
      findings: outcome.findings,
      ...(outcome.action === 'redacted' ? { redacted: true } : {}),
    }
    return { action: outcome.action, content: outcome.content, report }
  }
}
