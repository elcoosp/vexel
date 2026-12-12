/**
 * M74 (milestones/M74.md) — the persisted capability policy store.
 *
 * "Policy storage and revocation UI; companion enforces regardless of
 * extension claims." The daemon keeps one store per state dir
 * (`policy.json`, 0600 — the trust.json discipline): `always` grants and
 * the managed lock persist; `session` grants live for the daemon process;
 * `once` grants are consumed by the first matching execution. A corrupted
 * ledger answers default-deny and flags `corrupt` — it never defaults to
 * allow. Every decision (grant, consume, revoke) rides the daemon event
 * broker as `policy.changed` ("Audit events emitted for each decision")
 * and feeds the M75 audit log.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  matchGrant,
  parsePolicyLedger,
  serializePolicyLedger,
  type CapabilityGrant,
  type GrantDuration,
  type GrantRequest,
  type GrantScope,
} from '@vexel/core'
import type { CompanionEventBroker } from './events.ts'

export interface PolicyDecision {
  ok: boolean
  /** The covering grant when the decision allows the request. */
  grant?: CapabilityGrant
  /** Why the request was denied (locked = the managed-policy lock). */
  reason?: 'locked' | 'no-grant'
}

export interface PolicyGrantInput {
  cap: string
  wsId: string
  scope: GrantScope
  duration: GrantDuration
  note?: string
}

export interface PolicyRevokeSelector {
  id?: string
  wsId?: string
  cap?: string
}

export interface PolicyStore {
  /** The enforcement verdict for one request (consumes once-grants). */
  evaluate(req: GrantRequest): PolicyDecision
  /** Record a prompt decision (throws with code E_LOCKED under the lock). */
  grant(input: PolicyGrantInput): CapabilityGrant
  /** Revoke matching grants; effective immediately. Returns the count. */
  revoke(selector: PolicyRevokeSelector): number
  /** Every live grant (always + session + unconsumed once). */
  list(): CapabilityGrant[]
  managedLock(): boolean
  setManagedLock(on: boolean): void
  /** True when the persisted ledger failed to parse (fail-closed). */
  readonly corrupt: boolean
}

export interface PolicyStoreOptions {
  /** Persist `always` grants + the lock to this file; null = memory only. */
  file?: string | null
}

let grantSeq = 0
function newGrantId(): string {
  grantSeq += 1
  return 'g-' + Date.now().toString(36) + '-' + grantSeq.toString(36)
}

export function createPolicyStore(
  opts: PolicyStoreOptions | string | null = {},
  events?: CompanionEventBroker
): PolicyStore {
  const resolved: PolicyStoreOptions =
    typeof opts === 'string' || opts === null ? { file: opts } : opts
  const file = resolved.file === undefined ? null : resolved.file

  let corrupt = false
  let managed = false
  // `always` grants (persisted) + the in-memory session/once layer.
  let persisted: CapabilityGrant[] = []
  let sessionGrants: CapabilityGrant[] = []

  const emit = (action: string, grant: CapabilityGrant): void => {
    events?.emit('policy.changed', {
      action,
      grantId: grant.id,
      cap: grant.cap,
      wsId: grant.wsId,
      duration: grant.duration,
    })
  }

  if (file !== null) {
    try {
      const ledger = parsePolicyLedger(fs.readFileSync(file, 'utf8'))
      persisted = ledger.grants
      managed = ledger.lock.managed
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        // A corrupted or unsupported policy stays deny-all and is flagged —
        // the daemon logs it; the next explicit decision rewrites the file.
        corrupt = true
        persisted = []
        managed = false
      }
    }
  }

  const persist = (): void => {
    if (file === null) return
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(dir, '.policy.json.tmp')
    fs.writeFileSync(tmp, serializePolicyLedger(persisted, { managed }), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }

  const grants = (): CapabilityGrant[] => [...persisted, ...sessionGrants]

  return {
    evaluate(req: GrantRequest): PolicyDecision {
      if (managed) return { ok: false, reason: 'locked' }
      const grant = matchGrant(grants(), req)
      if (!grant) return { ok: false, reason: 'no-grant' }
      if (grant.duration === 'once') {
        // The first matching execution consumes the grant (M74 semantics).
        sessionGrants = sessionGrants.filter((g) => g.id !== grant.id)
        emit('consume', grant)
      }
      return { ok: true, grant }
    },
    grant(input: PolicyGrantInput): CapabilityGrant {
      if (managed) {
        const err = new Error('E_LOCKED — the managed-policy lock refuses new capability grants')
        ;(err as unknown as { code: string }).code = 'E_LOCKED'
        throw err
      }
      const grant: CapabilityGrant = {
        id: newGrantId(),
        wsId: input.wsId,
        cap: input.cap,
        scope: input.scope,
        duration: input.duration,
        createdAt: new Date().toISOString(),
        ...(input.note !== undefined && input.note !== '' ? { note: input.note } : {}),
      }
      if (input.duration === 'always') {
        persisted = [...persisted, grant]
        persist()
      } else {
        // once/session grants are memory-only by design: they never
        // outlive the daemon process that accepted the prompt.
        sessionGrants = [...sessionGrants, grant]
      }
      corrupt = false
      emit('grant', grant)
      return grant
    },
    revoke(selector: PolicyRevokeSelector): number {
      const matches = (g: CapabilityGrant): boolean =>
        (selector.id === undefined || g.id === selector.id) &&
        (selector.wsId === undefined || g.wsId === selector.wsId) &&
        (selector.cap === undefined || g.cap === selector.cap)
      const removed = [...persisted.filter(matches), ...sessionGrants.filter(matches)]
      if (removed.length === 0) return 0
      persisted = persisted.filter((g) => !matches(g))
      sessionGrants = sessionGrants.filter((g) => !matches(g))
      persist()
      for (const g of removed) emit('revoke', g)
      return removed.length
    },
    list(): CapabilityGrant[] {
      return grants().map((g) => ({ ...g, scope: { ...g.scope } }))
    },
    managedLock(): boolean {
      return managed
    },
    setManagedLock(on: boolean): void {
      managed = on
      if (on) {
        // The lock revokes every live grant: a managed policy answers for
        // the machine, prompts have nothing to remember.
        const removed = grants()
        persisted = []
        sessionGrants = []
        persist()
        for (const g of removed) emit('revoke', g)
      } else {
        persist()
      }
    },
    get corrupt(): boolean {
      return corrupt
    },
  }
}
