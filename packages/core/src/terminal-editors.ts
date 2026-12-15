/**
 * core/terminal-editors — the M165 Neovim, Emacs and Helix integration
 * engine (pure half).
 *
 * M165 (milestones/M165.md): "Provide light integrations for terminal
 * editors via the CLI and a small protocol client."
 *
 * Scope pinned here (quoted verbatim):
 * - "Neovim Lua plugin; Emacs package; Helix recipes." —
 *   {@link TERMINAL_EDITOR_TARGETS} is the target vocabulary and
 *   {@link TERMINAL_EDITOR_CLIENT_FILES} maps each editor onto its
 *   committed thin client (editors/nvim/vexel.lua, editors/emacs/
 *   vexel.el, editors/helix/recipes.md); {@link planTerminalEditorClients}
 *   refuses a client that stops declaring a flow.
 * - "Commands: attach selection, buffer, diagnostics, diff; apply
 *   patches." — {@link TERMINAL_EDITOR_COMMANDS} is the five-command
 *   vocabulary, {@link parseTerminalEditorArgv} the fail-closed
 *   `vexel editor …` argv grammar and {@link planTerminalEditorCommand}
 *   the thin-client wire plan.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 * - "Core attach/apply flows work in each editor." — the attach flows
 *   delegate to the M163 {@link planIdeAttach} (the wire calls are
 *   byte-identical: `attach-buffer` composes the M163 selection payload
 *   over the full buffer range), and the apply round trip acks through
 *   the SAME {@link confirmIdeApply} gate — {@link confirmTerminalApply}
 *   is that gate, and {@link planTerminalApplyPatch} renders the request
 *   as the unified patch whose header echoes the ack inputs.
 * - "Docs verified by scripted run." — every `vexel editor …` line
 *   printed in docs/editor-integrations.md and editors/helix/recipes.md
 *   must parse through {@link parseTerminalEditorArgv} (the unit test is
 *   the scripted run).
 *
 * Risk mitigation kept structural ("keep thin and invite maintainers"):
 * "CLI/LSP-style protocol" means the editors shell out to the M146
 * `vexel` CLI over ONE companion socket — no second daemon, no second
 * wire vocabulary, no per-editor page code. LSP-style positions are the
 * 0-based `{line, character}` pairs the M163 grammar already carries.
 *
 * Pure logic only: no node imports, no DOM, no network — the socket
 * transport and the patch application are caller seams.
 */

import {
  EDITOR_TARGETS,
  confirmIdeApply,
  planIdeAttach,
  type IdeApplyRequest,
  type IdeWireCall,
} from './editor-bridge.ts'
import { JETBRAINS_TARGETS } from './jetbrains.ts'
import { unifiedDiff } from './write-plan.ts'

// ---------------------------------------------------------------------------
// The terminal editor targets (scope: "Neovim Lua plugin; Emacs package;
// Helix recipes")
// ---------------------------------------------------------------------------

export interface TerminalEditorTarget {
  id: string
  name: string
  /**
   * The client technology: Neovim ships a Lua plugin, Emacs an Elisp
   * package, Helix has no plugin runtime — its integration is recipes
   * (documented shell invocations over the same CLI).
   */
  client: 'lua-plugin' | 'elisp-package' | 'recipes'
  /** The one contract every member speaks: the M146 `vexel` CLI. */
  protocol: 'cli/v1'
}

/** The terminal editor family the integrations target. */
export const TERMINAL_EDITOR_TARGETS: readonly TerminalEditorTarget[] = [
  { id: 'nvim', name: 'Neovim', client: 'lua-plugin', protocol: 'cli/v1' },
  { id: 'emacs', name: 'Emacs', client: 'elisp-package', protocol: 'cli/v1' },
  { id: 'helix', name: 'Helix', client: 'recipes', protocol: 'cli/v1' },
] as const

export type TerminalEditorVerdict =
  | { ok: true; target: TerminalEditorTarget }
  | { ok: false; reason: 'unknown-editor' }

/** Fail-closed target resolution — an unknown editor id is refused. */
export function resolveTerminalEditorTarget(id: string): TerminalEditorVerdict {
  const target = TERMINAL_EDITOR_TARGETS.find((t) => t.id === id.trim())
  return target !== undefined ? { ok: true, target } : { ok: false, reason: 'unknown-editor' }
}

export type IdeSessionTargetAll =
  | { ok: true; target: string; family: 'vscode' | 'jetbrains' | 'terminal' }
  | { ok: false; reason: 'unknown-editor' }

/**
 * One wire surface, three editor families: the session-target
 * vocabulary resolves over the M163 VS Code family, the M164 JetBrains
 * targets AND the M165 terminal editors — an editor identifies itself
 * with a validated target field, never with a second protocol.
 */
export function planIdeSessionTargetAll(targetId: string): IdeSessionTargetAll {
  const trimmed = targetId.trim()
  const vscode = EDITOR_TARGETS.find((t) => t.id === trimmed)
  if (vscode !== undefined) return { ok: true, target: vscode.id, family: 'vscode' }
  const jetbrains = JETBRAINS_TARGETS.find((t) => t.id === trimmed)
  if (jetbrains !== undefined) return { ok: true, target: jetbrains.id, family: 'jetbrains' }
  const terminal = TERMINAL_EDITOR_TARGETS.find((t) => t.id === trimmed)
  if (terminal !== undefined) return { ok: true, target: terminal.id, family: 'terminal' }
  return { ok: false, reason: 'unknown-editor' }
}

// ---------------------------------------------------------------------------
// The command vocabulary (scope: "Commands: attach selection, buffer,
// diagnostics, diff; apply patches")
// ---------------------------------------------------------------------------

/** The M165 editor commands — the composer never auto-sends. */
export const TERMINAL_EDITOR_COMMANDS = [
  'attach-selection',
  'attach-buffer',
  'attach-diagnostics',
  'attach-diff',
  'apply-patch',
] as const

export type TerminalEditorCommand = (typeof TERMINAL_EDITOR_COMMANDS)[number]

/** The flow ids a client must declare — the commands ARE the flows. */
export const TERMINAL_EDITOR_FLOWS = TERMINAL_EDITOR_COMMANDS

/**
 * The apply-flow sub-verbs: the "apply patches" command decomposes into
 * pending → patch → resolve over the M163 ide.apply.* wire methods (the
 * executor sequences them — see {@link planTerminalApplyWire}).
 */
export const TERMINAL_EDITOR_APPLY_VERBS = [
  'apply-pending',
  'apply-patch',
  'apply-resolve',
] as const

export type TerminalEditorApplyVerb = (typeof TERMINAL_EDITOR_APPLY_VERBS)[number]

const SEND_SHAPED_RE = /\bsend|submit|press|enter\b/i

/**
 * The command guardrail, mirroring the M146/M163 discipline: a
 * send-shaped name is refused with its own reason so the wire can
 * distinguish a typo from the thing that must never exist.
 */
export function resolveTerminalEditorCommand(name: string): TerminalEditorCommand | null {
  const normalized = name.trim()
  if ((TERMINAL_EDITOR_COMMANDS as readonly string[]).includes(normalized)) {
    return normalized as TerminalEditorCommand
  }
  return null
}

// ---------------------------------------------------------------------------
// The `vexel editor` argv grammar (the CLI/LSP-style protocol client)
// ---------------------------------------------------------------------------

export const TERMINAL_EDITOR_USAGE =
  'usage: vexel editor attach-selection (--path p --start l:c --end l:c --text s) | ' +
  'attach-buffer (--path p --text s) | attach-diagnostics (--params <json>) | ' +
  'attach-diff (--path p --mode m [--ref r]) | apply-pending | apply-patch --id <id> | ' +
  'apply-resolve --id <id> (--ok | --fail) [--fingerprint fp] [--detail d] — no send command exists (M96)'

export interface TerminalEditorPosition {
  line: number
  character: number
}

const POSITION_RE = /^(\d+):(\d+)$/

/** Parse one LSP-style `l:c` position (0-based, integers ≥ 0). */
function parsePosition(value: string): TerminalEditorPosition | null {
  const match = POSITION_RE.exec(value)
  if (match === null) return null
  return { line: Number(match[1]), character: Number(match[2]) }
}

export type TerminalEditorArgvPlan =
  | {
      ok: true
      command: string
      /** The `--json` output flag rides along for the executor. */
      json: boolean
      params: Record<string, unknown>
    }
  | { ok: false; reason: string }

function parseFlags(args: readonly string[]): { flags: Record<string, string>; rest: string[] } {
  const flags: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg.startsWith('--')) {
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[arg.slice(2)] = next
        i++
      } else {
        flags[arg.slice(2)] = 'true'
      }
    } else {
      rest.push(arg)
    }
  }
  return { flags, rest }
}

/**
 * The fail-closed argv grammar for the editor-side invocations. The
 * attach verbs produce the M163 command params the thin-client plan
 * consumes; the apply-flow verbs produce the request flags the executor
 * sequences onto the ide.apply.* wire methods. The grammar validates
 * SHAPE here; the M163 grammar validates VALUES (paths, sizes) when the
 * plan is built.
 */
export function parseTerminalEditorArgv(argv: readonly string[]): TerminalEditorArgvPlan {
  // Accept both the executor's post-verb argv (`vexel editor …` already
  // split) and the documented full form with the leading `vexel`.
  const rest = argv[0]?.trim().toLowerCase() === 'vexel' ? argv.slice(1) : argv
  const verb = rest[0]?.trim().toLowerCase() ?? ''
  if (verb !== 'editor') return { ok: false, reason: 'expected the `vexel editor` verb group' }
  const name = rest[1]?.trim().toLowerCase() ?? ''
  const json = rest.includes('--json')
  if (name === '') return { ok: false, reason: TERMINAL_EDITOR_USAGE }
  if (SEND_SHAPED_RE.test(name) && !name.startsWith('attach-')) {
    return { ok: false, reason: 'send-refused' }
  }
  const args = rest.slice(2)
  const { flags } = parseFlags(args)
  const isCommand = resolveTerminalEditorCommand(name) !== null
  const isApplyVerb = (TERMINAL_EDITOR_APPLY_VERBS as readonly string[]).includes(name)
  if (!isCommand && !isApplyVerb) {
    return {
      ok: false,
      reason: 'unknown editor command "' + name + '" — ' + TERMINAL_EDITOR_USAGE,
    }
  }
  if (name === 'attach-selection') {
    const path = flags['path']
    if (path === undefined) return { ok: false, reason: 'attach-selection needs --path' }
    const startRaw = flags['start']
    const endRaw = flags['end']
    if (startRaw === undefined || endRaw === undefined) {
      return { ok: false, reason: 'attach-selection needs --start l:c and --end l:c' }
    }
    const start = parsePosition(startRaw)
    const end = parsePosition(endRaw)
    if (start === null || end === null) {
      return {
        ok: false,
        reason: '--start/--end must be LSP-style l:c positions (integers ≥ 0)',
      }
    }
    if (start.line > end.line || (start.line === end.line && start.character > end.character)) {
      return { ok: false, reason: '--start must not be after --end' }
    }
    const text = flags['text']
    if (text === undefined) return { ok: false, reason: 'attach-selection needs --text' }
    return {
      ok: true,
      command: name,
      json,
      params: { path, start, end, text },
    }
  }
  if (name === 'attach-buffer') {
    const path = flags['path']
    if (path === undefined) return { ok: false, reason: 'attach-buffer needs --path' }
    const text = flags['text']
    if (text === undefined) return { ok: false, reason: 'attach-buffer needs --text' }
    return { ok: true, command: name, json, params: { path, text } }
  }
  if (name === 'attach-diagnostics') {
    const raw = flags['params']
    if (raw === undefined) {
      return {
        ok: false,
        reason: 'attach-diagnostics needs --params <json> (the LSP-style payload)',
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return { ok: false, reason: '--params must be valid JSON' }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, reason: '--params must be a JSON object' }
    }
    return { ok: true, command: name, json, params: parsed as Record<string, unknown> }
  }
  if (name === 'attach-diff') {
    const path = flags['path']
    if (path === undefined) return { ok: false, reason: 'attach-diff needs --path' }
    const mode = flags['mode']
    if (mode === undefined)
      return { ok: false, reason: 'attach-diff needs --mode unstaged|staged|range' }
    const params: Record<string, unknown> = { path, mode }
    if (flags['ref'] !== undefined) params['ref'] = flags['ref']
    return { ok: true, command: name, json, params }
  }
  if (name === 'apply-pending') {
    if (flags['id'] !== undefined) return { ok: false, reason: 'apply-pending takes no --id' }
    return { ok: true, command: name, json, params: {} }
  }
  if (name === 'apply-patch') {
    const id = flags['id']
    if (id === undefined) return { ok: false, reason: 'apply-patch needs --id <request id>' }
    return { ok: true, command: name, json, params: { id } }
  }
  // apply-resolve
  const id = flags['id']
  if (id === undefined) return { ok: false, reason: 'apply-resolve needs --id <request id>' }
  if ((flags['ok'] !== undefined) === (flags['fail'] !== undefined)) {
    return { ok: false, reason: 'apply-resolve needs exactly one of --ok or --fail' }
  }
  const params: Record<string, unknown> = {
    id,
    ok: flags['ok'] !== undefined,
  }
  if (flags['fingerprint'] !== undefined) params['fingerprint'] = flags['fingerprint']
  if (flags['detail'] !== undefined) params['detail'] = flags['detail']
  if (flags['auto'] !== undefined) params['auto'] = true
  return { ok: true, command: name, json, params }
}

// ---------------------------------------------------------------------------
// The thin-client wire plan (byte-identical to the M163 attach plan)
// ---------------------------------------------------------------------------

export type TerminalEditorCommandPlan =
  | { ok: true; wire: IdeWireCall; payloadTokens?: number }
  | { ok: false; reason: string }

/**
 * The thin-client plan for the four attach commands: each lands on the
 * EXISTING M163 engine — {@link planIdeAttach} plans it onto the M146
 * wire methods, so the terminal flavors share the one page executor,
 * the one rate limit and the one audit trail. `attach-buffer` composes
 * the M163 selection payload over the full buffer range (the buffer IS
 * the selection from L1 to L<last>); no second wire call exists.
 */
export function planTerminalEditorCommand(
  command: string,
  value: unknown
): TerminalEditorCommandPlan {
  if (SEND_SHAPED_RE.test(command.trim()) && !command.trim().startsWith('attach-')) {
    return { ok: false, reason: 'send-refused' }
  }
  if (command === 'attach-buffer') {
    const params = value as { path?: unknown; text?: unknown } | null
    if (
      params === null ||
      typeof params !== 'object' ||
      typeof params.path !== 'string' ||
      typeof params.text !== 'string'
    ) {
      return { ok: false, reason: 'attach-buffer needs {path, text}' }
    }
    // The buffer range: strip ONE trailing newline so the end position
    // lands on the last content line (the fence carries the same body).
    const body = params.text.endsWith('\n') ? params.text.slice(0, -1) : params.text
    const lines = body.split('\n')
    const selection = {
      path: params.path,
      start: { line: 0, character: 0 },
      end: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
      text: body,
    }
    const planned = planIdeAttach('attach-selection', selection)
    return planned.ok
      ? {
          ok: true,
          wire: planned.wire,
          ...(planned.payloadTokens !== undefined ? { payloadTokens: planned.payloadTokens } : {}),
        }
      : { ok: false, reason: planned.reason }
  }
  if (
    command === 'attach-selection' ||
    command === 'attach-diagnostics' ||
    command === 'attach-diff'
  ) {
    const planned = planIdeAttach(command, value)
    return planned.ok
      ? {
          ok: true,
          wire: planned.wire,
          ...(planned.payloadTokens !== undefined ? { payloadTokens: planned.payloadTokens } : {}),
        }
      : { ok: false, reason: planned.reason }
  }
  if ((TERMINAL_EDITOR_COMMANDS as readonly string[]).includes(command)) {
    return {
      ok: false,
      reason:
        command + ' is the editor-side apply flow — the executor sequences it over ide.apply.*',
    }
  }
  return { ok: false, reason: 'unknown editor command "' + command + '"' }
}

// ---------------------------------------------------------------------------
// The apply round trip (browser → claim → patch → editor ack → resolve)
// ---------------------------------------------------------------------------

export type TerminalApplyPatchPlan =
  | { ok: true; patch: string; ack: { id: string; fingerprint: string } }
  | { ok: false; reason: 'no-files' }

/**
 * Render the confirmed-shape apply request as the unified patch the
 * terminal editors apply to their buffers (Neovim `:ha`/patch, Emacs
 * `diff-apply-hunk`, Helix via the recipe script). The header echoes
 * the ack inputs — id and fingerprint — so the editor's confirm rides
 * the SAME {@link confirmIdeApply} gate the M163/M164 flavors use; the
 * resolve hint line names the CLI verb. Files whose base equals head
 * render no section (an empty diff is not a patch).
 */
export function planTerminalApplyPatch(request: IdeApplyRequest): TerminalApplyPatchPlan {
  if (request.files.length === 0) return { ok: false, reason: 'no-files' }
  const out: string[] = [
    '# vexel apply-patch ' + request.id,
    '# fingerprint: ' + request.fingerprint,
  ]
  if (request.summary !== undefined && request.summary.length > 0) {
    out.push('# summary: ' + request.summary)
  }
  out.push('# apply this patch in your editor, then confirm:')
  out.push(
    '#   vexel editor apply-resolve --id ' +
      request.id +
      ' --fingerprint ' +
      request.fingerprint +
      ' --ok'
  )
  for (const file of request.files) {
    const diff = unifiedDiff(file.base, file.head, {
      fromLabel: file.base.length === 0 ? '/dev/null' : 'a/' + file.path,
      toLabel: 'b/' + file.path,
    })
    if (diff === '') continue
    out.push(diff)
  }
  return {
    ok: true,
    patch: out.join('\n') + '\n',
    ack: { id: request.id, fingerprint: request.fingerprint },
  }
}

// ---------------------------------------------------------------------------
// The apply-flow verb → wire plan (what the CLI executor sequences)
// ---------------------------------------------------------------------------

export interface TerminalApplyStep {
  method: 'ide.apply.pending' | 'ide.apply.claim' | 'ide.apply.confirm' | 'ide.apply.resolve'
  params: Record<string, unknown>
}

export type TerminalApplyWirePlan =
  | { ok: true; steps: TerminalApplyStep[] }
  | { ok: false; reason: string }

/**
 * The apply-flow verbs sequence onto the EXISTING M163 ide.apply.*
 * wire methods: pending lists, patch claims (the render then happens
 * locally over the claimed request), resolve confirms (the SAME ack
 * gate — the fingerprint IS the editor ack, or --auto for the setting)
 * and settles. No new wire method exists.
 */
export function planTerminalApplyWire(
  command: string,
  params: Record<string, unknown>
): TerminalApplyWirePlan {
  if (command === 'apply-pending') {
    return { ok: true, steps: [{ method: 'ide.apply.pending', params: {} }] }
  }
  if (command === 'apply-patch') {
    const id = params['id']
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, reason: 'apply-patch needs --id <request id>' }
    }
    return { ok: true, steps: [{ method: 'ide.apply.claim', params: { id } }] }
  }
  if (command === 'apply-resolve') {
    const id = params['id']
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, reason: 'apply-resolve needs --id <request id>' }
    }
    const ok = params['ok'] === true
    const fingerprint = params['fingerprint']
    const detail = params['detail']
    const auto = params['auto'] === true
    const confirmParams: Record<string, unknown> = { id, autoApply: auto }
    if (typeof fingerprint === 'string') {
      confirmParams['ackId'] = id
      confirmParams['ackFingerprint'] = fingerprint
    }
    const resolveParams: Record<string, unknown> = { id, ok }
    if (typeof detail === 'string') resolveParams['detail'] = detail
    return {
      ok: true,
      steps: [
        { method: 'ide.apply.confirm', params: confirmParams },
        { method: 'ide.apply.resolve', params: resolveParams },
      ],
    }
  }
  return { ok: false, reason: 'unknown apply verb "' + command + '"' }
}

export type TerminalApplyConfirmVerdict =
  | { ok: true; ack: 'editor-confirm' | 'auto-apply-setting' }
  | {
      ok: false
      reason: 'ACK_REQUIRED' | 'FINGERPRINT_MISMATCH' | 'ACK_EXPIRED' | 'ID_MISMATCH'
    }

/**
 * The editor-side ack gate for the terminal flavors — the SAME
 * {@link confirmIdeApply} decision (id + fingerprint, or the
 * editor.autoApply setting): one ack discipline across all three
 * integration generations.
 */
export function confirmTerminalApply(input: {
  request: IdeApplyRequest
  ackId?: string
  ackFingerprint?: string
  autoApply: boolean
  now: number
}): TerminalApplyConfirmVerdict {
  return confirmIdeApply(input)
}

// ---------------------------------------------------------------------------
// Flow parity (acceptance: "Core attach/apply flows work in each editor")
// ---------------------------------------------------------------------------

export type TerminalEditorFlowsPlan =
  | { ok: true; flows: TerminalEditorCommand[]; missing: [] }
  | { ok: false; reason: 'unknown-editor' | 'parity-missing' | 'unknown-flow'; missing: string[] }

/**
 * The structural per-editor gate: the client's declared flow ids must
 * cover exactly the M165 commands — a missing id refuses with every
 * missing id named, an unknown declared id refuses outright (no
 * invented flows), an unknown editor refuses before anything else.
 */
export function planTerminalEditorFlows(
  editorId: string,
  declared: readonly string[]
): TerminalEditorFlowsPlan {
  const target = resolveTerminalEditorTarget(editorId)
  if (!target.ok) return { ok: false, reason: 'unknown-editor', missing: [editorId] }
  for (const flow of declared) {
    if (!(TERMINAL_EDITOR_FLOWS as readonly string[]).includes(flow)) {
      return { ok: false, reason: 'unknown-flow', missing: [flow] }
    }
  }
  const missing = (TERMINAL_EDITOR_FLOWS as readonly string[]).filter(
    (required) => !declared.includes(required)
  )
  if (missing.length > 0) {
    return { ok: false, reason: 'parity-missing', missing }
  }
  return { ok: true, flows: [...declared] as TerminalEditorCommand[], missing: [] }
}

// ---------------------------------------------------------------------------
// The client artifacts (scope: "Neovim Lua plugin; Emacs package; Helix
// recipes")
// ---------------------------------------------------------------------------

export interface TerminalEditorClientFile {
  editorId: string
  /** Repo-relative path of the committed thin client. */
  path: string
}

/** The committed thin clients, one per terminal editor. */
export const TERMINAL_EDITOR_CLIENT_FILES: readonly TerminalEditorClientFile[] = [
  { editorId: 'nvim', path: 'editors/nvim/vexel.lua' },
  { editorId: 'emacs', path: 'editors/emacs/vexel.el' },
  { editorId: 'helix', path: 'editors/helix/recipes.md' },
] as const

export type TerminalEditorClientsPlan =
  | { ok: true; flows: TerminalEditorCommand[]; missing: [] }
  | { ok: false; reason: 'unknown-editor' | 'client-missing-flows'; missing: string[] }

/**
 * The thin-client drift gate: a client source must mention every M165
 * flow id it exposes — the Lua plugin, the Elisp package and the Helix
 * recipes cannot silently stop declaring a command the engine plans.
 * (The executor still refuses unknown commands fail-closed.)
 */
export function planTerminalEditorClients(
  editorId: string,
  source: string
): TerminalEditorClientsPlan {
  const target = resolveTerminalEditorTarget(editorId)
  if (!target.ok) return { ok: false, reason: 'unknown-editor', missing: [editorId] }
  const missing = (TERMINAL_EDITOR_FLOWS as readonly string[]).filter(
    (flow) => !source.includes(flow)
  )
  if (missing.length > 0) {
    return { ok: false, reason: 'client-missing-flows', missing }
  }
  return { ok: true, flows: [...TERMINAL_EDITOR_FLOWS], missing: [] }
}
