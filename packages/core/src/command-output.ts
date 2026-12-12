/**
 * core/command-output — the pure half of M78: command output → composer,
 * failure-aware attach.
 *
 * M78 (milestones/M78.md): "Attach command output intelligently: failing
 * tests, compiler errors with source snippets and trimmed logs, with a
 * one-click Fix this flow."
 *
 * Design (ADR 0069):
 * - The raw streams ride the M76 `commands.run` result untouched; this
 *   module is the deterministic composer the preview surface renders
 *   BEFORE anything is attached ("Preview before attach with budget
 *   meter") and the payload the composer attach sends.
 * - Error-region detection is a conservative line-level rule table
 *   (banners, failure glyphs, assert/error/panic vocabulary, `E_*` codes);
 *   a `0 failed` green summary line is explicitly NOT an error. Every
 *   detected error line survives trimming verbatim — the plan drops
 *   filler head/tail/middle instead ("Attached output ≤ budget while
 *   retaining all error locations").
 * - Trimming is the M47 convention: the `[… N lines omitted …]` marker
 *   (lineOmissionMarker) carries honest counts per region.
 * - `file:line[:col]` references are extracted from the RAW output and
 *   resolved through an injected workspace-checked reader seam — the
 *   caller binds the M16/M21 policy-checked transport, so core can never
 *   fabricate file content. Absolute paths, `..` segments and Windows
 *   drive paths never reach the seam; unresolvable references are listed,
 *   never guessed ("References resolved to real workspace files only").
 * - Secrets ride the M18 engine (`redactSecrets` / `scanSecrets`): the
 *   default `redact` mode scrubs the whole composed payload, `block`
 *   refuses the attach outright (no content in the decision — the M18
 *   structural guarantee), `warn` keeps content and reports, `off` is the
 *   explicit user choice.
 * - The Fix-this template's Instruction section is the editable seam
 *   ("Template editable"): callers pass their own instruction; the
 *   default is a fixed English payload string (UI copy is translated,
 *   payload text is not — the M47 rule).
 *
 * Pure logic only: no `node:` imports, no DOM — the same composer runs in
 * the extension (browser) and in tests/examples on Node.
 */
import { lineOmissionMarker } from './context-format.ts'
import { fence } from './fence.ts'
import { redactSecrets, scanSecrets, type SecretMode, type SecretPolicyAction } from './secrets.ts'
import { estimateTokens } from './tokens.ts'

/** Default Instruction text when the caller does not supply one. */
export const COMMAND_OUTPUT_DEFAULT_INSTRUCTION =
  'Explain the failure and propose the smallest correct patch.'

/** Raw-output line budget for the first compose attempt (filler only). */
const DEFAULT_MAX_OUTPUT_LINES = 80
/** Error context band (lines on each side of an error line). */
const TRIM_CONTEXT = 2
/** Lines of source context around a `file:line` reference. */
const DEFAULT_SNIPPET_CONTEXT = 3
/** Hard cap on the snippet context window (11 lines at 5). */
const MAX_SNIPPET_CONTEXT = 5
/** Filler floor for the budget shrink loop (error bands always win). */
const MIN_MAX_OUTPUT_LINES = 10

const GREEN_ZERO_FAILED = /\b0 (?:failed|failing)\b/i
const NONZERO_FAILED = /[1-9]\d* (?:failed|failing)\b/i

/**
 * Cheap substring pre-filter (the M18 anchor pattern): a line whose
 * lowercase text contains none of these never runs the rule regexes —
 * the scan stays linear and the plan path keeps its budget.
 */
const ERROR_ANCHORS: readonly string[] = [
  'error',
  'fail',
  'panic',
  'fatal',
  'assert',
  'exception',
  'traceback',
  'e_',
  '✗',
  '✘',
  '✖',
  '×',
]

/**
 * Conservative error-line rules. `failRule` entries (`failed`/`failing`
 * vocabulary) are suppressed for green summaries — a line that only says
 * `0 failed` is a passing count, not a failure.
 */
const ERROR_LINE_RULES: ReadonlyArray<{ re: RegExp; failRule?: boolean }> = [
  { re: /[✗✘✖×]/ },
  { re: /^(?:FAIL|ERROR|FATAL|PANIC)\b/ },
  { re: /\b(?:error|fatal|panic)\b/i },
  { re: /\bassertion(?:error|failed)?\b/i },
  { re: /\bexception\b/i },
  { re: /\btraceback\b/i },
  { re: /\bE_[A-Z]{2,}\b/ },
  { re: /\b(?:failed|failing)\b/i, failRule: true },
]

function isErrorLine(line: string): boolean {
  const lower = line.toLowerCase()
  let anchored = false
  for (const anchor of ERROR_ANCHORS) {
    if (lower.includes(anchor)) {
      anchored = true
      break
    }
  }
  if (!anchored) return false
  let generic = false
  let failRule = false
  for (const rule of ERROR_LINE_RULES) {
    if (!rule.re.test(line)) continue
    if (rule.failRule) failRule = true
    else generic = true
  }
  if (generic) return true
  if (!failRule) return false
  if (GREEN_ZERO_FAILED.test(line) && !NONZERO_FAILED.test(line)) return false
  return true
}

/** One detected error location: the 1-based line and its verbatim text. */
export interface ErrorRegionHit {
  readonly line: number
  readonly text: string
}

/**
 * Flag the error-region lines of a command output. Returns the 1-based
 * line numbers (a Set — order comes from iterating the lines array).
 */
export function detectErrorLines(lines: readonly string[]): Set<number> {
  const out = new Set<number>()
  lines.forEach((line, i) => {
    if (isErrorLine(line)) out.add(i + 1)
  })
  return out
}

/** Head/tail/error-region trim result. Markers are synthetic lines. */
export interface TrimResult {
  /** The kept lines IN ORDER, omission markers interleaved. */
  readonly lines: string[]
  /** Original lines dropped before the first kept line. */
  readonly omittedHead: number
  /** Original lines dropped between kept regions. */
  readonly omittedMiddle: number
  /** Original lines dropped after the last kept line. */
  readonly omittedTail: number
}

function splitLines(text: string): string[] {
  if (text.length === 0) return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * Trim raw output to `maxLines` ORIGINAL lines while keeping every error
 * line (plus `context` neighbours) verbatim. Dropped filler is reported
 * honestly per region with `[… N lines omitted …]` markers. When the
 * error bands alone exceed `maxLines` the bands win — the budget is
 * reported over-budget upstream, never silently dropped. `errorLines`
 * accepts a precomputed `detectErrorLines` set so a caller iterating the
 * same text (the budget shrink loop) never re-scans it.
 */
export function trimOutputWithErrors(
  text: string,
  opts: { maxLines: number; context?: number; errorLines?: ReadonlySet<number> }
): TrimResult {
  const lines = splitLines(text)
  const n = lines.length
  if (n === 0) return { lines: [], omittedHead: 0, omittedMiddle: 0, omittedTail: 0 }
  if (n <= Math.max(1, Math.floor(opts.maxLines))) {
    return { lines: [...lines], omittedHead: 0, omittedMiddle: 0, omittedTail: 0 }
  }
  const maxLines = Math.max(1, Math.floor(opts.maxLines))
  const errIdx: number[] = []
  lines.forEach((line, i) => {
    if (opts.errorLines !== undefined ? opts.errorLines.has(i + 1) : isErrorLine(line)) {
      errIdx.push(i)
    }
  })
  const context = Math.max(
    0,
    Math.min(MAX_SNIPPET_CONTEXT, Math.floor(opts.context ?? TRIM_CONTEXT))
  )

  // No error lines: plain head/tail split.
  if (errIdx.length === 0) {
    const headCount = Math.min(n, Math.ceil(maxLines / 2))
    const tailCount = Math.min(Math.max(0, maxLines - headCount), n - headCount)
    const omittedMiddle = n - headCount - tailCount
    const out: string[] = lines.slice(0, headCount)
    if (omittedMiddle > 0) out.push(lineOmissionMarker(omittedMiddle))
    if (tailCount > 0) out.push(...lines.slice(n - tailCount))
    return { lines: out, omittedHead: 0, omittedMiddle, omittedTail: 0 }
  }

  // Error bands ±context, shrunk until they fit the budget; the error
  // lines themselves always survive.
  let kept = new Set<number>()
  let ctx = context
  for (;;) {
    kept = new Set<number>()
    for (const e of errIdx) {
      for (let i = Math.max(0, e - ctx); i <= Math.min(n - 1, e + ctx); i++) kept.add(i)
    }
    if (kept.size <= maxLines || ctx === 0) break
    ctx--
  }
  if (kept.size > maxLines) kept = new Set(errIdx)
  const keptArr = [...kept].sort((a, b) => a - b)
  const first = keptArr[0] as number
  const last = keptArr[keptArr.length - 1] as number

  const beforeIdx: number[] = []
  const midIdx: number[] = []
  const afterIdx: number[] = []
  for (let i = 0; i < n; i++) {
    if (kept.has(i)) continue
    if (i < first) beforeIdx.push(i)
    else if (i > last) afterIdx.push(i)
    else midIdx.push(i)
  }

  // Reserve up to three marker slots inside the budget, then split the
  // remaining fill between head and tail.
  const fill = Math.max(0, maxLines - keptArr.length - 3)
  const headCount = Math.min(beforeIdx.length, Math.floor(fill / 2))
  const tailCount = Math.min(afterIdx.length, fill - headCount)
  const headFill = beforeIdx.slice(0, headCount)
  const tailFill = tailCount > 0 ? afterIdx.slice(afterIdx.length - tailCount) : []
  const omittedHead = beforeIdx.length - headCount
  const omittedTail = afterIdx.length - tailCount
  const omittedMiddle = midIdx.length

  const out: string[] = []
  for (const i of headFill) out.push(lines[i])
  if (omittedHead > 0) out.push(lineOmissionMarker(omittedHead))
  for (const i of keptArr) out.push(lines[i])
  if (omittedMiddle > 0) out.push(lineOmissionMarker(omittedMiddle))
  if (omittedTail > 0) out.push(lineOmissionMarker(omittedTail))
  for (const i of tailFill) out.push(lines[i])
  return { lines: out, omittedHead, omittedMiddle, omittedTail }
}

/** One `file:line[:col]` reference extracted from raw output. */
export interface OutputReference {
  readonly path: string
  readonly line: number
  readonly col?: number
}

/**
 * Path-ish token followed by `:line` (and optionally `:col`). The prefix
 * class keeps URLs out (`https://…` — the char before the path is `/`),
 * and the candidate must carry a letter so bare `12:30` clock refs and
 * `1.2.3` versions never match.
 */
const REF_RE =
  /(?:^|[\s"'`([:,;=])([A-Za-z0-9_@+][A-Za-z0-9_./@+-]{0,250}):(\d{1,5})(?::(\d{1,5}))?(?![\w.])/g

/** Extract the `file:line[:col]` references of a command output, in order. */
export function extractFileLineReferences(text: string): OutputReference[] {
  const out: OutputReference[] = []
  for (const m of text.matchAll(REF_RE)) {
    const path = m[1] ?? ''
    if (!/[A-Za-z]/.test(path)) continue
    const line = Number(m[2])
    if (!Number.isFinite(line) || line < 1) continue
    const colRaw = m[3]
    out.push(colRaw !== undefined ? { path, line, col: Number(colRaw) } : { path, line })
  }
  return out
}

/**
 * The workspace-sanity gate a reference must pass BEFORE the reader seam
 * is consulted — absolute paths, Windows drive paths, backslashes and
 * `..` segments never reach the seam (defense in depth: the seam is the
 * policy-checked transport, this gate is the cheap first filter).
 */
export function isWorkspaceSafePath(path: string): boolean {
  if (path.length === 0 || path.length > 256) return false
  if (path.startsWith('/') || path.includes('\\')) return false
  if (/^[A-Za-z]:/.test(path)) return false
  return !path.split('/').some((p) => p === '' || p === '.' || p === '..')
}

function langFromPath(path: string): string {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(path)?.[1] ?? '').toLowerCase()
  const table: Record<string, string> = {
    ts: 'ts',
    mts: 'ts',
    cts: 'ts',
    tsx: 'tsx',
    js: 'js',
    mjs: 'js',
    cjs: 'js',
    jsx: 'jsx',
    py: 'python',
    go: 'go',
    rs: 'rust',
    rb: 'ruby',
    java: 'java',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cc: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    php: 'php',
    sh: 'bash',
    json: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    md: 'markdown',
    css: 'css',
    html: 'html',
    sql: 'sql',
  }
  return table[ext] ?? ''
}

/** One resolved source snippet: exact workspace lines, provenance kept. */
export interface OutputSnippet {
  readonly relPath: string
  readonly startLine: number
  readonly endLine: number
  readonly content: string
  readonly lang: string
}

/** Input to the attach composer — the M76 run result plus the seams. */
export interface CommandOutputAttachInput {
  /** The run command name (the template header renders it). */
  readonly name: string
  /** The engine status vocabulary ('ok' | 'timeout' | …). */
  readonly status?: string
  readonly exitCode: number | null
  readonly stdout?: string
  readonly stderr?: string
  /** The capture was cut at the output cap (rendered as a note). */
  readonly truncated?: boolean
  /** The attach budget in estimated tokens (the preview meter). */
  readonly budgetTokens: number
  /**
   * The workspace-checked reader seam: workspace-relative path → file
   * content, or null when the path does not exist. Bind the M16/M21
   * policy-checked transport; core never touches the filesystem itself.
   */
  readonly readFile?: (relPath: string) => string | null
  /** The relevant workspace diff (M46 shape), fenced into the template. */
  readonly diffText?: string
  /** The M18 mode for the composed payload (default 'redact'). */
  readonly secretMode?: SecretMode
  /** The editable Instruction text (default: the plan's fixed string). */
  readonly instruction?: string
  /** Raw-output line budget for the first attempt (default 80). */
  readonly maxOutputLines?: number
  /** Source context lines per snippet (default 3, capped at 5). */
  readonly snippetContext?: number
}

/** The composed, budget-metered attach plan. */
export interface CommandOutputPlan {
  readonly template: 'fix-this'
  /** The payload that leaves the process (redacted per secretMode). */
  readonly attached: string
  /** estimateTokens(attached) — the meter's numerator. */
  readonly attachTokens: number
  readonly budgetTokens: number
  readonly withinBudget: boolean
  /** EVERY error line of the raw output, verbatim and in order. */
  readonly errorLocations: readonly ErrorRegionHit[]
  readonly snippets: readonly OutputSnippet[]
  /** In-workspace references that resolved to nothing (`path:line`). */
  readonly unresolvedReferences: readonly string[]
  /** Secrets redacted from the payload (0 outside 'redact'). */
  readonly redactions: number
  readonly secretAction: SecretPolicyAction
  readonly omitted: { readonly head: number; readonly middle: number; readonly tail: number }
  /** The resolved Instruction text (the template's editable section). */
  readonly instruction: string
}

export type CommandOutputDecision =
  | { ok: true; plan: CommandOutputPlan }
  | {
      ok: false
      code: 'E_EMPTY' | 'E_BLOCKED'
      reason: string
    }

function headerFor(name: string, status: string | undefined, exitCode: number | null): string {
  const cause =
    exitCode !== null && Number.isFinite(exitCode)
      ? 'exit ' + String(exitCode)
      : 'status ' + (status ?? 'ok')
  return 'Fix this — command `' + name + '` failed (' + cause + ')'
}

/**
 * The M78 composer. Deterministic: the same input always yields the same
 * payload. Budget shrink order — filler lines first, then snippet
 * context, then the workspace diff; error lines and the template frame
 * are never dropped, so a payload that cannot fit reports
 * `withinBudget: false` honestly instead of losing an error location.
 */
export function planCommandOutputAttach(input: CommandOutputAttachInput): CommandOutputDecision {
  const stdout = input.stdout ?? ''
  const stderr = input.stderr ?? ''
  const raw = stderr !== '' ? (stdout !== '' ? stdout + '\n' + stderr : stderr) : stdout
  if (raw.trim() === '') {
    return { ok: false, code: 'E_EMPTY', reason: 'No command output to attach' }
  }
  const rawLines = splitLines(raw)
  const errorLines = detectErrorLines(rawLines)
  const errorLocations: ErrorRegionHit[] = rawLines
    .map((text, i) => ({ line: i + 1, text }))
    .filter((hit) => errorLines.has(hit.line))

  const budgetTokens =
    Number.isFinite(input.budgetTokens) && input.budgetTokens > 0
      ? Math.floor(input.budgetTokens)
      : 0
  const mode: SecretMode = input.secretMode ?? 'redact'
  const instruction = input.instruction ?? COMMAND_OUTPUT_DEFAULT_INSTRUCTION
  const header = headerFor(input.name, input.status, input.exitCode)

  // Resolve the reference targets once against the raw output (a
  // reference that was trimmed away still earns its snippet — that is the
  // point of failure-aware attach); the windows themselves are rebuilt
  // per budget attempt so shrinking the context is real.
  const unresolved: string[] = []
  const resolvedRefs: Array<{ path: string; line: number; fileLines: string[]; lang: string }> = []
  const readFile = input.readFile
  if (readFile !== undefined) {
    for (const ref of extractFileLineReferences(raw)) {
      if (!isWorkspaceSafePath(ref.path)) continue
      const content = readFile(ref.path)
      if (content === null) {
        unresolved.push(ref.path + ':' + String(ref.line))
        continue
      }
      if (ref.line > splitLines(content).length) {
        unresolved.push(ref.path + ':' + String(ref.line))
        continue
      }
      resolvedRefs.push({
        path: ref.path,
        line: ref.line,
        fileLines: splitLines(content),
        lang: langFromPath(ref.path),
      })
    }
  }

  let maxLines = Math.max(
    MIN_MAX_OUTPUT_LINES,
    Math.floor(input.maxOutputLines ?? DEFAULT_MAX_OUTPUT_LINES)
  )
  let ctx = Math.max(
    0,
    Math.min(MAX_SNIPPET_CONTEXT, Math.floor(input.snippetContext ?? DEFAULT_SNIPPET_CONTEXT))
  )
  let includeDiff = true

  for (;;) {
    const trimmed = trimOutputWithErrors(raw, { maxLines, context: TRIM_CONTEXT, errorLines })
    const refSnippets: OutputSnippet[] = []
    const seenWindows = new Set<string>()
    for (const r of resolvedRefs) {
      const start = Math.max(1, r.line - ctx)
      const end = Math.min(r.fileLines.length, r.line + ctx)
      const key = r.path + ':' + String(start) + ':' + String(end)
      if (seenWindows.has(key)) continue
      seenWindows.add(key)
      refSnippets.push({
        relPath: r.path,
        startLine: start,
        endLine: end,
        content: r.fileLines.slice(start - 1, end).join('\n'),
        lang: r.lang,
      })
    }
    const parts: string[] = [header, '', '### Error output (trimmed)']
    if (input.truncated === true) parts.push('(capture truncated at the output cap)')
    parts.push(fence(trimmed.lines.join('\n')))
    if (refSnippets.length > 0) {
      parts.push('', '### Source context')
      for (const s of refSnippets) {
        parts.push(s.relPath + ' lines ' + String(s.startLine) + '–' + String(s.endLine) + ':')
        parts.push(fence(s.content, s.lang))
      }
    }
    if (includeDiff && typeof input.diffText === 'string' && input.diffText !== '') {
      parts.push('', '### Workspace diff')
      parts.push(fence(input.diffText, 'diff'))
    }
    if (unresolved.length > 0) {
      parts.push('', '### Unresolved references')
      for (const u of unresolved) parts.push(u)
    }
    parts.push('', '### Instruction', instruction)
    const composed = parts.join('\n')

    // The M18 gate runs on the composed payload (output AND snippets AND
    // diff can all carry secrets).
    let text = composed
    let redactions = 0
    let secretAction: SecretPolicyAction = 'pass'
    if (mode === 'block') {
      const scan = scanSecrets(composed)
      if (scan.findings.length > 0) {
        return {
          ok: false,
          code: 'E_BLOCKED',
          reason:
            'Attach refused: ' +
            String(scan.findings.length) +
            ' potential secret(s) in the command output — block mode forbids sending it. Redact or allowlist first.',
        }
      }
    } else if (mode === 'redact') {
      const red = redactSecrets(composed)
      text = red.content
      redactions = red.count
      secretAction = red.count > 0 ? 'redacted' : 'pass'
    } else if (mode === 'warn') {
      const scan = scanSecrets(composed)
      secretAction = scan.findings.length > 0 ? 'warn' : 'pass'
    } // 'off' = explicit user choice: content passes untouched.

    const attachTokens = estimateTokens(text)
    if (attachTokens <= budgetTokens) {
      return {
        ok: true,
        plan: {
          template: 'fix-this',
          attached: text,
          attachTokens,
          budgetTokens,
          withinBudget: true,
          errorLocations,
          snippets: refSnippets,
          unresolvedReferences: unresolved,
          redactions,
          secretAction,
          omitted: {
            head: trimmed.omittedHead,
            middle: trimmed.omittedMiddle,
            tail: trimmed.omittedTail,
          },
          instruction,
        },
      }
    }

    // Shrink deterministically: filler → snippet context → diff → give
    // up. The filler step is proportional (the compose cost scales with
    // the kept-line count), so a small overshoot lands in one step.
    if (maxLines > MIN_MAX_OUTPUT_LINES) {
      const scaled = Math.floor((maxLines * budgetTokens) / Math.max(1, attachTokens))
      maxLines = Math.max(MIN_MAX_OUTPUT_LINES, Math.min(maxLines - 1, Math.floor(scaled * 0.95)))
    } else if (ctx > 0) {
      ctx--
    } else if (includeDiff) {
      includeDiff = false
    } else {
      return {
        ok: true,
        plan: {
          template: 'fix-this',
          attached: text,
          attachTokens,
          budgetTokens,
          withinBudget: false,
          errorLocations,
          snippets: refSnippets,
          unresolvedReferences: unresolved,
          redactions,
          secretAction,
          omitted: {
            head: trimmed.omittedHead,
            middle: trimmed.omittedMiddle,
            tail: trimmed.omittedTail,
          },
          instruction,
        },
      }
    }
  }
}
