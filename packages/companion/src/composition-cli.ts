/**
 * composition-cli — the RFC-0002 `vexel composition` verb.
 *
 * docs/governance/rfc/rfc-0002-companion-tool-composition.md, quoted:
 *   - "A composition manifest (declared, signed, reviewed like the M141
 *     bundles) naming its steps and the capability each step needs." —
 *     the CLI reads the SIGNED manifest document from disk and hands the
 *     exact bytes to the daemon's composition.plan (the companion
 *     verifies the envelope against its mounted registry keys).
 *   - "Execution through the existing policy engine: every step
 *     re-checked, the run aborts fail-closed on the first denial." — the
 *     daemon answers the same E_GRANT refusal shape `mcp.call` uses; the
 *     CLI prints it and exits 1.
 *   - "A human gate before every mutating step: preview, confirm, undo —
 *     the M17 write-pipeline contract, unchanged." — the drive prints the
 *     preview and prompts on stdin; anything that is not a yes answers
 *     the abort direction (fail-closed at the last human mile), and the
 *     undo report (undone / undo-denied step ids) is printed verbatim.
 *   - "No background execution, no scheduling: the composition runs only
 *     while the user is driving it." — one wire call per step, a hard
 *     advance ceiling, no retries, no scheduling flags at the usage
 *     table; `--dry-run` prints the plan and never sends a step.
 *
 * Exit codes: 0 completed (or the dry-run plan) · 2 usage · 3 daemon
 * down · 1 refused / failed / aborted.
 */
import fsSync from 'node:fs'
import net from 'node:net'
import { createCompanionSession, FrameDecoder, type CompanionTransport } from '@vexel/protocol'
import { parseCompositionCliArgv } from '@vexel/core'

/** The drive loop's IO (no socket knowledge — the verb wires the session). */
export interface CompositionDriveIo {
  log(line: string): void
  error(line: string): void
  /** One blocking question on stdin ('y' = confirm, anything else aborts). */
  prompt(question: string): Promise<string>
}

export interface CompositionCliIo extends CompositionDriveIo {
  socketPath(): string | null
}

export type CompositionRequest = (
  method: string,
  params?: unknown
) => Promise<{
  ok: boolean
  value?: unknown
  error?: { message?: string; detail?: string }
}>

interface CompositionPreview {
  stepId: string
  server: string
  tool: string
  mutating: boolean
  argsBytes: number
  undoTool?: string
}

interface StepSummary {
  id: string
  server: string
  tool: string
  mutating: boolean
}

/** The advance ceiling: the manifest caps at 16 steps (core); the drive
 * loop may hit each step's gate once — 4× the cap is generous and still
 * bounded ("runs only while the user is driving it"). */
const DRIVE_ADVANCES_MAX = 64

function previewLine(step: StepSummary): string {
  if (!step.mutating) return '  ' + step.id + ' · ' + step.server + '/' + step.tool
  return '  ' + step.id + ' · ' + step.server + '/' + step.tool + ' · GATE'
}

/**
 * The drive loop: plan, then one step per wire call until done, gate or
 * refusal. Returns the process exit code. Every mutating step's call
 * happens only after the prompt's confirm answer — the loop NEVER
 * re-drives a refused or aborted run.
 */
export async function runCompositionDrive(
  manifestSrc: string,
  request: CompositionRequest,
  io: CompositionDriveIo,
  dryRun: boolean
): Promise<number> {
  const plan = await request('composition.plan', { manifest: manifestSrc })
  if (!plan.ok) {
    const err = plan.error ?? {}
    io.error('vexel composition: plan refused — ' + (err.message ?? 'unknown error'))
    return 1
  }
  const value = plan.value as {
    ok: boolean
    error?: string
    runId?: string
    total?: number
    steps?: StepSummary[]
  }
  if (!value.ok) {
    io.error('vexel composition: plan refused — ' + (value.error ?? 'unknown error'))
    return 1
  }
  const runId = value.runId ?? ''
  const steps = value.steps ?? []
  io.log(
    'composition' +
      (dryRun ? ' (dry-run)' : '') +
      ': ' +
      String(steps.length) +
      ' step(s), ' +
      String(steps.filter((s) => s.mutating).length) +
      ' gate(s)'
  )
  for (const step of steps) {
    io.log(previewLine(step))
  }
  if (dryRun) {
    io.log('dry-run: no step was sent (the plan above is what the gates would guard)')
    return 0
  }
  let executed = 0
  for (let advances = 0; advances < DRIVE_ADVANCES_MAX; advances++) {
    const step = await request('composition.step', { runId })
    if (!step.ok) {
      const err = step.error ?? {}
      io.error('vexel composition: step refused — ' + (err.message ?? 'unknown error'))
      return 1
    }
    const state = step.value as {
      ok: boolean
      state?: string
      error?: string
      text?: string
      isError?: boolean
      needsConfirm?: boolean
      preview?: CompositionPreview
      undone?: string[]
      undoDenials?: string[]
    }
    if (state.state === 'done') {
      io.log('completed: ' + String(executed) + '/' + String(steps.length) + ' steps')
      return 0
    }
    if (state.needsConfirm === true && state.preview !== undefined) {
      const preview = state.preview
      io.log(
        '  gate ' +
          preview.stepId +
          ' · ' +
          preview.server +
          '/' +
          preview.tool +
          ' · MUTATING (undo: ' +
          (preview.undoTool ?? 'none declared') +
          ', args ' +
          String(preview.argsBytes) +
          ' B)'
      )
      const answer = await io.prompt('  confirm this step? [y/N] ')
      const confirmed = /^\s*y(es)?\s*$/i.test(answer)
      const answered = await request('composition.confirm', {
        runId,
        answer: confirmed ? 'confirm' : 'abort',
      })
      if (!answered.ok) {
        const err = answered.error ?? {}
        io.error('vexel composition: confirm refused — ' + (err.message ?? 'unknown error'))
        return 1
      }
      if (!confirmed) {
        const abortState = answered.value as { undone?: string[]; undoDenials?: string[] }
        io.log('aborted at the gate for ' + JSON.stringify(preview.stepId))
        if ((abortState.undone ?? []).length > 0) {
          io.log('  undone: ' + (abortState.undone ?? []).join(', '))
        }
        if ((abortState.undoDenials ?? []).length > 0) {
          io.error('  undo DENIED for: ' + (abortState.undoDenials ?? []).join(', '))
        }
        return 1
      }
      continue
    }
    if (state.state === 'aborted') {
      io.error(
        'vexel composition: run aborted — ' + (state.error ?? state.text ?? 'unknown reason')
      )
      return 1
    }
    if (state.text !== undefined) {
      executed += 1
      const step = steps[executed - 1]
      io.log(
        '  ' + (step?.id ?? '?') + ' → ' + (state.isError === true ? 'ERROR: ' : '') + state.text
      )
    }
  }
  io.error(
    'vexel composition: advance ceiling reached (' +
      String(DRIVE_ADVANCES_MAX) +
      ' wire calls) — stopping, the run stays drive-along'
  )
  return 1
}

/** Execute the CLI verb; returns the process exit code. */
export async function runCompositionCommand(
  argv: readonly string[],
  io: CompositionCliIo
): Promise<number> {
  const parsed = parseCompositionCliArgv(argv)
  if (!parsed.ok) {
    io.error('vexel composition: ' + parsed.reason)
    return 2
  }
  let manifestSrc: string
  try {
    manifestSrc = fsSync.readFileSync(parsed.manifestPath, 'utf8')
  } catch (err: unknown) {
    io.error(
      'vexel composition: cannot read ' +
        JSON.stringify(parsed.manifestPath) +
        ' — ' +
        (err as NodeJS.ErrnoException).message
    )
    return 1
  }
  const socketPath = io.socketPath()
  if (socketPath === null) {
    io.error(
      'vexel composition: the companion daemon is not running (start it with `vexel-companion daemon`)'
    )
    return 3
  }
  const driven = await withCompositionSession(socketPath, io, (request) =>
    runCompositionDrive(manifestSrc, request, io, parsed.dryRun)
  )
  return typeof driven === 'number' ? driven : 1
}

/** The M65 frame grammar over a live socket (the automation CLI shape). */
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
      return () => socket.off('close', cb)
    },
    close: () => socket.end(),
  }
}

async function withCompositionSession(
  socketPath: string,
  io: CompositionCliIo,
  run: (request: CompositionRequest) => Promise<number>
): Promise<number> {
  const socket = net.createConnection(socketPath)
  const transport = socketTransport(socket)
  const { session } = createCompanionSession(transport, {
    caps: ['mcp'],
    handshakeTimeoutMs: 10_000,
  })
  try {
    const ready = await session.ready
    if (!ready.ok) {
      io.error(
        'vexel composition: the daemon refused the session (the `mcp` capability negotiates it)'
      )
      return 3
    }
    return await run((method, params) => session.request(method, params))
  } finally {
    session.close()
  }
}
