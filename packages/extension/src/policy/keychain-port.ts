/**
 * policy/keychain-port — the real KeychainPort over Native Messaging.
 *
 * M86 (milestones/M86.md): "Store tokens (GitHub, registries, providers)
 * in the OS keychain via the companion and expose only references to the
 * extension" + "UI for add/remove/test with masked inputs." This port is
 * the options-page seam for the secret.{set,delete,list,test} wire
 * methods (the same companionNativeSession discipline as the M74 policy
 * port and the M75 audit port). The value rides ONLY set(), through the
 * paired Native-Messaging transport; every answer carries references —
 * the port cannot return a value because the companion never sends one.
 */
import { createCompanionSession, encodeFrame, type CompanionTransport } from '@vexel/protocol'

/** The `secrets` capability this surface negotiates (M86). */
export const KEYCHAIN_CAPS = ['secrets'] as const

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

export interface KeychainPort {
  list(): Promise<{
    refs: Array<{ ref: string; lastSet: string }>
    backend?: string
  }>
  test(ref: string): Promise<{ reachable: boolean; backend?: string }>
  set(input: { ref: string; value: string }): Promise<{
    ok: boolean
    ref?: string
    rotation?: string
  }>
  remove(input: {
    ref: string
    dependents?: string[]
  }): Promise<{ ok: boolean; revoked?: string[] }>
}

/** Bind the port to the live companion session (throws outside MV3). */
export function companionKeychainPort(): KeychainPort {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the keychain surface requires the native messaging host')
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

  const { session } = createCompanionSession(transport, { caps: [...KEYCHAIN_CAPS] })

  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    const answer = await session.request(method, params)
    if (!answer.ok) throw answer.error
    return answer.value
  }

  return {
    async list() {
      const value = (await call('secret.list')) as {
        refs?: Array<{ ref: string; lastSet: string }>
        backend?: string
      }
      return {
        refs: value.refs ?? [],
        ...(value.backend !== undefined ? { backend: value.backend } : {}),
      }
    },
    async test(ref) {
      const value = (await call('secret.test', { ref })) as {
        reachable?: boolean
        backend?: string
      }
      return {
        reachable: value.reachable === true,
        ...(value.backend !== undefined ? { backend: value.backend } : {}),
      }
    },
    async set(input) {
      const value = (await call('secret.set', input)) as {
        ok?: boolean
        ref?: string
        rotation?: string
      }
      return {
        ok: value.ok === true,
        ...(value.ref !== undefined ? { ref: value.ref } : {}),
        ...(value.rotation !== undefined ? { rotation: value.rotation } : {}),
      }
    },
    async remove(input) {
      // confirm: true is the port's own consent — the surface's armed
      // double-press happened before this call exists.
      const value = (await call('secret.delete', { ...input, confirm: true })) as {
        ok?: boolean
        revoked?: string[]
      }
      return {
        ok: value.ok === true,
        ...(value.revoked !== undefined ? { revoked: value.revoked } : {}),
      }
    },
  }
}
