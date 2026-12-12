/**
 * keychain-manager — the M86 keychain manager model (pure client half).
 *
 * M86 (milestones/M86.md): "UI for add/remove/test with masked inputs" +
 * "Audit entries on access" + "Rotation reminders." This module is the
 * options-page transform (the command-attach.ts pattern): the
 * secret.list answer → the masked rows with rotation states, the
 * add/test/remove action plans (the remove rides core's removal plan —
 * the caller names its dependents or the companion refuses), and the
 * masked-input discipline (`maskSecret` — the value is never rendered,
 * not even truncated). The DOM layers never shape these decisions.
 */
import {
  maskSecret,
  parseSecretRef,
  planRotationReminder,
  planSecretRemoval,
  type RotationPlan,
} from '@vexel/core'
import type { KeychainPort } from '../policy/keychain-port.ts'

// ---------------------------------------------------------------------------
// The masked rows — "UI … with masked inputs"
// ---------------------------------------------------------------------------

export interface SecretRow {
  /** The reference — the ONLY identity the UI ever shows. */
  readonly ref: string
  /** The masked placeholder the input renders (never the value). */
  readonly masked: string
  /** The last-set timestamp the companion reported. */
  readonly lastSet: string
  /** The rotation decision for this row. */
  readonly rotation: RotationPlan
}

/** One list answer's row shape (the M86 secret.list response). */
export interface SecretListRow {
  ref?: string
  lastSet?: string
}

/**
 * The list answer → the masked rows. Rows with malformed references are
 * dropped (the companion validated them; a hostile answer renders
 * nothing rather than something). The mask is a constant — the value
 * does not exist client-side.
 */
export function renderSecretRows(rows: readonly SecretListRow[], now: string): SecretRow[] {
  const out: SecretRow[] = []
  for (const row of rows) {
    if (row.ref === undefined || !parseSecretRef(row.ref).ok) continue
    const lastSet = row.lastSet ?? ''
    out.push({
      ref: row.ref,
      masked: maskSecret(),
      lastSet,
      rotation:
        lastSet === ''
          ? { action: 'remind', reason: 'the last rotation is unknown — set or rotate the secret' }
          : planRotationReminder({ lastRotatedAt: lastSet, now }),
    })
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
}

// ---------------------------------------------------------------------------
// The action plans — add / test / remove
// ---------------------------------------------------------------------------

export interface KeychainActionPlan {
  readonly ok: boolean
  /** The port call this plan carries (set ONLY here — never in text). */
  readonly request?: { ref: string; value?: string; dependents?: string[] }
  readonly display?: string
  readonly reason?: string
}

/**
 * The add plan: the reference must parse; the value rides the returned
 * request (the port sends it over the paired transport) but appears in
 * NO display string — the UI renders the mask.
 */
export function planSecretAdd(ref: string, value: string): KeychainActionPlan {
  const parsed = parseSecretRef(ref)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  if (value === '') return { ok: false, reason: 'the secret value is empty' }
  return {
    ok: true,
    request: { ref: parsed.ref.service + '/' + parsed.ref.account, value },
    display: parsed.ref.service + '/' + parsed.ref.account,
  }
}

/** The test plan (the reachability probe; the value never moves). */
export function planSecretTest(ref: string): KeychainActionPlan {
  const parsed = parseSecretRef(ref)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  return {
    ok: true,
    request: { ref: parsed.ref.service + '/' + parsed.ref.account },
    display: parsed.ref.service + '/' + parsed.ref.account,
  }
}

/**
 * The remove plan: core's removal plan refuses an unknown-blast-radius
 * delete — the caller names the features that read this secret and the
 * answer carries the revoke list the UI applies.
 */
export function planSecretRemove(ref: string, dependents: readonly string[]): KeychainActionPlan {
  const parsed = parseSecretRef(ref)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  const full = 'secret://' + parsed.ref.service + '/' + parsed.ref.account
  const plan = planSecretRemoval(full, dependents)
  if (!plan.ok) return { ok: false, reason: plan.reason ?? 'the removal plan refused' }
  return {
    ok: true,
    request: {
      ref: parsed.ref.service + '/' + parsed.ref.account,
      dependents: [...(plan.revoke ?? [])],
    },
    display: parsed.ref.service + '/' + parsed.ref.account,
  }
}

// ---------------------------------------------------------------------------
// The manager — the port-bound facade the options page renders
// ---------------------------------------------------------------------------

export interface KeychainManager {
  /** The masked rows + the backend id (for the doctor line). */
  refresh(now?: string): Promise<{ rows: SecretRow[]; backend?: string }>
  add(ref: string, value: string): Promise<KeychainActionPlan>
  test(ref: string): Promise<KeychainActionPlan>
  remove(ref: string, dependents: readonly string[]): Promise<KeychainActionPlan>
}

/** Bind the manager to the port (the options page's dependency seam). */
export function createKeychainManager(port: KeychainPort): KeychainManager {
  return {
    async refresh(now) {
      const answer = await port.list()
      const stamp = now ?? new Date().toISOString()
      return { rows: renderSecretRows(answer.refs, stamp), backend: answer.backend }
    },
    async add(ref, value) {
      const plan = planSecretAdd(ref, value)
      if (!plan.ok || plan.request === undefined) {
        return plan
      }
      const answer = await port.set({ ref: plan.request.ref, value: plan.request.value ?? '' })
      return answer.ok
        ? { ok: true, request: { ref: plan.request.ref }, display: plan.display }
        : { ok: false, reason: 'the companion refused the set' }
    },
    async test(ref) {
      const plan = planSecretTest(ref)
      if (!plan.ok || plan.request === undefined) return plan
      const answer = await port.test(plan.request.ref)
      return {
        ok: true,
        display: plan.display + (answer.reachable ? ' — reachable' : ' — not reachable'),
        request: { ref: plan.request.ref },
      }
    },
    async remove(ref, dependents) {
      const plan = planSecretRemove(ref, dependents)
      if (!plan.ok || plan.request === undefined) return plan
      const answer = await port.remove({
        ref: plan.request.ref,
        dependents: plan.request.dependents ?? [],
      })
      return answer.ok
        ? {
            ok: true,
            request: { ref: plan.request.ref },
            display:
              'removed ' +
              plan.display +
              (answer.revoked !== undefined && answer.revoked.length > 0
                ? ' — revoke ' + answer.revoked.join(', ')
                : ''),
          }
        : { ok: false, reason: 'the companion refused the removal' }
    },
  }
}
