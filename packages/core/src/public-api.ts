/**
 * core/public-api — the M146 public API and CLI automation (pure half).
 *
 *   M146 (milestones/M146.md): "Provide a documented automation surface:
 *   a `vexel` CLI controlling the browser session through the companion
 *   (open thread, attach, insert prompt without sending) and a restricted
 *   external messaging API." / "Power users want scripts and editor
 *   integration; the surface must stay human-in-the-loop."
 *
 * Scope pinned here (quoted verbatim):
 * - "CLI commands: `vexel attach`, `vexel insert`, `vexel open`,
 *   `vexel pack`." — {@link planAutomationCli} is the pure verb→wire plan
 *   the CLI executes over the companion socket; `pack` is the two-step
 *   plan (fs.pack then automation.attach).
 * - "Externally connectable messaging restricted to allowlisted extension
 *   IDs with permission prompt." — {@link parseAutomationAllowlist} (the
 *   fail-closed Chrome extension-ID grammar), {@link planExternalCaller}
 *   (unknown callers rejected — "Unknown callers are rejected.") and
 *   {@link planCallerConsent} (the authorize/revoke ceremony the
 *   companion persists).
 * - "No send command (guardrails M96)." — the method vocabulary
 *   structurally contains no send; {@link resolveAutomationMethod} refuses
 *   every send-like name with the named `send-refused` reason
 *   ("Scripts cannot trigger sending."). The M96 page-side gate
 *   (planSend + the trusted-gesture freshness window) stays the ONLY
 *   path a composer send can take.
 * - "Rate limits and auditing." — {@link AutomationRateLimiter} is the
 *   per-caller sliding window ("Rate-limit tests."); the three methods
 *   sit in core/audit-log.ts AUDITED_METHODS and
 *   {@link automationAuditTarget} names their targets.
 * - "Docs and examples." — docs/public-api.md, examples/public-api.mts.
 *
 * Pure logic only: no node imports, no DOM, no network — the socket
 * transport, the consent store and the page executor are caller seams.
 */

// ---------------------------------------------------------------------------
// The method vocabulary (no send, structurally)
// ---------------------------------------------------------------------------

/** The M146 caller-facing automation methods — there is no send method. */
export const AUTOMATION_METHODS = [
  'automation.open',
  'automation.attach',
  'automation.insert',
] as const

export type AutomationMethod = (typeof AUTOMATION_METHODS)[number]

export const AUTOMATION_API_LIMITS = {
  /** Max automation calls per caller inside the sliding window. */
  maxCallsPerMinute: 30,
  /** The sliding window (ms). */
  windowMs: 60_000,
  /** Max inserted text characters per call. */
  maxInsertChars: 200_000,
  /** Max attached paths per call. */
  maxAttachPaths: 16,
  /** Max pending automation requests the daemon holds. */
  maxPending: 32,
  /** How long a pending request waits for the session before it expires. */
  pendingTimeoutMs: 15_000,
  /** Max allowlisted callers. */
  maxCallers: 64,
} as const

export type AutomationMethodVerdict =
  | { ok: true; method: AutomationMethod }
  | { ok: false; reason: 'unknown-method' | 'send-refused' }

/**
 * The send guardrail: the vocabulary is checked BEFORE anything else,
 * and any send-like name is refused with its own named reason so logs
 * can distinguish a missing method (you asked for something that does
 * not exist) and the forbidden one (you asked for the thing that must
 * never exist).
 */
export function resolveAutomationMethod(method: string): AutomationMethodVerdict {
  const normalized = method.trim()
  if ((AUTOMATION_METHODS as readonly string[]).includes(normalized)) {
    return { ok: true, method: normalized as AutomationMethod }
  }
  const sendLike = /\bsend|submit|press|enter\b/i
  if (sendLike.test(normalized) || normalized === '') {
    return { ok: false, reason: 'send-refused' }
  }
  return { ok: false, reason: 'unknown-method' }
}

// ---------------------------------------------------------------------------
// The per-method params (fail-closed)
// ---------------------------------------------------------------------------

export type AutomationParamsResult =
  | { ok: true; params: Record<string, unknown> }
  | { ok: false; reason: string }

const THREAD_ID_MAX = 256
const PATH_MAX = 1_024
const NOTE_MAX = 500
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * A workspace-relative path: no absolute paths, no traversal, no control
 * characters — the M16/M17 path discipline, restated for the automation
 * surface so a caller cannot smuggle an escape through it.
 */
function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.length > PATH_MAX) return false
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false
  if (p.split('/').includes('..')) return false
  for (const ch of p) {
    const code = ch.charCodeAt(0)
    // C0 controls minus tab/lf/cr — spelled without a control-character regex.
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false
    if (code === 0x7f) return false
  }
  return true
}

/** Parse the automation params fail-closed, one named reason per refusal. */
export function parseAutomationParams(
  method: AutomationMethod,
  value: unknown
): AutomationParamsResult {
  if (!isPlainObject(value)) return { ok: false, reason: 'params must be an object' }
  const allowed: Record<AutomationMethod, readonly string[]> = {
    'automation.open': ['threadId', 'url'],
    'automation.attach': ['paths', 'note'],
    'automation.insert': ['text', 'fileRef', 'position'],
  }
  for (const key of Object.keys(value)) {
    if (key.toLowerCase() === 'send' || key.toLowerCase() === 'submit') {
      return { ok: false, reason: 'send-shaped params are refused' }
    }
    if (!allowed[method].includes(key)) {
      return { ok: false, reason: 'unknown param "' + key + '" for ' + method }
    }
  }
  if (method === 'automation.open') {
    const threadId = value['threadId']
    const url = value['url']
    const params: Record<string, unknown> = {}
    if (threadId !== undefined) {
      if (
        typeof threadId !== 'string' ||
        threadId.length === 0 ||
        threadId.length > THREAD_ID_MAX
      ) {
        return { ok: false, reason: 'threadId must be a 1..256 char string' }
      }
      params['threadId'] = threadId
    }
    if (url !== undefined) {
      if (typeof url !== 'string') return { ok: false, reason: 'url must be a string' }
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return { ok: false, reason: 'url must be an absolute http(s) URL' }
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, reason: 'url must be an absolute http(s) URL' }
      }
      params['url'] = url
    }
    if (threadId !== undefined && url !== undefined) {
      return { ok: false, reason: 'open takes threadId or url, not both' }
    }
    return { ok: true, params }
  }
  const params: Record<string, unknown> = {}
  if (method === 'automation.attach') {
    const paths = value['paths']
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.length > AUTOMATION_API_LIMITS.maxAttachPaths
    ) {
      return {
        ok: false,
        reason: 'paths must be 1..' + String(AUTOMATION_API_LIMITS.maxAttachPaths) + ' strings',
      }
    }
    if (!paths.every((p) => typeof p === 'string' && isSafeRelativePath(p))) {
      return { ok: false, reason: 'paths must be workspace-relative (no traversal)' }
    }
    params['paths'] = paths
    const note = value['note']
    if (note !== undefined) {
      if (typeof note !== 'string' || note.length > NOTE_MAX) {
        return { ok: false, reason: 'note must be a ≤ 500 char string' }
      }
      params['note'] = note
    }
    return { ok: true, params }
  }
  // automation.insert
  const text = value['text']
  const fileRef = value['fileRef']
  if (text !== undefined) {
    if (
      typeof text !== 'string' ||
      text.length === 0 ||
      text.length > AUTOMATION_API_LIMITS.maxInsertChars
    ) {
      return {
        ok: false,
        reason: 'text must be 1..' + String(AUTOMATION_API_LIMITS.maxInsertChars) + ' chars',
      }
    }
    params['text'] = text
  }
  if (fileRef !== undefined) {
    if (typeof fileRef !== 'string' || !isSafeRelativePath(fileRef)) {
      return { ok: false, reason: 'fileRef must be a workspace-relative path' }
    }
    params['fileRef'] = fileRef
  }
  if (text === undefined && fileRef === undefined) {
    return { ok: false, reason: 'insert takes text or fileRef' }
  }
  if (text !== undefined && fileRef !== undefined) {
    return { ok: false, reason: 'insert takes text or fileRef, not both' }
  }
  const position = value['position']
  if (position !== undefined) {
    if (position !== 'caret' && position !== 'append') {
      return { ok: false, reason: 'position must be caret|append' }
    }
    params['position'] = position
  }
  return { ok: true, params }
}

// ---------------------------------------------------------------------------
// The caller allowlist and the permission plan
// ---------------------------------------------------------------------------

/** Chrome extension IDs: 32 lowercase letters a..p. */
const EXTENSION_ID_RE = /^[a-p]{32}$/

export type AllowlistResult = { ok: true; callers: string[] } | { ok: false; reason: string }

/** Parse the caller allowlist fail-closed (grammar, cap, dedupe). */
export function parseAutomationAllowlist(value: unknown): AllowlistResult {
  if (!Array.isArray(value)) return { ok: false, reason: 'allowlist must be an array' }
  if (value.length > AUTOMATION_API_LIMITS.maxCallers) {
    return {
      ok: false,
      reason: 'allowlist exceeds ' + String(AUTOMATION_API_LIMITS.maxCallers) + ' callers',
    }
  }
  const callers: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !EXTENSION_ID_RE.test(entry)) {
      return { ok: false, reason: 'each caller must be a 32-char [a-p] extension id' }
    }
    if (!callers.includes(entry)) callers.push(entry)
  }
  return { ok: true, callers }
}

export interface CallerPrompt {
  callerId: string
  /** The human-facing consent copy (the "permission prompt" text). */
  text: string
  /** What the caller may drive once consented. */
  methods: readonly AutomationMethod[]
}

export type ExternalCallerPlan =
  | { ok: true; callerId: string }
  | { ok: false; reason: 'UNKNOWN_CALLER' | 'PERMISSION_REQUIRED'; prompt?: CallerPrompt }

function consentPrompt(callerId: string): CallerPrompt {
  return {
    callerId,
    text:
      'Allow extension ' +
      callerId +
      ' to drive Vexel over the automation API (open thread, attach files, insert prompt text — never send)?',
    methods: AUTOMATION_METHODS,
  }
}

/**
 * The external-caller decision: grammar first (a malformed ID is a
 * spoofing attempt, not a caller), then the allowlist, then consent.
 * "Unknown callers are rejected."
 */
export function planExternalCaller(input: {
  callerId: string
  allowlist: readonly string[]
  consented: readonly string[]
}): ExternalCallerPlan {
  if (!EXTENSION_ID_RE.test(input.callerId)) {
    return { ok: false, reason: 'UNKNOWN_CALLER' }
  }
  if (!input.allowlist.includes(input.callerId)) {
    return { ok: false, reason: 'UNKNOWN_CALLER' }
  }
  if (!input.consented.includes(input.callerId)) {
    return { ok: false, reason: 'PERMISSION_REQUIRED', prompt: consentPrompt(input.callerId) }
  }
  return { ok: true, callerId: input.callerId }
}

export type ConsentPlan =
  | { ok: true; consented: string[] }
  | { ok: false; reason: 'bad-caller' | 'already-consented' | 'not-consented' }

/**
 * The authorize/revoke ceremony: the companion persists the returned
 * list (0600, the M74 policy.json discipline). Authorizing an unknown
 * grammar is refused; revoking an unconsented id is a no-op refusal.
 */
export function planCallerConsent(input: {
  action: 'authorize' | 'revoke'
  callerId: string
  consented: readonly string[]
}): ConsentPlan {
  if (!EXTENSION_ID_RE.test(input.callerId)) return { ok: false, reason: 'bad-caller' }
  if (input.action === 'authorize') {
    if (input.consented.includes(input.callerId)) {
      return { ok: false, reason: 'already-consented' }
    }
    const next = [...input.consented, input.callerId]
    if (next.length > AUTOMATION_API_LIMITS.maxCallers) {
      return { ok: false, reason: 'bad-caller' }
    }
    return { ok: true, consented: next }
  }
  if (!input.consented.includes(input.callerId)) {
    return { ok: false, reason: 'not-consented' }
  }
  return { ok: true, consented: input.consented.filter((c) => c !== input.callerId) }
}

// ---------------------------------------------------------------------------
// The per-caller rate limit (sliding window — the M96 window discipline)
// ---------------------------------------------------------------------------

export type RateVerdict = { ok: true } | { ok: false; retryAfterMs: number }

/** Per-caller sliding-window limiter ("Rate limits"). */
export class AutomationRateLimiter {
  private readonly calls = new Map<string, number[]>()

  trySpend(callerId: string, now: number): RateVerdict {
    const windowMs = AUTOMATION_API_LIMITS.windowMs
    const cap = AUTOMATION_API_LIMITS.maxCallsPerMinute
    const timestamps = (this.calls.get(callerId) ?? []).filter((t) => now - t < windowMs)
    if (timestamps.length >= cap) {
      const oldest = Math.min(...timestamps)
      return { ok: false, retryAfterMs: Math.max(1, oldest + windowMs - now) }
    }
    timestamps.push(now)
    this.calls.set(callerId, timestamps)
    return { ok: true }
  }
}

// ---------------------------------------------------------------------------
// The CLI plan (vexel attach | insert | open | pack)
// ---------------------------------------------------------------------------

export interface CliCall {
  method: string
  params: Record<string, unknown>
}

export interface AutomationCliPlan {
  ok: true
  call: CliCall
  /**
   * The second step for two-step flows (pack → attach). Named `followUp`
   * deliberately: a `then` key makes the plan object THENABLE — awaiting
   * it would recurse into the wire call (unicorn/no-thenable).
   */
  followUp?: CliCall
  json: boolean
}

export type AutomationCliError = { ok: false; error: string; usage: string }

const CLI_USAGE =
  'usage: vexel attach <files...> | vexel insert (--text <s> | --file <p>) | ' +
  'vexel open (--thread <id> | --url <u>) | vexel pack <dir> [--json] — no send command exists (M96 guardrails)'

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
 * The pure CLI plan: verb + args → the wire call(s) the CLI executes.
 * "No send command" is structural — there is no verb that maps to a
 * send-shaped wire call, and the usage line says so.
 */
export function planAutomationCli(argv: readonly string[]): AutomationCliPlan | AutomationCliError {
  const verb = argv[0]?.trim().toLowerCase() ?? ''
  const json = argv.includes('--json')
  if (verb === '') return { ok: false, error: 'no verb given', usage: CLI_USAGE }
  if (verb === 'send' || verb === 'submit') {
    return {
      ok: false,
      error: 'unknown verb "' + verb + '" — scripts cannot trigger sending (M146/M96)',
      usage: CLI_USAGE,
    }
  }
  const args = argv.slice(1)
  if (verb === 'attach') {
    const { rest } = parseFlags(args)
    if (rest.length === 0) return { ok: false, error: 'attach needs file paths', usage: CLI_USAGE }
    const params = parseAutomationParams('automation.attach', { paths: rest })
    if (!params.ok) return { ok: false, error: params.reason, usage: CLI_USAGE }
    return { ok: true, call: { method: 'automation.attach', params: params.params }, json }
  }
  if (verb === 'insert') {
    const { flags } = parseFlags(args)
    if (flags['send'] !== undefined || flags['submit'] !== undefined) {
      return {
        ok: false,
        error: 'insert has no send flag — scripts cannot trigger sending (M146/M96)',
        usage: CLI_USAGE,
      }
    }
    const candidate: Record<string, unknown> = {}
    if (flags['text'] !== undefined) candidate['text'] = flags['text']
    if (flags['file'] !== undefined) candidate['fileRef'] = flags['file']
    if (flags['position'] !== undefined) candidate['position'] = flags['position']
    const params = parseAutomationParams('automation.insert', candidate)
    if (!params.ok) return { ok: false, error: params.reason, usage: CLI_USAGE }
    return { ok: true, call: { method: 'automation.insert', params: params.params }, json }
  }
  if (verb === 'open') {
    const { flags } = parseFlags(args)
    const candidate: Record<string, unknown> = {}
    if (flags['thread'] !== undefined) candidate['threadId'] = flags['thread']
    if (flags['url'] !== undefined) candidate['url'] = flags['url']
    // Human-in-the-loop discipline: an automation action names WHAT it
    // acts on — bare `vexel open` is a usage error, not a guess.
    if (Object.keys(candidate).length === 0) {
      return { ok: false, error: 'open needs --thread <id> or --url <u>', usage: CLI_USAGE }
    }
    const params = parseAutomationParams('automation.open', candidate)
    if (!params.ok) return { ok: false, error: params.reason, usage: CLI_USAGE }
    return { ok: true, call: { method: 'automation.open', params: params.params }, json }
  }
  if (verb === 'pack') {
    const { rest } = parseFlags(args)
    if (rest.length === 0) return { ok: false, error: 'pack needs a directory', usage: CLI_USAGE }
    const dir = rest[0]!
    const attachParams = parseAutomationParams('automation.attach', {
      paths: [dir],
      note: 'packed archive',
    })
    if (!attachParams.ok) return { ok: false, error: attachParams.reason, usage: CLI_USAGE }
    return {
      ok: true,
      call: { method: 'fs.pack', params: { path: dir } },
      followUp: { method: 'automation.attach', params: attachParams.params },
      json,
    }
  }
  return { ok: false, error: 'unknown verb "' + verb + '"', usage: CLI_USAGE }
}

// ---------------------------------------------------------------------------
// Audit targets (the M75 table discipline)
// ---------------------------------------------------------------------------

/**
 * The audit target for an automation call; null for anything outside the
 * vocabulary (send-shaped names audit nothing because they never run).
 */
export function automationAuditTarget(
  method: string,
  params: Record<string, unknown>
): string | null {
  // The consent ceremony audits the caller id (a policy decision, M75).
  if (method === 'automation.authorize') {
    const callerId = typeof params['callerId'] === 'string' ? params['callerId'] : ''
    return callerId !== '' ? 'caller:' + callerId : null
  }
  if (!(AUTOMATION_METHODS as readonly string[]).includes(method)) return null
  if (method === 'automation.open') {
    const threadId = typeof params['threadId'] === 'string' ? params['threadId'] : ''
    return threadId ? 'thread:' + threadId : 'session'
  }
  if (method === 'automation.attach') {
    const paths = params['paths']
    const n = Array.isArray(paths) ? paths.length : 0
    return 'attachment:' + String(n)
  }
  return 'composer'
}
