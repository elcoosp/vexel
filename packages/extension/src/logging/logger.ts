/**
 * M5 (milestones/M5.md) — the leveled structured logger.
 *
 *   "Implement `log.{debug,info,warn,error}(scope, msg, data)` with redaction
 *   of paths/prompts by default, ring buffer of 2,000 entries, level from
 *   settings." Budgets: "Logging overhead < 5 µs per disabled call; ring
 *   buffer <= 1 MB."
 *
 * Design:
 * - PURE module (no chrome.*, no DOM) — content script, popup, bridge tests
 *   and the examples all run it unchanged; the level comes in through a
 *   getter so "level from settings" is injected (settings.advanced
 *   .debugLogging in content.ts) without coupling this module to storage.
 * - Redaction happens AT CAPTURE, before an entry can reach the ring or the
 *   diagnostics bundle: prompt/answer/content-shaped keys are dropped,
 *   absolute paths are scrubbed to `[path]`, depth/array/length caps bound
 *   the payload (the M5 canary acceptance pins this twice: here and on the
 *   bundle).
 * - `data` accepts a THUNK; when the level gate is off the thunk is never
 *   evaluated (lazy formatting — the < 5 µs disabled-call budget in the bench).
 * - English-only developer logs (M5): the logger never localizes; user-facing
 *   strings go through Lingui at their call sites.
 */

export type LogLevel = 'off' | 'debug' | 'info' | 'warn' | 'error'

const LEVEL_SEVERITY: Record<LogLevel, number> = {
  off: -1,
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
}

export interface LogEntry {
  t: number
  level: Exclude<LogLevel, 'off'>
  scope: string
  msg: string
  data?: Record<string, unknown>
}

export type LogPayload = Record<string, unknown> | (() => Record<string, unknown> | undefined)

export interface LoggerPorts {
  /** Level gate, typically from the settings snapshot. */
  getLevel: () => LogLevel
  now?: () => number
  maxEntries?: number
  /** Console sink override (tests); default logs to console when enabled. */
  sink?: (entry: LogEntry) => void
  /** Capture hook (the health mirror batches entries from here). */
  onAppend?: (entry: LogEntry) => void
}

export interface VexelLogger {
  debug(scope: string, msg: string, data?: LogPayload): void
  info(scope: string, msg: string, data?: LogPayload): void
  warn(scope: string, msg: string, data?: LogPayload): void
  error(scope: string, msg: string, data?: LogPayload): void
  /** Oldest-last snapshot of up to `lastN` entries. */
  dump(lastN?: number): LogEntry[]
  size(): number
}

/** Keys that carry user content — dropped before anything is stored. */
const CONTENT_KEYS = new Set([
  'prompt',
  'answer',
  'answerMarkdown',
  'content',
  'code',
  'markdown',
  'text',
  'source',
  'fileContent',
])

const MAX_DEPTH = 4
const MAX_ARRAY = 50
const MAX_STRING = 2000
/** Worst-case serialized envelope overhead, used for the ring size bound. */
const MAX_ENTRY_BYTES = 4 * 1024

/**
 * Absolute-path scrub: unix-style, macOS-style and windows-style paths (the
 * M5 canaries). Word boundaries keep surrounding prose intact.
 */
const PATH_PATTERN =
  /(?:[A-Za-z]:\\(?:[^\\/\s"']+:)*[^\\/\s"']+|\/(?:home|Users|root|tmp|var|usr|etc|opt|private|Library)\/[^\s"',;)\]]+)/g

export function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined
  const type = typeof value
  if (type === 'number' || type === 'boolean') return value
  if (type === 'string') {
    return scrubString(value as string)
  }
  if (depth >= MAX_DEPTH) return '[depth]'
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((item) => redactValue(item, depth + 1))
  }
  if (type === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (CONTENT_KEYS.has(key)) continue
      out[key] = redactValue(item, depth + 1)
    }
    return out
  }
  return undefined
}

function scrubString(text: string): string {
  const scrubbed = text.replace(PATH_PATTERN, '[path]')
  return scrubbed.length > MAX_STRING ? scrubbed.slice(0, MAX_STRING) + '…' : scrubbed
}

export function createLogger(ports: LoggerPorts): VexelLogger {
  const now = ports.now ?? (() => Date.now())
  const maxEntries = ports.maxEntries ?? 2000
  const ring: LogEntry[] = []
  const sink =
    ports.sink ??
    ((entry: LogEntry) => {
      const fn =
        entry.level === 'error'
          ? console.error
          : entry.level === 'warn'
            ? console.warn
            : console.log
      fn('[vexel:' + entry.scope + ']', entry.msg, entry.data ?? '')
    })

  function log(level: Exclude<LogLevel, 'off'>, scope: string, msg: string, data?: LogPayload) {
    // Gate BEFORE evaluating anything: a message below the configured level
    // (e.g. debug under warn) never touches the ring or its thunk; 'off'
    // silences everything (settings.advanced.debugLogging drives this).
    const configured = ports.getLevel()
    if (configured === 'off') return
    if (LEVEL_SEVERITY[level] < LEVEL_SEVERITY[configured]) return
    const payload =
      typeof data === 'function'
        ? data()
        : data === undefined
          ? undefined
          : (data as Record<string, unknown>)
    const entry: LogEntry = {
      t: now(),
      level,
      scope,
      msg: scrubString(msg).slice(0, MAX_STRING),
      ...(payload === undefined ? {} : { data: redactValue(payload) as Record<string, unknown> }),
    }
    ring.push(entry)
    if (ring.length > maxEntries) ring.splice(0, ring.length - maxEntries)
    ports.onAppend?.(entry)
    try {
      sink(entry)
    } catch {
      // A broken console sink must never take the feature down.
    }
  }

  return {
    debug: (scope, msg, data) => log('debug', scope, msg, data),
    info: (scope, msg, data) => log('info', scope, msg, data),
    warn: (scope, msg, data) => log('warn', scope, msg, data),
    error: (scope, msg, data) => log('error', scope, msg, data),
    dump(lastN?: number) {
      if (lastN === undefined) return [...ring]
      return ring.slice(Math.max(0, ring.length - lastN))
    },
    size() {
      return ring.length
    },
  }
}

/** The serialized-size bound the M5 budget asks for (ring <= 1 MB). */
export function ringBudgetBytes(entries: LogEntry[]): number {
  return entries.reduce((sum, entry) => {
    return sum + Math.min(MAX_ENTRY_BYTES, JSON.stringify(entry)?.length ?? 0)
  }, 0)
}
