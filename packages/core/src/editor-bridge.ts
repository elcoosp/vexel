/**
 * core/editor-bridge — the M163 editor-integration engine (VS Code flavor,
 * pure half).
 *
 * M163 (milestones/M163.md): "Provide a VS Code extension to send
 * selections, diagnostics and diffs to the composer and apply changes
 * from the browser back to the editor."
 *
 * Scope pinned here (quoted verbatim):
 * - "Extension with commands for attach selection/file/diagnostics/diff."
 *   — {@link IDE_ATTACH_COMMANDS} is the command vocabulary and
 *   {@link parseIdeCommandParams} the fail-closed per-command grammar.
 * - "Apply-from-browser through the companion with confirmation in
 *   editor." — {@link planIdeApplyRequest} is the browser-side request
 *   plan and {@link confirmIdeApply} the editor-side ack gate.
 * - "Workspace sync with Vexel workspaces and policies." —
 *   {@link planWorkspaceSync} maps editor folders onto the M16 registry.
 * - "Telemetry-free diagnostics." — the diagnostics grammar refuses
 *   identity-shaped fields by name (machineId / sessionId / installId /
 *   telemetry / analytics) before any unknown-key answer.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 * - "Round trip editor → browser → editor works with confirmation." —
 *   plan → confirm with id + fingerprint is the full cycle.
 * - "No apply without editor-side acknowledgment (setting)." — the
 *   editor.autoApply setting is the ONLY bypass and the verdict records
 *   which ack path fired.
 * - "Works on VS Code and forks." — {@link EDITOR_TARGETS} carries the
 *   fork vocabulary over ONE shared extension-host contract.
 *
 * Risk mitigation kept structural ("thin client over the companion
 * protocol"): {@link planIdeAttach} plans the four commands onto the
 * EXISTING M146 wire methods — automation.attach for files,
 * automation.insert for the composed payload — so there is no second
 * page executor and no send path (the M96/M146 guardrails still apply).
 *
 * Pure logic only: no node imports, no DOM, no network — the companion
 * session and the page executor are caller seams.
 */

import { fence } from './fence.ts'
import { estimateTokens } from './tokens.ts'
import { fnv1a64Hex } from './repo-map.ts'
import { AUTOMATION_API_LIMITS } from './public-api.ts'

// ---------------------------------------------------------------------------
// The attach command vocabulary (scope: "commands for attach
// selection/file/diagnostics/diff")
// ---------------------------------------------------------------------------

/** The M163 editor attach commands — the composer never auto-sends. */
export const IDE_ATTACH_COMMANDS = [
  'attach-selection',
  'attach-file',
  'attach-diagnostics',
  'attach-diff',
] as const

export type IdeAttachCommand = (typeof IDE_ATTACH_COMMANDS)[number]

export type IdeCommandVerdict =
  | { ok: true; command: IdeAttachCommand }
  | { ok: false; reason: 'unknown-command' | 'send-refused' }

/**
 * The command guardrail, mirroring the M146 discipline: the vocabulary is
 * checked FIRST and a send-shaped name is refused with its own reason so
 * the wire can distinguish a typo from the thing that must never exist.
 */
export function resolveIdeCommand(name: string): IdeCommandVerdict {
  const normalized = name.trim()
  if ((IDE_ATTACH_COMMANDS as readonly string[]).includes(normalized)) {
    return { ok: true, command: normalized as IdeAttachCommand }
  }
  if (/\bsend|submit|press|enter\b/i.test(normalized)) {
    return { ok: false, reason: 'send-refused' }
  }
  return { ok: false, reason: 'unknown-command' }
}

// ---------------------------------------------------------------------------
// The editor targets (acceptance: "Works on VS Code and forks")
// ---------------------------------------------------------------------------

export interface EditorTarget {
  id: string
  name: string
  /** All members speak the same extension-host contract. */
  family: 'vscode'
  /** The one contract tag every family member is served through. */
  extensionHostContract: string
}

/** The VS Code family: the editor and its protocol-compatible forks. */
export const EDITOR_TARGETS: readonly EditorTarget[] = [
  {
    id: 'vscode',
    name: 'Visual Studio Code',
    family: 'vscode',
    extensionHostContract: 'extension-host/v1',
  },
  {
    id: 'vscodium',
    name: 'VSCodium',
    family: 'vscode',
    extensionHostContract: 'extension-host/v1',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    family: 'vscode',
    extensionHostContract: 'extension-host/v1',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    family: 'vscode',
    extensionHostContract: 'extension-host/v1',
  },
] as const

export type EditorTargetVerdict =
  | { ok: true; target: EditorTarget }
  | { ok: false; reason: 'unknown-editor' }

/** Fail-closed target resolution — an unknown editor id is refused. */
export function resolveEditorTarget(id: string): EditorTargetVerdict {
  const target = EDITOR_TARGETS.find((t) => t.id === id.trim())
  return target !== undefined ? { ok: true, target } : { ok: false, reason: 'unknown-editor' }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const EDITOR_BRIDGE_LIMITS = {
  /** Max selected-text characters carried in one payload. */
  maxSelectionChars: 20_000,
  /** Max diagnostics per attach-diagnostics command. */
  maxDiagnostics: 50,
  /** Max characters per diagnostic message. */
  maxDiagnosticMessageChars: 500,
  /** Max characters per diagnostic source tag. */
  maxDiagnosticSourceChars: 100,
  /** Max files in one apply request. */
  maxApplyFiles: 32,
  /** Max combined base+head bytes in one apply request. */
  maxApplyBytes: 512 * 1024,
  /** Max apply summary characters. */
  maxApplySummaryChars: 500,
  /** How long an apply request waits for the editor ack. */
  applyAckTtlMs: 120_000,
  /** Max editor folders in one sync plan. */
  maxSyncFolders: 16,
  /** Max note characters on attach-file. */
  maxNoteChars: 500,
} as const

// ---------------------------------------------------------------------------
// The per-command params (fail-closed)
// ---------------------------------------------------------------------------

export interface IdeSelectionParams {
  path: string
  /** 0-based editor position (the VS Code Position shape). */
  start: { line: number; character: number }
  end: { line: number; character: number }
  text: string
}

export interface IdeFileParams {
  path: string
  note?: string
}

export type IdeDiagnosticSeverity = 'error' | 'warning' | 'info'

export interface IdeDiagnosticItem {
  severity: IdeDiagnosticSeverity
  path: string
  /** 0-based editor line. */
  line: number
  message: string
  source?: string
}

export interface IdeDiagnosticsParams {
  diagnostics: IdeDiagnosticItem[]
}

export type IdeDiffMode = 'unstaged' | 'staged' | 'range'

export interface IdeDiffParams {
  path: string
  mode: IdeDiffMode
  /** Required for mode 'range' (the non-HEAD comparison endpoint). */
  ref?: string
}

export type IdeCommandParams =
  | { command: 'attach-selection'; selection: IdeSelectionParams }
  | { command: 'attach-file'; file: IdeFileParams }
  | { command: 'attach-diagnostics'; diagnostics: IdeDiagnosticsParams }
  | { command: 'attach-diff'; diff: IdeDiffParams }

export type IdeParamsResult = { ok: true; params: IdeCommandParams } | { ok: false; reason: string }

const PATH_MAX = 1_024

/**
 * A workspace-relative path: no absolute paths, no traversal, no control
 * characters — the M16/M17 path discipline (restated locally so the
 * module stays dependency-light).
 */
function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.length > PATH_MAX) return false
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false
  if (p.split('/').includes('..')) return false
  for (const ch of p) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false
    if (code === 0x7f) return false
  }
  return true
}

/** A git ref: word/dot/slash/dash characters, no option shape, no '..'. */
function isSafeRef(ref: string): boolean {
  if (ref.length === 0 || ref.length > 200) return false
  if (ref.startsWith('-') || ref.includes('..')) return false
  return /^[\w./-]+$/.test(ref)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isEditorPosition(v: unknown): v is { line: number; character: number } {
  return (
    isPlainObject(v) &&
    Number.isInteger(v['line']) &&
    (v['line'] as number) >= 0 &&
    Number.isInteger(v['character']) &&
    (v['character'] as number) >= 0 &&
    Object.keys(v).length === 2
  )
}

function positionAfter(
  a: { line: number; character: number },
  b: { line: number; character: number }
): boolean {
  return a.line > b.line || (a.line === b.line && a.character > b.character)
}

/**
 * "Telemetry-free diagnostics" — the identity-shaped field names that are
 * refused BY NAME (their own reason, not a generic unknown-key answer) at
 * any object level, so a diagnostics payload can never carry a machine,
 * session or analytics identifier.
 */
const TELEMETRY_KEY_RE = /^(machineId|sessionId|installId|telemetry|analytics)$/i

function hasTelemetryKey(value: Record<string, unknown>): boolean {
  for (const key of Object.keys(value)) {
    if (TELEMETRY_KEY_RE.test(key)) return true
    const nested = value[key]
    if (isPlainObject(nested) && hasTelemetryKey(nested)) return true
    if (Array.isArray(nested)) {
      for (const item of nested) {
        if (isPlainObject(item) && hasTelemetryKey(item)) return true
      }
    }
  }
  return false
}

const DIAGNOSTIC_SEVERITIES: readonly IdeDiagnosticSeverity[] = ['error', 'warning', 'info']
const DIFF_MODES: readonly IdeDiffMode[] = ['unstaged', 'staged', 'range']

/** Parse the attach command params fail-closed, one named reason per refusal. */
export function parseIdeCommandParams(command: IdeAttachCommand, value: unknown): IdeParamsResult {
  if (!isPlainObject(value)) return { ok: false, reason: 'params must be an object' }
  if (hasTelemetryKey(value)) {
    return { ok: false, reason: 'telemetry-field-refused' }
  }
  if (command === 'attach-selection') {
    const path = value['path']
    if (typeof path !== 'string' || !isSafeRelativePath(path)) {
      return { ok: false, reason: 'path must be a workspace-relative path' }
    }
    if (!isEditorPosition(value['start']) || !isEditorPosition(value['end'])) {
      return {
        ok: false,
        reason: 'start/end must be {line, character} integers ≥ 0 (the editor Position shape)',
      }
    }
    const start = value['start'] as { line: number; character: number }
    const end = value['end'] as { line: number; character: number }
    if (positionAfter(start, end)) {
      return { ok: false, reason: 'start must not be after end' }
    }
    const text = value['text']
    if (typeof text !== 'string' || text.length === 0) {
      return { ok: false, reason: 'text must be a non-empty string (the selected text)' }
    }
    if (text.length > EDITOR_BRIDGE_LIMITS.maxSelectionChars) {
      return {
        ok: false,
        reason:
          'selection text exceeds ' + String(EDITOR_BRIDGE_LIMITS.maxSelectionChars) + ' chars',
      }
    }
    return {
      ok: true,
      params: { command: 'attach-selection', selection: { path, start, end, text } },
    }
  }
  if (command === 'attach-file') {
    const path = value['path']
    if (typeof path !== 'string' || !isSafeRelativePath(path)) {
      return { ok: false, reason: 'path must be a workspace-relative path' }
    }
    const note = value['note']
    if (note !== undefined) {
      if (typeof note !== 'string' || note.length > EDITOR_BRIDGE_LIMITS.maxNoteChars) {
        return {
          ok: false,
          reason: 'note must be a ≤ ' + String(EDITOR_BRIDGE_LIMITS.maxNoteChars) + ' char string',
        }
      }
      return { ok: true, params: { command: 'attach-file', file: { path, note } } }
    }
    return { ok: true, params: { command: 'attach-file', file: { path } } }
  }
  if (command === 'attach-diagnostics') {
    const list = value['diagnostics']
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, reason: 'diagnostics must be a non-empty array' }
    }
    if (list.length > EDITOR_BRIDGE_LIMITS.maxDiagnostics) {
      return {
        ok: false,
        reason: 'diagnostics exceeds ' + String(EDITOR_BRIDGE_LIMITS.maxDiagnostics) + ' items',
      }
    }
    const items: IdeDiagnosticItem[] = []
    for (const raw of list) {
      if (!isPlainObject(raw)) return { ok: false, reason: 'each diagnostic must be an object' }
      const severity = raw['severity']
      if (
        typeof severity !== 'string' ||
        !DIAGNOSTIC_SEVERITIES.includes(severity as IdeDiagnosticSeverity)
      ) {
        return { ok: false, reason: 'severity must be error|warning|info' }
      }
      const path = raw['path']
      if (typeof path !== 'string' || !isSafeRelativePath(path)) {
        return { ok: false, reason: 'diagnostic path must be a workspace-relative path' }
      }
      const line = raw['line']
      if (!Number.isInteger(line) || (line as number) < 0) {
        return { ok: false, reason: 'diagnostic line must be an integer ≥ 0' }
      }
      const message = raw['message']
      if (typeof message !== 'string' || message.length === 0) {
        return { ok: false, reason: 'diagnostic message must be a non-empty string' }
      }
      if (message.length > EDITOR_BRIDGE_LIMITS.maxDiagnosticMessageChars) {
        return {
          ok: false,
          reason:
            'diagnostic message exceeds ' +
            String(EDITOR_BRIDGE_LIMITS.maxDiagnosticMessageChars) +
            ' chars',
        }
      }
      const item: IdeDiagnosticItem = {
        severity: severity as IdeDiagnosticSeverity,
        path,
        line: line as number,
        message,
      }
      const source = raw['source']
      if (source !== undefined) {
        if (
          typeof source !== 'string' ||
          source.length > EDITOR_BRIDGE_LIMITS.maxDiagnosticSourceChars
        ) {
          return {
            ok: false,
            reason:
              'source must be a ≤ ' +
              String(EDITOR_BRIDGE_LIMITS.maxDiagnosticSourceChars) +
              ' char string',
          }
        }
        item.source = source
      }
      for (const key of Object.keys(raw)) {
        if (
          key !== 'severity' &&
          key !== 'path' &&
          key !== 'line' &&
          key !== 'message' &&
          key !== 'source'
        ) {
          return { ok: false, reason: 'unknown param "' + key + '" for attach-diagnostics' }
        }
      }
      items.push(item)
    }
    return {
      ok: true,
      params: { command: 'attach-diagnostics', diagnostics: { diagnostics: items } },
    }
  }
  // attach-diff
  const path = value['path']
  if (typeof path !== 'string' || !isSafeRelativePath(path)) {
    return { ok: false, reason: 'path must be a workspace-relative path' }
  }
  const mode = value['mode']
  if (typeof mode !== 'string' || !DIFF_MODES.includes(mode as IdeDiffMode)) {
    return { ok: false, reason: 'mode must be unstaged|staged|range' }
  }
  const ref = value['ref']
  if (mode === 'range') {
    if (typeof ref !== 'string' || !isSafeRef(ref)) {
      return { ok: false, reason: 'range mode requires a safe ref (no option shape, no traversal)' }
    }
    return { ok: true, params: { command: 'attach-diff', diff: { path, mode: 'range', ref } } }
  }
  if (ref !== undefined) {
    return { ok: false, reason: 'ref is only valid in range mode' }
  }
  return { ok: true, params: { command: 'attach-diff', diff: { path, mode: mode as IdeDiffMode } } }
}

// ---------------------------------------------------------------------------
// Payload composition + the thin-client wire plan
// ---------------------------------------------------------------------------

const FENCE_LANGS: ReadonlyMap<string, string> = new Map([
  ['ts', 'ts'],
  ['tsx', 'tsx'],
  ['js', 'js'],
  ['jsx', 'jsx'],
  ['mjs', 'js'],
  ['cjs', 'js'],
  ['json', 'json'],
  ['md', 'markdown'],
  ['py', 'python'],
  ['rb', 'ruby'],
  ['rs', 'rust'],
  ['go', 'go'],
  ['java', 'java'],
  ['c', 'c'],
  ['h', 'c'],
  ['cpp', 'cpp'],
  ['hpp', 'cpp'],
  ['cs', 'csharp'],
  ['sh', 'bash'],
  ['bash', 'bash'],
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['toml', 'toml'],
  ['html', 'html'],
  ['css', 'css'],
  ['sql', 'sql'],
])

function langFromPath(path: string): string {
  const dot = path.lastIndexOf('.')
  if (dot === -1) return ''
  const ext = path.slice(dot + 1).toLowerCase()
  return FENCE_LANGS.get(ext) ?? ''
}

export type ComposeResult =
  | { ok: true; text: string; tokenEstimate: number }
  | { ok: false; reason: string }

/** Compose the composer-ready payload text for a text-shaped command. */
export function composeIdeAttachPayload(
  command: 'attach-selection' | 'attach-diagnostics' | 'attach-diff',
  value: unknown
): ComposeResult {
  const parsed = parseIdeCommandParams(command, value)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  let text: string
  if (parsed.params.command === 'attach-selection') {
    const { path, start, end, text: selected } = parsed.params.selection
    const header =
      '### Selection — ' +
      path +
      ' (L' +
      String(start.line + 1) +
      '-L' +
      String(end.line + 1) +
      ')\n'
    text = header + '\n' + fence(selected, langFromPath(path)) + '\n'
  } else if (parsed.params.command === 'attach-diagnostics') {
    const items = parsed.params.diagnostics.diagnostics
    const header = '### Diagnostics (' + String(items.length) + ')\n'
    const lines = items.map((d) => {
      const src = d.source !== undefined ? ' (' + d.source + ')' : ''
      return '- ' + d.severity + ' ' + d.path + ' L' + String(d.line + 1) + ' — ' + d.message + src
    })
    text = header + '\n' + lines.join('\n') + '\n'
  } else if (parsed.params.command === 'attach-diff') {
    const { path, mode, ref } = parsed.params.diff
    const header = '### Diff — ' + path + ' (' + mode + ')\n'
    const provenance =
      mode === 'range'
        ? 'Provenance: diff range against ref ' + ref + '.'
        : 'Provenance: working tree ' + (mode === 'staged' ? 'index' : 'working tree') + ' vs HEAD.'
    text = header + '\n' + provenance + '\n'
  } else {
    return { ok: false, reason: 'attach-file has no text payload (it rides automation.attach)' }
  }
  if (text.length > AUTOMATION_API_LIMITS.maxInsertChars) {
    return {
      ok: false,
      reason:
        'payload exceeds the ' + String(AUTOMATION_API_LIMITS.maxInsertChars) + ' char insert cap',
    }
  }
  return { ok: true, text, tokenEstimate: estimateTokens(text) }
}

export interface IdeWireCall {
  method: 'automation.attach' | 'automation.insert'
  params: Record<string, unknown>
}

export type IdeAttachPlan =
  | { ok: true; wire: IdeWireCall; payloadTokens?: number }
  | { ok: false; reason: string }

/**
 * The thin-client plan: each command lands on the EXISTING M146 wire
 * methods (files ride automation.attach, composed payloads ride
 * automation.insert with position append). No send path exists — the
 * M146 method vocabulary structurally cannot send.
 */
export function planIdeAttach(command: string, value: unknown): IdeAttachPlan {
  const verdict = resolveIdeCommand(command)
  if (!verdict.ok) return { ok: false, reason: verdict.reason }
  const parsed = parseIdeCommandParams(verdict.command, value)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  if (parsed.params.command === 'attach-file') {
    const { path, note } = parsed.params.file
    const params: Record<string, unknown> = { paths: [path] }
    if (note !== undefined) params['note'] = note
    return { ok: true, wire: { method: 'automation.attach', params } }
  }
  if (parsed.params.command === 'attach-selection') {
    const composed = composeIdeAttachPayload('attach-selection', value)
    if (!composed.ok) return { ok: false, reason: composed.reason }
    return {
      ok: true,
      wire: { method: 'automation.insert', params: { text: composed.text, position: 'append' } },
      payloadTokens: composed.tokenEstimate,
    }
  }
  if (parsed.params.command === 'attach-diagnostics') {
    const composed = composeIdeAttachPayload('attach-diagnostics', value)
    if (!composed.ok) return { ok: false, reason: composed.reason }
    return {
      ok: true,
      wire: { method: 'automation.insert', params: { text: composed.text, position: 'append' } },
      payloadTokens: composed.tokenEstimate,
    }
  }
  const composed = composeIdeAttachPayload('attach-diff', value)
  if (!composed.ok) return { ok: false, reason: composed.reason }
  return {
    ok: true,
    wire: { method: 'automation.insert', params: { text: composed.text, position: 'append' } },
    payloadTokens: composed.tokenEstimate,
  }
}

// ---------------------------------------------------------------------------
// The apply round trip (browser → editor ack → write)
// ---------------------------------------------------------------------------

export interface IdeApplyFile {
  path: string
  base: string
  head: string
}

export interface IdeApplyRequest {
  id: string
  workspace: string
  files: IdeApplyFile[]
  summary?: string
  /** FNV-1a 64 over the canonical request bytes (the M147 shape). */
  fingerprint: string
  createdAt: number
  expiresAt: number
}

export type IdeApplyPlan =
  | { ok: true; request: IdeApplyRequest }
  | {
      ok: false
      reason:
        | 'untrusted-workspace'
        | 'no-files'
        | 'too-many-files'
        | 'unsafe-path'
        | 'apply-too-large'
        | 'bad-summary'
    }

let applyRequestSeq = 0

/**
 * The browser-side apply plan: the extension's apply flow (M17/M54/M82)
 * targets an editor-connected workspace — this produces the request the
 * editor polls for, acknowledges and only then lets execute. An
 * untrusted workspace (the M16 ledger row) is refused before anything
 * else is even validated.
 */
export function planIdeApplyRequest(
  input: {
    workspaceRoot: string
    workspaceTrusted: boolean
    files: readonly IdeApplyFile[]
    summary?: string
  },
  now: number
): IdeApplyPlan {
  if (!input.workspaceTrusted) return { ok: false, reason: 'untrusted-workspace' }
  if (!Array.isArray(input.files) || input.files.length === 0) {
    return { ok: false, reason: 'no-files' }
  }
  if (input.files.length > EDITOR_BRIDGE_LIMITS.maxApplyFiles) {
    return { ok: false, reason: 'too-many-files' }
  }
  let totalBytes = 0
  for (const file of input.files) {
    if (!isPlainObject(file) || typeof file.path !== 'string' || !isSafeRelativePath(file.path)) {
      return { ok: false, reason: 'unsafe-path' }
    }
    if (typeof file.base !== 'string' || typeof file.head !== 'string') {
      return { ok: false, reason: 'unsafe-path' }
    }
    totalBytes += file.base.length + file.head.length
  }
  if (totalBytes > EDITOR_BRIDGE_LIMITS.maxApplyBytes) {
    return { ok: false, reason: 'apply-too-large' }
  }
  if (
    input.summary !== undefined &&
    input.summary.length > EDITOR_BRIDGE_LIMITS.maxApplySummaryChars
  ) {
    return { ok: false, reason: 'bad-summary' }
  }
  applyRequestSeq += 1
  const canonical = JSON.stringify({
    workspace: input.workspaceRoot,
    files: input.files.map((f) => ({ path: f.path, base: f.base, head: f.head })),
  })
  return {
    ok: true,
    request: {
      id: 'ide-apply-' + String(applyRequestSeq),
      workspace: input.workspaceRoot,
      files: input.files.map((f) => ({ path: f.path, base: f.base, head: f.head })),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      fingerprint: fnv1a64Hex(canonical),
      createdAt: now,
      expiresAt: now + EDITOR_BRIDGE_LIMITS.applyAckTtlMs,
    },
  }
}

export type IdeApplyConfirmVerdict =
  | { ok: true; ack: 'editor-confirm' | 'auto-apply-setting' }
  | {
      ok: false
      reason: 'ACK_REQUIRED' | 'FINGERPRINT_MISMATCH' | 'ACK_EXPIRED' | 'ID_MISMATCH'
    }

/**
 * The editor-side ack gate — "No apply without editor-side
 * acknowledgment (setting)." The editor.autoApply setting is the only
 * bypass and the verdict records which ack path fired; expiry is checked
 * first so a stale plan never confirms, and a wrong fingerprint is the
 * M147 stale-plan discipline (the editor acked a different request).
 */
export function confirmIdeApply(input: {
  request: IdeApplyRequest
  ackId?: string
  ackFingerprint?: string
  autoApply: boolean
  now: number
}): IdeApplyConfirmVerdict {
  if (input.now > input.request.expiresAt) return { ok: false, reason: 'ACK_EXPIRED' }
  if (input.autoApply) return { ok: true, ack: 'auto-apply-setting' }
  if (input.ackId === undefined && input.ackFingerprint === undefined) {
    return { ok: false, reason: 'ACK_REQUIRED' }
  }
  if (input.ackId !== input.request.id) return { ok: false, reason: 'ID_MISMATCH' }
  if (input.ackFingerprint !== input.request.fingerprint) {
    return { ok: false, reason: 'FINGERPRINT_MISMATCH' }
  }
  return { ok: true, ack: 'editor-confirm' }
}

// ---------------------------------------------------------------------------
// Workspace sync (scope: "Workspace sync with Vexel workspaces and
// policies")
// ---------------------------------------------------------------------------

export interface WorkspaceSyncRow {
  root: string
  trusted: boolean
}

export type WorkspaceSyncPlan =
  | {
      ok: true
      plan: {
        connected: Array<{ folder: string; workspace: string; trusted: boolean }>
        toRegister: string[]
        untrusted: string[]
      }
    }
  | { ok: false; reason: string }

/**
 * Map the editor's open folders onto the M16 workspace registry: an
 * exact or nested match connects (with the trust state the flows must
 * honor), an unmatched folder is a register suggestion, and a folder
 * that only matches an UNTRUSTED workspace is flagged — the flows stay
 * refused until the user trusts it.
 */
export function planWorkspaceSync(input: {
  editorFolders: readonly string[]
  workspaces: readonly WorkspaceSyncRow[]
}): WorkspaceSyncPlan {
  if (!Array.isArray(input.editorFolders)) {
    return { ok: false, reason: 'editorFolders must be an array' }
  }
  if (input.editorFolders.length > EDITOR_BRIDGE_LIMITS.maxSyncFolders) {
    return {
      ok: false,
      reason: 'editorFolders exceeds ' + String(EDITOR_BRIDGE_LIMITS.maxSyncFolders) + ' entries',
    }
  }
  const connected: Array<{ folder: string; workspace: string; trusted: boolean }> = []
  const toRegister: string[] = []
  const untrusted: string[] = []
  for (const folder of input.editorFolders) {
    if (typeof folder !== 'string' || folder.length === 0) {
      return { ok: false, reason: 'each editor folder must be a non-empty path' }
    }
    const exact = input.workspaces.find((w) => w.root === folder)
    if (exact !== undefined) {
      if (exact.trusted) connected.push({ folder, workspace: exact.root, trusted: true })
      else untrusted.push(folder)
      continue
    }
    const nested = input.workspaces.find((w) => folder.startsWith(w.root + '/'))
    if (nested !== undefined) {
      if (nested.trusted) connected.push({ folder, workspace: nested.root, trusted: true })
      else untrusted.push(folder)
      continue
    }
    toRegister.push(folder)
  }
  return { ok: true, plan: { connected, toRegister, untrusted } }
}

// ---------------------------------------------------------------------------
// Audit targets (the M75 table discipline)
// ---------------------------------------------------------------------------

/**
 * The audit target for the editor-bridge wire methods; null for anything
 * outside the vocabulary. The attach payload TEXT never rides the target
 * (it may carry arbitrary user content the audit timeline must not
 * duplicate) — the target names the command kind or the request id.
 */
export function ideAuditTarget(method: string, params: Record<string, unknown>): string | null {
  if (method === 'ide.attach') {
    const verdict = resolveIdeCommand(
      typeof params['command'] === 'string' ? params['command'] : ''
    )
    return verdict.ok ? 'ide-attach:' + verdict.command.replace('attach-', '') : null
  }
  if (method === 'ide.apply.confirm' || method === 'ide.apply.resolve') {
    const id = typeof params['id'] === 'string' ? params['id'] : ''
    return id !== '' ? 'ide-apply:' + id : null
  }
  return null
}
