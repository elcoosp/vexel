/**
 * companion/update — the M69 auto-update executor (the companion half;
 * core/update-plan.ts owns the decision tables).
 *
 * M69 (milestones/M69.md) scope, quoted verbatim:
 *   - "Signed update manifest (ed25519), staged rollout channels
 *     (stable/beta), rollback on failed health check."
 *   - "Atomic binary swap and restart handoff."
 *   - "Update opt-out and pinning for enterprises."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Failed update rolls back automatically." — after the swap, a
 *     failing health check (or any error past the backup) restores the
 *     `.previous` binary, reruns the restart handoff and quarantines the
 *     failed version in the state file, so the channel never offers it
 *     again.
 *   - "Update downloads verified against signature." — the manifest
 *     signature verifies against a trusted key AND the payload digest +
 *     size match the signed manifest before anything touches the running
 *     binary; every other answer is a recorded no-op.
 *
 * The executor never decides: `planCompanionUpdate` (stage download →
 * stage swap) and `planUpdateRollback` decide, this module fetches, digs
 * the payload sha256, renames atomically and reports. The channel
 * transports are ports — the daemon wires node:https fetches, the suite
 * wires in-memory doubles.
 */
import fs from 'node:fs'
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import {
  formatUpdateSemVer,
  parseUpdateSemVer,
  planCompanionUpdate,
  planUpdateRollback,
  resolveUpdatePolicy,
  type CompanionUpdateDecision,
  type UpdatePolicy,
  type UpdateVerifyPort,
} from '@vexel/core'
import { getErrorMessage } from '@vexel/bridge/src/engine.ts'

/** The updater state file — 0600, the companion's own update memory. */
export interface UpdateState {
  /** ISO timestamp of the last completed check; null = never checked. */
  lastCheckAt: string | null
  /** The version the last successful apply left running; null = none yet. */
  appliedVersion: string | null
  /** The version the last successful apply replaced; null = none yet. */
  previousVersion: string | null
  /** Versions that failed a health check — never offered again. */
  quarantined: string[]
  /** The last skip/reject/failure detail, for update.status rendering. */
  lastError: string | null
}

const EMPTY_STATE: UpdateState = {
  lastCheckAt: null,
  appliedVersion: null,
  previousVersion: null,
  quarantined: [],
  lastError: null,
}

/** The exact status surface the `update.status` wire method renders. */
export interface UpdateStatus extends UpdateState {
  currentVersion: string
  channel: UpdatePolicy['channel']
}

export interface ApplyResult {
  ok: boolean
  version: string
  /** true when a failure occurred AFTER the swap and the backup was restored. */
  rolledBack: boolean
  detail: string
  error?: string
}

export interface CompanionUpdaterOptions {
  /** The running binary's version (`major.minor.patch`). */
  currentVersion: string
  /** The enterprise opt-out/pin/channel policy (fail-closed resolved). */
  policy: UpdatePolicy
  /** The trusted manifest-signing key ids — anything else is refused. */
  trustedKeyIds: readonly string[]
  /** The Ed25519 verification port (see `ed25519UpdateVerifyPort`). */
  verify: UpdateVerifyPort
  /** The channel transport: fetch the signed manifest text. */
  fetchEnvelope(): Promise<string>
  /** The channel transport: fetch the binary payload. */
  fetchPayload(): Promise<Uint8Array>
  /** The running binary (the swap target). */
  binaryPath: string
  /** The 0600 state file (quarantine + last application memory). */
  statePath: string
  /** The post-restart probe — false (or a throw) rolls the update back. */
  healthCheck(): Promise<boolean>
  /** The restart handoff: stop, exec the binary, come back. */
  restart(): Promise<void>
  now?: () => number
  log?: (line: string) => void
}

export interface CompanionUpdater {
  /** Decide (stage download) without fetching the payload. */
  check(): Promise<CompanionUpdateDecision>
  /** The full cycle: decide → fetch → verify → swap → restart → health → rollback. */
  apply(): Promise<ApplyResult>
  /** The `update.status` payload. */
  status(): Promise<UpdateStatus>
}

/**
 * The real Ed25519 verification port over node:crypto: one verify call
 * per keyId (the WebCrypto-shaped one-shot API — `null` digest picks the
 * key's own algorithm). An unknown key id or a malformed signature is a
 * `false`, never a throw — the decision table wants a boolean.
 */
export function ed25519UpdateVerifyPort(keys: Record<string, string>): UpdateVerifyPort {
  const parsed = new Map<string, ReturnType<typeof createPublicKey>>()
  for (const [id, pem] of Object.entries(keys)) {
    try {
      parsed.set(id, createPublicKey({ key: pem, format: 'pem' }))
    } catch {
      // A malformed configured key simply never verifies.
    }
  }
  return async (bytes, signature, keyId) => {
    const key = parsed.get(keyId)
    if (key === undefined) return false
    try {
      return cryptoVerify(null, bytes, key, Buffer.from(signature, 'base64'))
    } catch {
      return false
    }
  }
}

function readState(statePath: string): UpdateState {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<UpdateState>
    return {
      lastCheckAt: typeof raw.lastCheckAt === 'string' ? raw.lastCheckAt : null,
      appliedVersion: typeof raw.appliedVersion === 'string' ? raw.appliedVersion : null,
      previousVersion: typeof raw.previousVersion === 'string' ? raw.previousVersion : null,
      quarantined: Array.isArray(raw.quarantined)
        ? raw.quarantined.filter((q): q is string => typeof q === 'string')
        : [],
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    }
  } catch {
    return { ...EMPTY_STATE, quarantined: [] }
  }
}

function writeState(statePath: string, state: UpdateState): void {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
}

function restoreBackup(binaryPath: string, log?: (line: string) => void): boolean {
  const backup = binaryPath + '.previous'
  if (!fs.existsSync(backup)) return false
  fs.renameSync(backup, binaryPath)
  log?.('companion: rolled the binary back from ' + backup)
  return true
}

/**
 * Create the updater. All transports are injected; the daemon mounts one
 * per channel config, the suite mounts doubles. `now` defaults to the
 * wall clock (the state file wants ISO timestamps).
 */
export function createCompanionUpdater(opts: CompanionUpdaterOptions): CompanionUpdater {
  const now = opts.now ?? (() => Date.now())
  const log = opts.log
  const policy = opts.policy ?? resolveUpdatePolicy(null)
  const currentVersion = parseUpdateSemVer(opts.currentVersion)
  if (currentVersion === null) {
    throw new Error('updater: currentVersion must be a strict semver, got ' + opts.currentVersion)
  }
  const backupPath = opts.binaryPath + '.previous'
  const stagedPath = opts.binaryPath + '.staged'

  const baseInput = () => ({
    policy,
    currentVersion,
    verify: opts.verify,
    downloadSha256: null,
    downloadSizeBytes: null,
    quarantined: readState(opts.statePath).quarantined,
    trustedKeyIds: opts.trustedKeyIds,
    now: now(),
  })

  const recordCheck = (decision: CompanionUpdateDecision): CompanionUpdateDecision => {
    const state = readState(opts.statePath)
    state.lastCheckAt = new Date(now()).toISOString()
    const bad =
      decision.action === 'reject'
        ? decision.reason + ' — ' + decision.detail
        : decision.action === 'skip'
          ? decision.reason + ' — ' + decision.detail
          : null
    state.lastError = bad
    writeState(opts.statePath, state)
    return decision
  }

  const fail = (error: string, rolledBack: boolean): ApplyResult => {
    const state = readState(opts.statePath)
    state.lastError = error
    writeState(opts.statePath, state)
    return { ok: false, version: '', rolledBack, detail: '', error }
  }

  return {
    async check(): Promise<CompanionUpdateDecision> {
      // The enterprise opt-out is enforced BEFORE the channel: a disabled
      // policy never fetches, never downloads, never wakes the transport.
      if (policy.disabled) {
        return recordCheck({
          action: 'skip',
          reason: 'policy-disabled',
          detail: 'updates are disabled by policy',
        })
      }
      let envelopeText: string
      try {
        envelopeText = await opts.fetchEnvelope()
      } catch (err: unknown) {
        return recordCheck({
          action: 'reject',
          reason: 'invalid-envelope',
          detail: 'channel unreachable: ' + getErrorMessage(err),
        })
      }
      let decision: CompanionUpdateDecision
      try {
        decision = await planCompanionUpdate({ ...baseInput(), envelopeText })
      } catch (err: unknown) {
        decision = {
          action: 'reject',
          reason: 'invalid-envelope',
          detail: getErrorMessage(err),
        }
      }
      return recordCheck(decision)
    },

    async status(): Promise<UpdateStatus> {
      return {
        ...readState(opts.statePath),
        currentVersion: opts.currentVersion,
        channel: policy.channel,
      }
    },

    async apply(): Promise<ApplyResult> {
      if (policy.disabled) {
        return fail('updates are disabled by policy', false)
      }
      let envelopeText: string
      try {
        envelopeText = await opts.fetchEnvelope()
      } catch (err: unknown) {
        return fail('channel unreachable: ' + getErrorMessage(err), false)
      }
      let decision: CompanionUpdateDecision
      try {
        decision = await planCompanionUpdate({ ...baseInput(), envelopeText })
      } catch (err: unknown) {
        return fail(getErrorMessage(err), false)
      }
      if (decision.action !== 'install' || decision.stage !== 'download') {
        const detail =
          decision.action === 'install'
            ? decision.detail
            : decision.reason + ' — ' + decision.detail
        return fail(detail, false)
      }
      const manifestVersion = decision.version
      const versionText = formatUpdateSemVer(manifestVersion)
      let payload: Uint8Array
      try {
        payload = await opts.fetchPayload()
      } catch (err: unknown) {
        return fail('payload fetch failed: ' + getErrorMessage(err), false)
      }
      const digest = createHash('sha256').update(payload).digest('hex')
      let swapDecision: CompanionUpdateDecision
      try {
        swapDecision = await planCompanionUpdate({
          ...baseInput(),
          envelopeText,
          downloadSha256: digest,
          downloadSizeBytes: payload.byteLength,
        })
      } catch (err: unknown) {
        return fail(getErrorMessage(err), false)
      }
      if (swapDecision.action !== 'install' || swapDecision.stage !== 'swap') {
        const detail =
          swapDecision.action === 'install'
            ? swapDecision.detail
            : swapDecision.reason + ' — ' + swapDecision.detail
        return fail(detail, false)
      }
      // --- swap + restart handoff + health check + automatic rollback ---
      try {
        fs.writeFileSync(stagedPath, payload, { mode: 0o755 })
        fs.copyFileSync(opts.binaryPath, backupPath)
        fs.renameSync(stagedPath, opts.binaryPath)
        log?.('companion: swapped ' + versionText + ' in, restarting')
        await opts.restart()
        let healthy: boolean
        try {
          healthy = await opts.healthCheck()
        } catch (err: unknown) {
          healthy = false
          log?.('companion: health check threw: ' + getErrorMessage(err))
        }
        const rollback = planUpdateRollback({
          previousVersion: currentVersion,
          appliedVersion: manifestVersion,
          healthCheckPassed: healthy,
        })
        if (rollback.action === 'keep') {
          const state = readState(opts.statePath)
          state.appliedVersion = versionText
          state.previousVersion = formatUpdateSemVer(currentVersion)
          state.lastCheckAt = new Date(now()).toISOString()
          state.lastError = null
          writeState(opts.statePath, state)
          return { ok: true, version: versionText, rolledBack: false, detail: rollback.detail }
        }
        // "Failed update rolls back automatically." — restore the backup,
        // hand off again, quarantine the failed version.
        const restored = restoreBackup(opts.binaryPath, log)
        await opts.restart()
        const state = readState(opts.statePath)
        state.lastCheckAt = new Date(now()).toISOString()
        if (!state.quarantined.includes(versionText)) state.quarantined.push(versionText)
        state.appliedVersion = null
        state.previousVersion = null
        writeState(opts.statePath, state)
        if (rollback.action === 'rollback' && !restored) {
          return fail(
            rollback.detail +
              ' — but no backup existed; the host must reinstall ' +
              formatUpdateSemVer(currentVersion),
            false
          )
        }
        return {
          ok: false,
          version: versionText,
          rolledBack: rollback.action === 'rollback',
          detail: rollback.detail,
          error: rollback.detail,
        }
      } catch (err: unknown) {
        // Any error past the backup is a failed update: roll back.
        const restored = restoreBackup(opts.binaryPath, log)
        const state = readState(opts.statePath)
        if (!state.quarantined.includes(versionText)) state.quarantined.push(versionText)
        state.appliedVersion = null
        state.previousVersion = null
        state.lastCheckAt = new Date(now()).toISOString()
        writeState(opts.statePath, state)
        try {
          await opts.restart()
        } catch {
          // The restart of the restored binary is best-effort; the failure
          // is already recorded and reported.
        }
        return fail(getErrorMessage(err) + (restored ? ' (rolled back)' : ''), restored)
      }
    },
  }
}
