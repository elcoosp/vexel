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
 * M165 (milestones/M165.md) adds the `vexel editor` verb group — the
 * CLI/LSP-style protocol the terminal editors shell out to (Neovim Lua
 * plugin, Emacs package, Helix recipes). The attach verbs plan through
 * core `planTerminalEditorCommand` (byte-identical to the M163 wire
 * plan, the `automation` capability); the apply-flow verbs sequence the
 * M163 ide.apply.* methods (the `ide` capability — granted only for the
 * editor verbs, least privilege).
 *
 * Exit codes: 0 ok · 2 usage · 3 daemon down · 1 refused/failed.
 */
import net from 'node:net'
import { createCompanionSession, FrameDecoder, type CompanionTransport } from '@vexel/protocol'
import {
  planAutomationCli,
  planTerminalApplyPatch,
  planTerminalApplyWire,
  planTerminalEditorCommand,
  parseTerminalEditorArgv,
  type AutomationCliPlan,
  type AutomationCliError,
  type IdeApplyRequest,
} from '@vexel/core'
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
  caps: ('automation' | 'policy' | 'fs.read' | 'ide')[],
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

  // M165: the terminal-editor verb group. The attach verbs ride the
  // thin-client plan (automation.*); the apply-flow verbs sequence the
  // ide.apply.* ledger methods — the `ide` capability is granted ONLY
  // here (least privilege).
  if (verb === 'editor') {
    const parsed = parseTerminalEditorArgv(argv as string[])
    if (!parsed.ok) {
      io.error(parsed.reason)
      return 2
    }
    if (socketPath === null) {
      io.error(
        'the companion daemon is not running (no lockfile) — start it with `vexel-companion daemon`'
      )
      return 3
    }
    const isApplyVerb = parsed.command.startsWith('apply-')
    const caps: ('automation' | 'fs.read' | 'ide')[] = isApplyVerb
      ? ['automation', 'fs.read', 'ide']
      : ['automation', 'fs.read']
    try {
      return await withSession(socketPath, caps, async (session) => {
        if (!isApplyVerb) {
          const planned = planTerminalEditorCommand(parsed.command, parsed.params)
          if (!planned.ok) {
            io.error(planned.reason)
            return 2
          }
          const outcome = await session.request(planned.wire.method, planned.wire.params, {
            timeoutMs: 30_000,
          })
          if (!outcome.ok) {
            io.error(outcome.error?.message ?? 'the attach failed')
            return 1
          }
          const value = outcome.value as { ok?: boolean; detail?: string } | undefined
          if (parsed.json) {
            io.log(
              JSON.stringify({
                ok: value?.ok === true,
                verb: 'editor:' + parsed.command,
                ...(planned.payloadTokens !== undefined
                  ? { payloadTokens: planned.payloadTokens }
                  : {}),
              })
            )
          } else {
            io.log('ok' + (value?.detail !== undefined ? ' — ' + value.detail : ''))
          }
          return value?.ok === true ? 0 : 1
        }
        // The apply flow: pending lists, patch claims + renders, resolve
        // confirms (the SAME ack gate) and settles.
        const wirePlan = planTerminalApplyWire(parsed.command, parsed.params)
        if (!wirePlan.ok) {
          io.error(wirePlan.reason)
          return 2
        }
        let claimed: IdeApplyRequest | null = null
        let pendingRequests: IdeApplyRequest[] = []
        for (const step of wirePlan.steps) {
          const outcome = await session.request(step.method, step.params, { timeoutMs: 30_000 })
          if (!outcome.ok) {
            io.error(outcome.error?.message ?? 'the apply step failed')
            return 1
          }
          if (step.method === 'ide.apply.claim') {
            claimed =
              (outcome.value as { request: IdeApplyRequest | null } | undefined)?.request ?? null
          }
          if (step.method === 'ide.apply.pending') {
            pendingRequests =
              (outcome.value as { requests: IdeApplyRequest[] } | undefined)?.requests ?? []
          }
        }
        if (parsed.command === 'apply-pending') {
          if (parsed.json) {
            io.log(JSON.stringify({ ok: true, requests: pendingRequests }))
          } else if (pendingRequests.length === 0) {
            io.log('no pending apply requests')
          } else {
            for (const request of pendingRequests) {
              io.log(
                request.id +
                  '  ' +
                  request.workspace +
                  '  ' +
                  (request.summary ?? '') +
                  '  fingerprint ' +
                  request.fingerprint
              )
            }
          }
          return 0
        }
        if (parsed.command === 'apply-patch') {
          if (claimed === null) {
            io.error('no pending request under that id (expired, or already claimed)')
            return 1
          }
          const rendered = planTerminalApplyPatch(claimed)
          if (!rendered.ok) {
            io.error(rendered.reason)
            return 1
          }
          io.log(rendered.patch)
          return 0
        }
        if (parsed.json) {
          io.log(JSON.stringify({ ok: true, verb: 'editor:' + parsed.command }))
        } else {
          io.log('ok')
        }
        return 0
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
