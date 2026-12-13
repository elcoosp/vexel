/**
 * mcp-invocation — the M98 core layer: MCP tools as user-invoked context.
 *
 * M98 (milestones/M98.md): "Let users invoke MCP tools/resources from the
 * palette and insert the results into the composer after review; no
 * background autonomous tool loops."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "`@mcp:` provider with schema-driven argument forms." — the
 *     `@mcp:<server>/<tool>` reference grammar and the JSON-Schema →
 *     argument-form planner are pure and fail-closed; the palette surface
 *     (extension/src/features/mcp-run*.ts) renders this model unchanged.
 *   - "Result preview with size/secret scan and truncation." — the preview
 *     plan is the ONE decision the review pane renders before anything is
 *     inserted; the secret gate rides the M18 engine (`applySecretPolicy`,
 *     the same single decision every outbound path calls) and the default
 *     mode is `redact` (strictly safer than the M18 `warn` default: tool
 *     output is the least trusted text in the product — prompt injection
 *     is the documented M98 risk).
 *   - "Insert as attachment or inline with provenance header." — every
 *     composer body (attachment or inline) starts with the provenance
 *     header line naming server, tool, timestamp and duration; the header
 *     line is structurally unforgeable by tool output (hostile names are
 *     flattened, and the body is fenced below the header).
 *   - "Remember frequent invocations as shortcuts." — the frecency ledger
 *     is bounded and METADATA-ONLY: server/tool names, counts, timestamps.
 *     No tool output, no arguments, no results ever enter the ledger.
 *   - "Error handling and retries." — the failure taxonomy classifies the
 *     wire answers honestly (grant denials are FINAL; transport/timeout
 *     failures may retry) and the retry plan is a bounded ladder the
 *     caller drives — there is no scheduler here, which is the structural
 *     form of the "no background autonomous tool loops" goal.
 *
 * ROADMAP.md §14 / M98 acceptance criteria (quoted where enforced):
 *   - "Every invocation is user-initiated." — this module executes
 *     nothing: every export is a pure planner over an explicit caller
 *     intent. The surface fires on a user press; a retry only happens
 *     when the caller asks for attempt N+1.
 *   - "Results pass secret scan before insert." — the preview plan never
 *     returns insertable text that still carries a finding under `redact`,
 *     and `block` returns EMPTY content (the M18 structural guarantee).
 *   - "Provenance recorded in the attachment header." — pinned by the
 *     header-prefix contract and the unforgeability test.
 *
 * Pure, zero-dependency on node/browser APIs (the "boring, testable core"
 * principle): the same planners run in the extension, in tests and in the
 * examples on Node.
 */
import { fence } from './fence.ts'
import { applySecretPolicy, type SecretMode } from './secrets.ts'
import { estimateTokens } from './tokens.ts'

// ---------------------------------------------------------------------------
// The `@mcp:` reference grammar (the provider root the palette types into)
// ---------------------------------------------------------------------------

/** The palette trigger prefix for the MCP provider. */
export const MCP_INVOCATION_PREFIX = '@mcp:'

/** One parsed invocation target: the server and the tool (either may be empty at the root). */
export interface McpInvocationRef {
  readonly server: string
  readonly tool: string
}

export type McpInvocationRefResult =
  | { readonly ok: true; readonly ref: McpInvocationRef; readonly query: string }
  | { readonly ok: false; readonly reason: string }

/** Kebab ids only — the same vocabulary the MCP server config uses (M97). */
const ID_RE = /^[a-z0-9][a-z0-9-]*$/

/**
 * Parse one `@mcp:` reference the palette trigger produced:
 *   - `@mcp:`                     → the provider root (list servers)
 *   - `@mcp:fs`                   → server-level (list its tools)
 *   - `@mcp:fs big repo`          → server-level with a query tail
 *   - `@mcp:fs/read-file`         → one tool
 *   - `@mcp:fs/read-file big repo` → one tool plus the free query tail
 * Anything else is refused (never guessed): a missing/foreign prefix, an
 * empty server when a tool is named, an empty tool segment after the
 * slash, or a non-kebab id.
 */
export function parseMcpInvocationRef(raw: string): McpInvocationRefResult {
  if (!raw.startsWith(MCP_INVOCATION_PREFIX)) {
    return {
      ok: false,
      reason: 'reference must start with ' + JSON.stringify(MCP_INVOCATION_PREFIX),
    }
  }
  const rest = raw.slice(MCP_INVOCATION_PREFIX.length)
  const space = rest.search(/\s/)
  const target = space === -1 ? rest : rest.slice(0, space)
  const query = space === -1 ? '' : rest.slice(space + 1).trim()
  const slash = target.indexOf('/')
  const server = slash === -1 ? target : target.slice(0, slash)
  const tool = slash === -1 ? '' : target.slice(slash + 1)
  if (server === '' && tool !== '') {
    return {
      ok: false,
      reason: 'a tool reference requires a server (got ' + JSON.stringify(target) + ')',
    }
  }
  if (server !== '' && !ID_RE.test(server)) {
    return { ok: false, reason: 'server must be a kebab id, got ' + JSON.stringify(server) }
  }
  if (slash !== -1 && tool === '') {
    return { ok: false, reason: 'the tool segment after "/" is empty' }
  }
  if (tool !== '' && !ID_RE.test(tool)) {
    return { ok: false, reason: 'tool must be a kebab id, got ' + JSON.stringify(tool) }
  }
  return { ok: true, ref: { server, tool }, query }
}

// ---------------------------------------------------------------------------
// Schema-driven argument forms (JSON Schema → renderable fields)
// ---------------------------------------------------------------------------

export interface McpArgumentField {
  readonly name: string
  readonly kind: 'string' | 'number' | 'boolean' | 'enum' | 'json'
  readonly required: boolean
  readonly description: string
  readonly options: readonly string[]
  readonly default: string | number | boolean | null
}

export type McpArgumentFormResult =
  | { readonly ok: true; readonly fields: readonly McpArgumentField[] }
  | { readonly ok: false; readonly reason: string }

/** The bounded form the surface renders — an oversized schema refuses. */
export const MCP_ARGUMENT_FIELDS_MAX = 16
export const MCP_ARGUMENT_ENUM_MAX = 32

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function primitiveDefault(value: unknown): string | number | boolean | null {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  return null
}

/**
 * Plan the argument form for one tool's `inputSchema`. An absent schema or
 * an object schema with no properties means "no arguments". Unsupported
 * property types (object/array) render as an editable `json` field the
 * submit path validates — the form never guesses a structure it does not
 * understand. A non-object schema (array, string, …) refuses: there is no
 * honest form for it.
 */
export function planArgumentForm(inputSchema: unknown): McpArgumentFormResult {
  if (inputSchema === undefined || inputSchema === null) {
    return { ok: true, fields: [] }
  }
  if (!isRecord(inputSchema)) {
    return { ok: false, reason: 'inputSchema must be a JSON Schema object' }
  }
  if (inputSchema['type'] !== undefined && inputSchema['type'] !== 'object') {
    return {
      ok: false,
      reason: 'inputSchema must describe an object, got ' + JSON.stringify(inputSchema['type']),
    }
  }
  const properties = inputSchema['properties']
  if (properties === undefined) return { ok: true, fields: [] }
  if (!isRecord(properties)) {
    return { ok: false, reason: 'inputSchema.properties must be an object' }
  }
  const names = Object.keys(properties)
  if (names.length > MCP_ARGUMENT_FIELDS_MAX) {
    return {
      ok: false,
      reason:
        'inputSchema carries ' +
        String(names.length) +
        ' properties — at most ' +
        String(MCP_ARGUMENT_FIELDS_MAX) +
        ' render as a form',
    }
  }
  const requiredRaw = inputSchema['required']
  const required = new Set(
    Array.isArray(requiredRaw) ? requiredRaw.filter((r): r is string => typeof r === 'string') : []
  )
  const fields: McpArgumentField[] = []
  for (const name of names) {
    const prop = properties[name]
    if (!isRecord(prop)) {
      return { ok: false, reason: 'property ' + JSON.stringify(name) + ' must be an object' }
    }
    const description = typeof prop['description'] === 'string' ? prop['description'] : ''
    const type = prop['type']
    let kind: McpArgumentField['kind']
    let options: readonly string[] = []
    if (type === 'string') {
      const enumRaw = prop['enum']
      if (Array.isArray(enumRaw)) {
        if (enumRaw.length > MCP_ARGUMENT_ENUM_MAX) {
          return {
            ok: false,
            reason:
              'enum on ' +
              JSON.stringify(name) +
              ' exceeds ' +
              String(MCP_ARGUMENT_ENUM_MAX) +
              ' options',
          }
        }
        if (enumRaw.every((o) => typeof o === 'string')) {
          kind = 'enum'
          options = enumRaw as string[]
        } else {
          kind = 'json'
        }
      } else {
        kind = 'string'
      }
    } else if (type === 'number' || type === 'integer') {
      kind = 'number'
    } else if (type === 'boolean') {
      kind = 'boolean'
    } else {
      kind = 'json'
    }
    fields.push({
      name,
      kind,
      required: required.has(name),
      description,
      options,
      default: primitiveDefault(prop['default']),
    })
  }
  return { ok: true, fields }
}

// ---------------------------------------------------------------------------
// Result preview — size, secret scan, truncation (the review-pane model)
// ---------------------------------------------------------------------------

/** The default insertable-result ceiling (chars) before honest truncation. */
export const MCP_RESULT_MAX_CHARS = 20_000
/** The default review-pane window (chars). */
export const MCP_PREVIEW_CHARS = 600
/** The honest truncation marker (the M47 convention). */
export const MCP_TRUNCATION_MARKER = '…'

export interface McpSecretFinding {
  readonly ruleId: string
  readonly line: number
  readonly col: number
  readonly preview: string
  readonly length: number
}

export interface McpResultPreview {
  /** False when the tool answered isError — the pane says so, never hides it. */
  readonly ok: boolean
  /** The policy-processed FULL text (what would be inserted). */
  readonly text: string
  /** The truncated review-pane window. */
  readonly previewText: string
  readonly truncated: boolean
  readonly sizeBytes: number
  readonly tokensEst: number
  readonly findings: readonly McpSecretFinding[]
  /** The M18 policy action: 'insert' | 'redacted' | 'blocked' (pass → insert). */
  readonly action: 'insert' | 'redacted' | 'blocked'
  /** The block/redact reason for the pane (plain language, honest). */
  readonly reason: string
}

/**
 * Plan the review-pane model for one tool result. The secret gate is the
 * M18 single decision (`applySecretPolicy`); the default mode is `redact`
 * because tool output is untrusted text (the prompt-injection risk the
 * milestone names). Truncation happens AFTER the secret gate so a
 * redaction never pushes content past the ceiling unseen, and the marker
 * carries the honest shape (`…`).
 */
export function planMcpResultPreview(input: {
  text: string
  isError: boolean
  /** Defaults to 'redact' — "Results pass secret scan before insert." */
  secretMode?: SecretMode
  maxChars?: number
  previewChars?: number
}): McpResultPreview {
  const maxChars = Math.max(1, Math.floor(input.maxChars ?? MCP_RESULT_MAX_CHARS))
  const previewChars = Math.max(1, Math.floor(input.previewChars ?? MCP_PREVIEW_CHARS))
  const mode: SecretMode = input.secretMode ?? 'redact'
  const policy = applySecretPolicy(input.text, mode)
  const action: McpResultPreview['action'] =
    policy.action === 'blocked' ? 'blocked' : policy.action === 'redacted' ? 'redacted' : 'insert'
  let text = policy.content
  if (text.length > maxChars) {
    // The marker counts INTO the ceiling: the insertable payload is never
    // longer than maxChars, marker included.
    text =
      text.slice(0, Math.max(0, maxChars - MCP_TRUNCATION_MARKER.length)) + MCP_TRUNCATION_MARKER
  }
  const previewSource = action === 'blocked' ? '' : text
  const truncated =
    policy.action !== 'blocked' &&
    (policy.content.length > maxChars || previewSource.length > previewChars)
  const previewText =
    previewSource.length > previewChars
      ? previewSource.slice(0, previewChars) + MCP_TRUNCATION_MARKER
      : previewSource
  const findings: readonly McpSecretFinding[] = policy.findings
  let reason = ''
  if (action === 'blocked') {
    reason =
      'the secret scan blocked this result (' +
      String(findings.length) +
      ' finding(s)); nothing is inserted'
  } else if (action === 'redacted') {
    reason = String(policy.redactedCount ?? findings.length) + ' secret(s) redacted before insert'
  }
  return {
    ok: !input.isError,
    text: action === 'blocked' ? '' : text,
    previewText,
    truncated: action !== 'blocked' && truncated,
    sizeBytes: new TextEncoder().encode(input.text).length,
    tokensEst: estimateTokens(input.text),
    findings,
    action,
    reason,
  }
}

// ---------------------------------------------------------------------------
// Provenance header + composers (attachment / inline)
// ---------------------------------------------------------------------------

/** The first line of every composed MCP result body. */
export const MCP_PROVENANCE_HEADER_PREFIX = '### MCP tool result'

export interface McpProvenance {
  readonly server: string
  readonly tool: string
  /** ISO timestamp of the invocation. */
  readonly calledAt: string
  readonly durationMs: number
  /** Whether the payload below the header was truncated. */
  readonly truncated: boolean
}

function flattenHeaderField(value: string): string {
  // A hostile tool/server name must never be able to forge additional
  // provenance header lines inside the header itself.
  return value.replaceAll(/[\r\n]+/g, ' ')
}

/**
 * The provenance header line. Format (ADR 0087):
 * `### MCP tool result: <server>/<tool> · <ISO> · <duration> ms · user-invoked`
 * plus the honest ` · truncated` suffix when the payload was cut.
 */
export function buildMcpProvenanceHeader(p: McpProvenance): string {
  const parts = [
    MCP_PROVENANCE_HEADER_PREFIX +
      ': ' +
      flattenHeaderField(p.server) +
      '/' +
      flattenHeaderField(p.tool),
    p.calledAt,
    String(p.durationMs) + ' ms',
    'user-invoked',
  ]
  if (p.truncated) parts.push('truncated')
  return parts.join(' · ')
}

function safeLabelPart(value: string): string {
  return value.replaceAll(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '')
}

export interface McpAttachment {
  /** The full composer body (header + fenced payload). */
  readonly body: string
  /** The attachment label (the chip / file name). */
  readonly label: string
}

/**
 * Compose the ATTACHMENT body: the provenance header, then the payload in
 * a fence (core `fence` picks a safe fence run for arbitrary content).
 */
export function composeMcpAttachment(input: {
  provenance: McpProvenance
  text: string
}): McpAttachment {
  const header = buildMcpProvenanceHeader(input.provenance)
  const label =
    'mcp-' +
    safeLabelPart(input.provenance.server) +
    '-' +
    safeLabelPart(input.provenance.tool) +
    '.md'
  return {
    body: header + '\n\n' + fence(input.text),
    label,
  }
}

/**
 * Compose the INLINE body: the provenance header, a blank line, then the
 * payload fenced inline (the composer text path).
 */
export function composeMcpInline(input: { provenance: McpProvenance; text: string }): string {
  return buildMcpProvenanceHeader(input.provenance) + '\n\n' + fence(input.text)
}

// ---------------------------------------------------------------------------
// Frequent-invocation shortcuts (bounded, metadata-only ledger)
// ---------------------------------------------------------------------------

export const MCP_INVOCATIONS_SCHEMA = 'vexel.mcp-invocations/v1'
/** The ledger cap — recording past the cap evicts the coldest entry. */
export const MCP_INVOCATIONS_MAX = 24

export interface McpInvocationShortcut {
  readonly server: string
  readonly tool: string
  readonly count: number
  /** Epoch ms of the last use. */
  readonly lastUsedAt: number
}

export interface McpInvocationLedger {
  readonly entries: readonly McpInvocationShortcut[]
}

/** The empty ledger. */
export function emptyInvocationLedger(): McpInvocationLedger {
  return { entries: [] }
}

/**
 * Record one invocation (pure): bump the matching entry or append it,
 * evicting the coldest (smallest count, then oldest) when the cap is hit.
 */
export function recordInvocation(
  ledger: McpInvocationLedger,
  server: string,
  tool: string,
  nowMs: number
): McpInvocationLedger {
  const existing = ledger.entries.find((e) => e.server === server && e.tool === tool)
  const updated = existing
    ? { server, tool, count: existing.count + 1, lastUsedAt: nowMs }
    : { server, tool, count: 1, lastUsedAt: nowMs }
  const others = ledger.entries.filter((e) => e !== existing)
  let entries = [...others, updated]
  if (entries.length > MCP_INVOCATIONS_MAX) {
    entries = entries
      .slice()
      .sort((a, b) => (a.count === b.count ? a.lastUsedAt - b.lastUsedAt : a.count - b.count))
      .slice(entries.length - MCP_INVOCATIONS_MAX)
  }
  return { entries }
}

/**
 * The shortcut rows (most frequent first, recency as the tie-break).
 */
export function topInvocationShortcuts(
  ledger: McpInvocationLedger,
  limit = 4
): readonly McpInvocationShortcut[] {
  return ledger.entries
    .slice()
    .sort((a, b) => (b.count === a.count ? b.lastUsedAt - a.lastUsedAt : b.count - a.count))
    .slice(0, Math.max(0, limit))
}

/**
 * Parse the persisted ledger fail-closed: any shape violation (bad JSON,
 * wrong schema marker, non-object entries) yields the EMPTY ledger — a
 * corrupted cache never breaks the provider.
 */
export function parseInvocationLedger(raw: string): McpInvocationLedger {
  if (raw.trim() === '') return { entries: [] }
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return { entries: [] }
  }
  if (
    !isRecord(doc) ||
    doc['schema'] !== MCP_INVOCATIONS_SCHEMA ||
    !Array.isArray(doc['entries'])
  ) {
    return { entries: [] }
  }
  const entries: McpInvocationShortcut[] = []
  for (const item of doc['entries']) {
    if (
      !isRecord(item) ||
      typeof item['server'] !== 'string' ||
      typeof item['tool'] !== 'string' ||
      !ID_RE.test(item['server']) ||
      !ID_RE.test(item['tool']) ||
      typeof item['count'] !== 'number' ||
      !Number.isFinite(item['count']) ||
      item['count'] < 1 ||
      typeof item['lastUsedAt'] !== 'number' ||
      !Number.isFinite(item['lastUsedAt']) ||
      item['lastUsedAt'] < 0
    ) {
      continue
    }
    entries.push({
      server: item['server'],
      tool: item['tool'],
      count: Math.floor(item['count']),
      lastUsedAt: Math.floor(item['lastUsedAt']),
    })
  }
  return { entries: entries.slice(0, MCP_INVOCATIONS_MAX) }
}

/** Serialize the ledger in its storage envelope (deterministic order). */
export function serializeInvocationLedger(ledger: McpInvocationLedger): string {
  const entries = ledger.entries
    .slice()
    .sort((a, b) =>
      a.server === b.server ? (a.tool < b.tool ? -1 : 1) : a.server < b.server ? -1 : 1
    )
  return JSON.stringify({ schema: MCP_INVOCATIONS_SCHEMA, entries })
}

// ---------------------------------------------------------------------------
// Error handling + retries (the bounded, caller-driven ladder)
// ---------------------------------------------------------------------------

export type McpFailureKind = 'transport' | 'timeout' | 'protocol' | 'grant' | 'tool' | 'unknown'

export interface McpFailureClassification {
  readonly kind: McpFailureKind
  /** Whether the caller MAY plan a retry (grant/protocol/tool refusals are final). */
  readonly retryable: boolean
  readonly reason: string
}

const RETRYABLE_CODE_PREFIXES = ['E_CONNECT', 'E_IO', 'E_TIMEOUT'] as const
const FINAL_GRANT_CODES = ['E_GRANT', 'E_DENIED', 'E_CAPABILITY', 'E_TRUST', 'E_LOCKED'] as const

/**
 * Classify one failure honestly. A grant/policy refusal is FINAL (a retry
 * would nag the permission prompt the user just answered); transport and
 * timeout failures may retry; a tool that answered isError is a tool-level
 * failure (the payload is the answer, not a transport fault).
 */
export function classifyMcpFailure(input: {
  ok?: boolean
  isError?: boolean
  error?: { code?: string; message?: string }
  reason?: string
}): McpFailureClassification {
  if (input.ok === true) {
    if (input.isError === true) {
      return {
        kind: 'tool',
        retryable: false,
        reason: input.reason ?? 'the tool reported an error result',
      }
    }
    return { kind: 'unknown', retryable: false, reason: 'no failure to classify' }
  }
  const code = input.error?.code ?? ''
  const message = (input.error?.message ?? input.reason ?? '').toLowerCase()
  if ((FINAL_GRANT_CODES as readonly string[]).includes(code)) {
    return { kind: 'grant', retryable: false, reason: input.error?.message ?? code }
  }
  if (code === 'E_INVALID' || code === 'E_NOT_FOUND') {
    return {
      kind: 'protocol',
      retryable: false,
      reason: input.error?.message ?? code,
    }
  }
  if (
    message.includes('timed out') ||
    (RETRYABLE_CODE_PREFIXES as readonly string[]).includes(code)
  ) {
    return {
      kind: message.includes('timed out') ? 'timeout' : 'transport',
      retryable: true,
      reason: input.error?.message ?? input.reason ?? code,
    }
  }
  if (message.includes('transport') || message.includes('spawn') || message.includes('exited')) {
    return {
      kind: 'transport',
      retryable: true,
      reason: input.error?.message ?? input.reason ?? '',
    }
  }
  return {
    kind: 'unknown',
    retryable: false,
    reason: input.error?.message ?? input.reason ?? code,
  }
}

/** The bounded retry ladder: 500 ms → 1 s → 2 s, then exhausted. */
export const MCP_RETRY_MAX_ATTEMPTS = 3
export const MCP_RETRY_BASE_MS = 500

export interface McpRetryPlan {
  /** The 1-based attempt the caller wants to make next. */
  readonly attempt: number
  readonly delayMs: number
  readonly exhausted: boolean
}

/**
 * Plan retry `attempt` (1-based). Deterministic (jitterRatio 0): 500 ms,
 * 1 s, 2 s — past the ceiling the plan is `exhausted` with delay 0 and the
 * caller reports the failure. THE CALLER drives the ladder; nothing here
 * schedules work (the no-autonomous-loop rule).
 */
export function planMcpRetry(attempt: number): McpRetryPlan {
  const step = Math.max(1, Math.floor(attempt))
  if (step > MCP_RETRY_MAX_ATTEMPTS) {
    return { attempt: step, delayMs: 0, exhausted: true }
  }
  return { attempt: step, delayMs: MCP_RETRY_BASE_MS * Math.pow(2, step - 1), exhausted: false }
}
