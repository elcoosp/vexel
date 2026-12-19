/**
 * policy/companion-port — the real PolicyPort over Native Messaging.
 *
 * M74 (milestones/M74.md): "Policy storage and revocation UI" — the
 * options-page surface talks to the companion's
 * capability.{list,check,grant,revoke} wire methods over
 * `chrome.runtime.connectNative('vexel_companion')` with the M65 client
 * session (protocol/companion.ts). Chrome frames Native Messaging traffic
 * itself, so the transport maps port messages to M65 frames for the
 * session's FrameDecoder and hands session frames to the port as JSON.
 */
import { createCompanionSession, encodeFrame, type CompanionTransport } from '@vexel/protocol'
import type { CapabilityGrant, GrantDuration, GrantPrompt } from '@vexel/core'
import type { AuditEntry } from '@vexel/core'
import type { PolicyCheckInput } from './prompt-model.ts'
import type { PolicyPort } from './policy-surface.ts'
import type { AuditPort } from '../audit/audit-surface.ts'
import type { CheckpointTimelineOptions } from '../features/checkpoint-timeline-surface.ts'
import type {
  CheckpointListAnswer,
  CheckpointRestoreAnswer,
} from '../features/checkpoint-timeline.ts'

interface NativePortLike {
  postMessage(message: unknown): void
  onMessage: {
    addListener(cb: (message: unknown) => void): void
    removeListener(cb: (message: unknown) => void): void
  }
  onDisconnect: {
    addListener(cb: () => void): void
    removeListener(cb: () => void): void
  }
  disconnect(): void
}

/** Bind the port to the live companion session (throws outside MV3). */
export function companionPolicyPort(): PolicyPort {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the capability policy surface requires the native messaging host')
  }
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const transport: CompanionTransport = {
    send(bytes) {
      // Chrome adds the Native-Messaging length prefix; the payload is the
      // raw envelope JSON.
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb) {
      const onMessage = (message: unknown): void => {
        // The M65 client session feeds a FrameDecoder — frame the raw JSON.
        cb(encodeFrame(encoder.encode(JSON.stringify(message))))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }

  const { session } = createCompanionSession(transport, { caps: ['policy'] })

  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    const answer = await session.request(method, params)
    if (!answer.ok) throw answer.error
    return answer.value
  }

  return {
    async listGrants() {
      const value = (await call('capability.list')) as {
        grants?: CapabilityGrant[]
        managedLock?: boolean
      }
      return { grants: value.grants ?? [], managedLock: value.managedLock === true }
    },
    async check(input?: PolicyCheckInput) {
      const value = (await call('capability.check', input ?? {})) as {
        decision?: 'granted' | 'prompt' | 'locked'
        prompt?: GrantPrompt
      }
      return {
        decision: value.decision ?? 'prompt',
        ...(value.prompt !== undefined ? { prompt: value.prompt } : {}),
      }
    },
    async grant(input: {
      cap: string
      wsId: string
      scope:
        | { kind: 'workspace' }
        | { kind: 'directory'; dir: string }
        | { kind: 'command'; pattern: string }
      duration: GrantDuration
    }) {
      const value = (await call('capability.grant', input)) as { grant?: CapabilityGrant }
      if (value.grant === undefined) throw new Error('the companion answered without a grant')
      return { grant: value.grant }
    },
    async revoke(id: string) {
      const value = (await call('capability.revoke', { id })) as { revoked?: number }
      return { revoked: value.revoked ?? 0 }
    },
  }
}

/**
 * The real AuditPort over the same Native-Messaging session shape (M75:
 * "Timeline viewer in options" over audit.{tail,export,verify,retention}).
 */
export function companionAuditPort(): AuditPort {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the audit surface requires the native messaging host')
  }
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const transport: CompanionTransport = {
    send(bytes) {
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb) {
      const onMessage = (message: unknown): void => {
        cb(encodeFrame(encoder.encode(JSON.stringify(message))))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }

  const { session } = createCompanionSession(transport, { caps: ['policy'] })

  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    const answer = await session.request(method, params)
    if (!answer.ok) throw answer.error
    return answer.value
  }

  return {
    async tail(query) {
      const value = (await call('audit.tail', query)) as {
        entries?: AuditEntry[]
        total?: number
      }
      return { entries: value.entries ?? [], total: value.total ?? 0 }
    },
    async exportJsonl(query) {
      const value = (await call('audit.export', query ?? {})) as {
        jsonl?: string
        count?: number
      }
      return { jsonl: value.jsonl ?? '', count: value.count ?? 0 }
    },
    async verify() {
      return (await call('audit.verify')) as { ok: boolean; brokenAt?: number; reason?: string }
    },
    async retention() {
      return (await call('audit.retention')) as { maxEntries?: number; maxAgeDays?: number }
    },
  }
}

/**
 * The real checkpoint port over the same Native-Messaging session shape
 * (M184 workspace "checkpoints" view riding the M81 wire methods
 * checkpoint.{list,restore,snapshot,prune}).
 */
export function companionCheckpointPort(): CheckpointTimelineOptions {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the checkpoint surface requires the native messaging host')
  }
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const transport: CompanionTransport = {
    send(bytes) {
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb) {
      const onMessage = (message: unknown): void => {
        cb(encodeFrame(encoder.encode(JSON.stringify(message))))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }

  const { session } = createCompanionSession(transport, { caps: ['policy'] })

  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    const answer = await session.request(method, params)
    if (!answer.ok) throw answer.error
    return answer.value
  }

  return {
    async fetchList() {
      const value = (await call('checkpoint.list')) as CheckpointListAnswer['value']
      return { ok: true, ...(value !== undefined ? { value } : {}) } as CheckpointListAnswer
    },
    async restore(id, paths) {
      const value = (await call('checkpoint.restore', {
        id,
        ...(paths !== null ? { paths } : {}),
        dryRun: true,
      })) as CheckpointRestoreAnswer['value']
      return { ok: true, ...(value !== undefined ? { value } : {}) } as CheckpointRestoreAnswer
    },
    async snapshot() {
      const value = (await call('checkpoint.snapshot')) as { ok?: boolean }
      return { ok: value.ok !== false }
    },
    async prune() {
      const value = (await call('checkpoint.prune')) as { ok?: boolean }
      return { ok: value.ok !== false }
    },
  }
}

/**
 * The workspace tasks file (TODO.md by default, M85: "`TODO.md` … now")
 * through the real `fs.read` wire method. Answers null when the companion
 * is missing or the file does not exist yet (the honest empty state).
 */
export async function companionWorkspaceTasksFile(relPath?: string): Promise<string | null> {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') return null
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const transport: CompanionTransport = {
    send(bytes) {
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb) {
      const onMessage = (message: unknown): void => {
        cb(encodeFrame(encoder.encode(JSON.stringify(message))))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }

  const { session } = createCompanionSession(transport, { caps: ['fs.read'] })

  try {
    const ready = await session.ready
    if (!ready.ok) return null
    const answer = await session.request('fs.read', {
      relPath: relPath ?? 'TODO.md',
    })
    if (!answer.ok) return null
    const value = answer.value as { content?: string; error?: string }
    if (typeof value.content !== 'string' || value.error) return null
    return value.content
  } catch {
    return null
  } finally {
    session.close()
  }
}
