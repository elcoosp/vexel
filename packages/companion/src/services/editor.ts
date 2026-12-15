/**
 * M163 (milestones/M163.md) — the editor-bridge service host seam.
 *
 * "Apply-from-browser through the companion with confirmation in editor."
 * / "Extension with commands for attach selection/file/diagnostics/diff."
 *
 * The IDE side of the editor bridge: the four attach commands ride the
 * EXISTING M146 automation queue (core planIdeAttach plans them onto
 * automation.attach / automation.insert — one executor, one rate limit,
 * no second page path), and the apply-from-browser round trip is a
 * pending-request ledger the editor polls (`ide.apply.pending` /
 * `ide.apply.claim`), confirms in-editor (`ide.apply.confirm` — the ack
 * gate is core confirmIdeApply: id + fingerprint, or the editor.autoApply
 * setting) and settles (`ide.apply.resolve`). A request nobody claims
 * within EDITOR_BRIDGE_LIMITS.applyAckTtlMs is dropped by the sweep —
 * the write never happens without its ack.
 *
 * The actual write execution after a confirmed request is the caller's
 * seam: the apply flow routes the confirmed files through the M17
 * pipeline (fs.write / fs.writeConfirm) exactly like a browser-side
 * apply, then records the outcome here.
 */
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'
import {
  EDITOR_BRIDGE_LIMITS,
  confirmIdeApply,
  planIdeApplyRequest,
  planIdeAttach,
  planWorkspaceSync,
  resolveIdeSessionTarget,
  type IdeApplyFile,
  type IdeApplyRequest,
  type WorkspaceSyncRow,
} from '@vexel/core'
import { type AutomationOutcome, type AutomationService } from './automation.ts'

/** One editor-side apply ledger entry. */
interface IdeApplyEntry {
  request: IdeApplyRequest
  /** Set by claimApply; a claimed request left the pending view. */
  claimedAt: number | null
  /** Set by confirmApply; the write may execute only after this. */
  confirmedWith: 'editor-confirm' | 'auto-apply-setting' | null
  outcome: AutomationOutcome | null
}

export interface EditorService {
  /**
   * Submit one attach command through the automation queue; `target`
   * (M164) names the editor session (the VS Code family or a JetBrains
   * IDE — one wire surface, validated fail-closed).
   */
  attach(input: {
    command: string
    params: unknown
    target?: string
    actor: string
    now: number
  }): Promise<AutomationOutcome>
  /** Create an apply request from the browser-side plan. */
  createApply(input: {
    workspaceRoot: string
    workspaceTrusted: boolean
    files: readonly IdeApplyFile[]
    summary?: string
    now: number
  }): IdeApplyRequest
  /** The pending (unclaimed, unexpired) apply requests. */
  pendingApply(now: number): IdeApplyRequest[]
  /** Claim one pending request (id or the oldest); it leaves the queue. */
  claimApply(input: { id?: string; now: number }): IdeApplyRequest | null
  /** The editor-side ack gate ("No apply without editor-side acknowledgment"). */
  confirmApply(input: {
    id: string
    ackId?: string
    ackFingerprint?: string
    autoApply: boolean
    now: number
  }): { request: IdeApplyRequest; ack: 'editor-confirm' | 'auto-apply-setting' }
  /** Settle a confirmed request after the write executed. */
  resolveApply(input: { id: string; outcome: AutomationOutcome }): boolean
  /** Map editor folders onto the M16 workspace registry. */
  syncWorkspaces(input: {
    editorFolders: readonly string[]
    workspaces: readonly WorkspaceSyncRow[]
  }): ReturnType<typeof planWorkspaceSync>
  /** Diagnostics: the live entry count. */
  applyCount(): number
}

export interface EditorServiceOptions {
  maxPending?: number
}

export function createEditorService(
  automation: AutomationService,
  opts: EditorServiceOptions = {}
): EditorService {
  const maxPending = opts.maxPending ?? EDITOR_BRIDGE_LIMITS.maxApplyFiles
  const ledger = new Map<string, IdeApplyEntry>()

  const sweep = (now: number): number => {
    let dropped = 0
    for (const [id, entry] of ledger) {
      if (entry.outcome !== null) continue
      if (entry.request.expiresAt <= now) {
        ledger.delete(id)
        dropped++
      }
    }
    return dropped
  }

  const find = (id: string): IdeApplyEntry => {
    const entry = ledger.get(id)
    if (entry === undefined) {
      throw new BridgeError('E_NOT_FOUND', 404, 'unknown editor apply request: ' + id)
    }
    return entry
  }

  return {
    async attach({ command, params, target, actor, now }) {
      // M164: an editor session MAY name its target — the vocabulary
      // unions the VS Code family and the JetBrains IDEs over the same
      // wire methods ("Plugin using the companion protocol"); an
      // unknown target refuses before anything is planned.
      if (target !== undefined) {
        const session = resolveIdeSessionTarget(target)
        if (!session.ok) throw new BridgeError('E_INVALID', 400, session.reason)
      }
      // The thin-client plan: the four commands land on the M146 wire
      // methods; the automation service runs the send guardrail, the
      // param grammar, the rate limit and the executor queue.
      const plan = planIdeAttach(command, params)
      if (!plan.ok) throw new BridgeError('E_INVALID', 400, plan.reason)
      return await automation.submit({
        method: plan.wire.method,
        params: plan.wire.params,
        actor,
        now,
      })
    },

    createApply(input) {
      const planned = planIdeApplyRequest(input, input.now)
      if (!planned.ok) throw new BridgeError('E_INVALID', 400, planned.reason)
      if (ledger.size >= maxPending) {
        throw new BridgeError('E_TOO_LARGE', 503, 'editor apply ledger full — retry shortly')
      }
      const entry: IdeApplyEntry = {
        request: planned.request,
        claimedAt: null,
        confirmedWith: null,
        outcome: null,
      }
      ledger.set(planned.request.id, entry)
      return planned.request
    },

    pendingApply(now) {
      sweep(now)
      const pending: IdeApplyRequest[] = []
      for (const entry of ledger.values()) {
        if (entry.claimedAt === null && entry.confirmedWith === null && entry.outcome === null) {
          pending.push(entry.request)
        }
      }
      return pending
    },

    claimApply({ id, now }) {
      sweep(now)
      let found: string | null = null
      for (const [entryId, entry] of ledger) {
        if (
          (id !== undefined
            ? entryId === id
            : entry.claimedAt === null && entry.outcome === null) &&
          entry.confirmedWith === null
        ) {
          found = entryId
          break
        }
      }
      if (found === null) return null
      const entry = ledger.get(found)
      if (entry === undefined) return null
      // The claim removes the request from the pending view (exactly one
      // editor session claims it); the entry stays until resolveApply
      // settles it (the write is executing).
      entry.claimedAt = now
      return entry.request
    },

    confirmApply({ id, ackId, ackFingerprint, autoApply, now }) {
      const entry = find(id)
      const verdict = confirmIdeApply({
        request: entry.request,
        ...(ackId !== undefined ? { ackId } : {}),
        ...(ackFingerprint !== undefined ? { ackFingerprint } : {}),
        autoApply,
        now,
      })
      if (!verdict.ok) {
        throw new BridgeError('E_DENIED', 403, verdict.reason + ' — the apply was not acknowledged')
      }
      entry.confirmedWith = verdict.ack
      return { request: entry.request, ack: verdict.ack }
    },

    resolveApply({ id, outcome }) {
      const entry = ledger.get(id)
      if (entry === undefined) return false
      entry.outcome = outcome
      return true
    },

    syncWorkspaces(input) {
      const plan = planWorkspaceSync(input)
      if (!plan.ok) throw new BridgeError('E_INVALID', 400, plan.reason)
      return plan
    },

    applyCount() {
      return ledger.size
    },
  }
}
