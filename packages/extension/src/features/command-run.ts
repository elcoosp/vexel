/**
 * command-run — the M76 command runner UI model (pure half).
 *
 * M76 (milestones/M76.md): "UI: run button next to apply and in palette;
 * progress notification." This module is the pure client transform the
 * drawer button and the palette commands mode share (the prompt-model
 * pattern from M74): the wire answer → renderable rows, the run status →
 * the notification copy, the output capture → the bounded tail. The DOM
 * layers (code-save.ts drawer mount, palette view) never shape these
 * decisions themselves.
 */
import type { CatalogData, Result } from '@vexel/protocol'

/** One configured command as the registry read answers it. */
export type CommandRow = CatalogData<'commands.list'>['commands'][number]

/** The registry read result (rows or the failure message). */
export type CommandsLoadResult =
  | { ok: true; ws: string; commands: CommandRow[] }
  | { ok: false; message: string }

/** Shape the wire answer for the picker (sorted by name, honest failures). */
export function planCommandsLoad(res: Result<CatalogData<'commands.list'>>): CommandsLoadResult {
  if (!res.ok) {
    return { ok: false, message: res.error.message }
  }
  const commands = res.value.commands
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { ok: true, ws: res.value.ws ?? '', commands }
}

/**
 * The run outcome the notification renders. The wire `status` is the
 * engine vocabulary ('ok' | 'timeout' | 'cancelled' | 'output-cap' |
 * 'spawn-error'); a denial surfaces as !res.ok with the stable error
 * code. The title/detail pair is i18n-neutral — the DOM layer translates.
 */
export interface CommandRunOutcome {
  kind: 'success' | 'failed' | 'timeout' | 'cancelled' | 'output-cap' | 'denied'
  exitCode: number | null
  detail: string
}

export function planCommandRunOutcome(res: {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: {
    ok?: boolean
    status?: string
    exitCode?: number | null
    stdout?: string
    stderr?: string
    truncated?: boolean
    durationMs?: number
    name?: string
  }
}): CommandRunOutcome {
  if (!res.ok) {
    const code = res.error?.code ?? 'ERROR'
    return {
      kind: code === 'CANCELLED' ? 'cancelled' : 'denied',
      exitCode: null,
      detail: res.error?.message ?? code,
    }
  }
  const v = res.value ?? {}
  const status = typeof v.status === 'string' ? v.status : 'ok'
  const exitCode = typeof v.exitCode === 'number' ? v.exitCode : null
  if (status === 'timeout') {
    return { kind: 'timeout', exitCode, detail: 'timeout' }
  }
  if (status === 'output-cap') {
    return { kind: 'output-cap', exitCode, detail: 'output cap' }
  }
  if (status === 'spawn-error') {
    return { kind: 'failed', exitCode, detail: (v.stderr ?? '').trim() || 'spawn error' }
  }
  if (exitCode !== null && exitCode !== 0) {
    return { kind: 'failed', exitCode, detail: 'exit ' + String(exitCode) }
  }
  const parts: string[] = []
  if (typeof v.durationMs === 'number') parts.push(Math.round(v.durationMs) + 'ms')
  if (v.truncated === true) parts.push('output truncated')
  return { kind: 'success', exitCode, detail: parts.join(', ') }
}

/** The bounded output tail the notification and the picker show. */
export function tailOf(output: string, maxLines = 8): string {
  const lines = output.replace(/\n+$/, '').split('\n')
  const tail = lines.slice(-maxLines)
  return (lines.length > maxLines ? '…\n' : '') + tail.join('\n')
}

/** The one-line picker label: `name — argv… (cwd)`. */
export function commandRowLabel(row: CommandRow): string {
  const argv = row.argv.join(' ')
  const suffix = row.cwd !== undefined ? ' (' + row.cwd + ')' : ''
  return row.name + ' — ' + argv + suffix
}

/**
 * The denial affordance: only an E_GRANT-style denial (the companion
 * transport) carries the grant prompt; the bridge transport answers the
 * planner reason directly. Both render as the detail the user can act on.
 */
export function isGrantDenial(outcome: CommandRunOutcome): boolean {
  return outcome.kind === 'denied' && /grant|E_GRANT/i.test(outcome.detail)
}
