/**
 * M146 (milestones/M146.md) — the `vexel` automation CLI client.
 *
 * "CLI commands: `vexel attach`, `vexel insert`, `vexel open`,
 * `vexel pack`." — the verbs are planned by core `planAutomationCli`
 * (the pure verb→wire table) and executed over the companion socket with
 * the M65 client session (the `automation` capability). `vexel pack`
 * rides the two-step plan (fs.pack then automation.attach — the executor
 * fetches the bytes itself over fs.read, the automation wire never
 * carries file content). `vexel callers` manages the external-caller
 * consent store (authorize/revoke/list).
 *
 * Exit codes: 0 ok · 2 usage · 3 daemon down · 1 refused/failed.
 */
import net from 'node:net'
import { createCompanionSession, FrameDecoder, type CompanionTransport } from '@vexel/protocol'
import { planAutomationCli, type AutomationCliPlan, type AutomationCliError } from '@vexel/core'
import {
  automationCallersPath,
  planCallerStoreChange,
  readAutomationCallers,
  writeAutomationCallers,
} from './automation-callers.ts'

export interface CliIo {
  log(line: string): void
  error(line: string): void
  socketPath(): string | null
  stateDir(): string
}

/** The M65 frame grammar over a live socket (the daemon test shape). */
function socketTransport(socket: net.Socket): CompanionTransport {
  const decoder = new FrameDecoder()
  return {
    send: (bytes) => socket.write(bytes),
    onData: (cb) => {
      const onChunk = (chunk: Buffer): void => {
        for (const frame of decoder.push(new Uint8Array(Buffer.from(chunk)))) cb(frame)
      }
      socket.on('data', onChunk)
      return () => socket.off('data', onChunk)
    },
    onClose: (cb) => {
      socket.on('close', cb)
      socket.on('error', cb)
      return () => {
        socket.off('close', cb)
        socket.off('error', cb)
      }
    },
    close: () => socket.destroy(),
  }
}

async function withSession<T>(
  socketPath: string,
  caps: ('automation' | 'policy' | 'fs.read')[],
  run: (session: {
    request(
      method: string,
      params?: unknown,
      opts?: { timeoutMs?: number }
    ): Promise<{
      ok: boolean
      value?: unknown
      error?: { message: string }
    }>
  }) => Promise<T>
): Promise<T> {
  const socket = net.createConnection(socketPath)
  const transport = socketTransport(socket)
  const { session } = createCompanionSession(transport, { caps, handshakeTimeoutMs: 10_000 })
  try {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    return await run(session)
  } finally {
    session.close()
  }
}

/** Execute one CLI verb; returns the process exit code. */
export async function runAutomationCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const verb = argv[0] ?? ''
  const args = argv.slice(1)
  const socketPath = io.socketPath()
  if (verb === 'callers') {
    const action = args[0] ?? 'list'
    const storePath = automationCallersPath(io.stateDir())
    if (action === 'list') {
      const state = readAutomationCallers(storePath)
      io.log(JSON.stringify({ ok: true, ...state }))
      return 0
    }
    if (action !== 'authorize' && action !== 'revoke') {
      io.error('usage: vexel callers [authorize <extension-id> | revoke <extension-id> | list]')
      return 2
    }
    const callerId = args[1] ?? ''
    const state = readAutomationCallers(storePath)
    const plan = planCallerStoreChange({
      action: action as 'authorize' | 'revoke',
      callerId,
      state,
    })
    if (!plan.ok) {
      io.error('vexel callers ' + action + ': ' + plan.reason)
      return 1
    }
    writeAutomationCallers(storePath, {
      allowlist: plan.allowlistAfter ?? state.allowlist,
      consented: plan.consented,
    })
    io.log(
      JSON.stringify({
        ok: true,
        action,
        callerId,
        allowlist: plan.allowlistAfter ?? state.allowlist,
        consented: plan.consented,
      })
    )
    return 0
  }

  const plan = planAutomationCli(argv as string[])
  if (!plan.ok) {
    io.error((plan as AutomationCliError).error)
    io.error((plan as AutomationCliError).usage)
    return 2
  }
  const good = plan as AutomationCliPlan
  if (socketPath === null) {
    io.error(
      'the companion daemon is not running (no lockfile) — start it with `vexel-companion daemon`'
    )
    return 3
  }
  try {
    return await withSession(socketPath, ['automation', 'fs.read'], async (session) => {
      const first = await session.request(good.call.method, good.call.params, { timeoutMs: 30_000 })
      if (!first.ok) {
        io.error(first.error?.message ?? 'the automation request failed')
        return 1
      }
      // The two-step pack flow: pack rode fs.pack; the attach rides the
      // queue (the executor fetches the bytes itself over fs.read).
      if (good.followUp !== undefined) {
        const second = await session.request(good.followUp.method, good.followUp.params, {
          timeoutMs: 30_000,
        })
        if (!second.ok) {
          io.error(second.error?.message ?? 'the attach step failed')
          return 1
        }
        const outcome = second.value as { ok?: boolean; detail?: string } | undefined
        io.log(
          JSON.stringify({
            ok: outcome?.ok === true,
            verb: 'pack',
            detail: outcome?.detail,
          })
        )
        return outcome?.ok === true ? 0 : 1
      }
      const outcome = first.value as { ok?: boolean; detail?: string; code?: string } | undefined
      const json = good.json
      if (json) {
        io.log(
          JSON.stringify({
            ok: outcome?.ok === true,
            verb,
            ...(outcome as Record<string, unknown>),
          })
        )
      } else if (outcome?.ok === true) {
        io.log('ok' + (outcome.detail !== undefined ? ' — ' + outcome.detail : ''))
      } else {
        io.error(outcome?.detail ?? outcome?.code ?? 'the automation action failed')
        return 1
      }
      return outcome?.ok === true ? 0 : 1
    })
  } catch (err: unknown) {
    io.error(
      err instanceof Error
        ? 'the companion is unreachable: ' + err.message
        : 'the companion is unreachable'
    )
    return 3
  }
}
