/**
 * M40 (milestones/M40.md) — Smart paste: content-type detection, naming,
 * preview, undo — the pure detector pipeline.
 *
 * M40.md scope lines pinned here (quoted verbatim):
 *   "Detector pipeline with confidence (language by tokens/heuristics,
 *    stack-trace patterns for JS/Python/Java/Rust/Go, JSON validity,
 *    unified diff headers)."
 *   "Filename strategy `paste-<kind>-<shortid>.<ext>`; preserve extension
 *    for code so downstream tools render it."
 *   "Threshold per setting; offer \"paste inline anyway\" within the undo
 *    window."
 *
 * Risk mitigation (M40.md): "low-confidence falls back to `.txt`" — every
 * detection below the `input.smartPasteConfidence` setting (a percent, 0 =
 * off) keeps the M39 `paste-<8hex>.txt` name, so a wrong type label can
 * never mislead the model with a lying extension.
 *
 * PURE module (no DOM, no chrome.*, no i18n): `features/file-upload.ts`
 * calls `planPasteNaming` per intercepted paste and `features/paste-chip.ts`
 * renders the preview/undo chip from the same detection. Detection is a
 * pure read of the content — it never transforms what is attached (the
 * property test pins that the name hashes the ORIGINAL bytes).
 */
import { buildPasteFileName, buildSmartPasteFileName } from './paste-plan.ts'

/** The detection kinds, in pipeline-priority order (display + tests). */
export type PasteKind =
  | 'code'
  | 'json'
  | 'stack-trace'
  | 'diff'
  | 'log'
  | 'url-list'
  | 'table'
  | 'prose'

export const PASTE_KINDS: readonly PasteKind[] = [
  'code',
  'json',
  'stack-trace',
  'diff',
  'log',
  'url-list',
  'table',
  'prose',
]

export interface PasteDetection {
  readonly kind: PasteKind
  /** Language for `code` and `stack-trace` samples; null when unknown. */
  readonly language: string | null
  /** 0..1. Below the threshold setting the M39 `.txt` naming wins. */
  readonly confidence: number
  /** The file extension this detection implies (always `.lowercase`). */
  readonly extension: string
}

// ---------------------------------------------------------------------------
// extensions — "preserve extension for code so downstream tools render it"
// ---------------------------------------------------------------------------

const EXTENSION_BY_LANGUAGE: Readonly<Record<string, string>> = {
  python: '.py',
  javascript: '.js',
  typescript: '.ts',
  rust: '.rs',
  go: '.go',
  java: '.java',
  shell: '.sh',
  sql: '.sql',
  html: '.html',
  css: '.css',
}

/** The per-kind extension; `code` resolves through the language map. */
function extensionFor(kind: PasteKind, language: string | null): string {
  if (kind === 'code') return (language && EXTENSION_BY_LANGUAGE[language]) || '.txt'
  if (kind === 'json') return '.json'
  if (kind === 'stack-trace' || kind === 'log') return '.log'
  if (kind === 'diff') return '.diff'
  // A pipe table renders as Markdown; a delimited table is CSV-shaped data.
  if (kind === 'table') return '.csv'
  return '.txt'
}

// ---------------------------------------------------------------------------
// signal tables
// ---------------------------------------------------------------------------

interface Signal {
  readonly re: RegExp
  readonly weight: number
}

/** Bare-code token signals per language ("language by tokens/heuristics"). */
const CODE_SIGNALS: Readonly<Record<string, readonly Signal[]>> = {
  python: [
    { re: /^\s*def\s+\w+\s*\(/m, weight: 3 },
    { re: /^\s*import\s+\w+/m, weight: 2 },
    { re: /^\s*from\s+[\w.]+\s+import\b/m, weight: 2 },
    { re: /^\s*class\s+\w+.*:\s*$/m, weight: 2 },
    { re: /^\s*(if|for|while|with|try)\b[^:]*:\s*$/m, weight: 2 },
    { re: /\b__\w+__\b/, weight: 2 },
    { re: /\byield\b|\blambda\b/, weight: 2 },
    { re: /^\s*@\w+/m, weight: 2 },
    { re: /\bprint\s*\(/, weight: 1 },
    { re: /^\s*return\s+\S/m, weight: 1 },
  ],
  javascript: [
    { re: /^\s*(const|let|var)\s+\w+/m, weight: 2 },
    { re: /\bfunction\s+\w+\s*\(/, weight: 2 },
    { re: /=>/, weight: 2 },
    { re: /\brequire\s*\(/, weight: 2 },
    { re: /console\.(log|error|warn)\s*\(/, weight: 2 },
    { re: /^\s*import\s+.*\sfrom\s+['"]/m, weight: 2 },
    { re: /\bmodule\.exports\b/, weight: 2 },
    { re: /\bnew\s+\w+\s*\(/, weight: 1 },
    { re: /;\s*$/m, weight: 1 },
  ],
  typescript: [
    { re: /^\s*(export\s+)?interface\s+\w+/m, weight: 3 },
    { re: /^\s*(export\s+)?type\s+\w+\s*=/m, weight: 3 },
    { re: /:\s*(string|number|boolean|void|unknown|never|any)\b/, weight: 2 },
    { re: /^\s*import\s+type\b/m, weight: 2 },
    { re: /\bimplements\b|\breadonly\b|\benum\s+\w+\s*\{/, weight: 2 },
    { re: /\bas\s+(const|unknown|any)\b/, weight: 2 },
    { re: /<[A-Z]\w*(\s*,\s*[A-Z]\w*)*>|<T extends/, weight: 2 },
    { re: /^\s*export\s+(function|const|class)\b/m, weight: 1 },
    { re: /\bfunction\s+\w+\s*\(/, weight: 1 },
    { re: /=>/, weight: 1 },
  ],
  rust: [
    { re: /^\s*fn\s+\w+/m, weight: 3 },
    { re: /\blet\s+mut\b/, weight: 3 },
    { re: /^\s*impl\b/m, weight: 3 },
    { re: /\bvec!\[|println!|format!|write!/, weight: 3 },
    { re: /\bmatch\s+\w+\s*\{/, weight: 2 },
    { re: /\bstruct\s+\w+|\benum\s+\w+/, weight: 2 },
    { re: /\bpub\s+(fn|struct|enum|use)\b/, weight: 2 },
    { re: /\b->\s*/, weight: 1 },
    { re: /\bOption<|\bResult<|\bSome\(/, weight: 1 },
    { re: /::\w+/, weight: 1 },
  ],
  go: [
    { re: /^\s*func\s+\w+/m, weight: 3 },
    { re: /^\s*package\s+\w+/m, weight: 3 },
    { re: /:=/, weight: 2 },
    { re: /\berr\s*!=\s*nil\b/, weight: 3 },
    { re: /^\s*import\s*\(/m, weight: 2 },
    { re: /\bfmt\.\w+/, weight: 2 },
    { re: /\btype\s+\w+\s+struct\b/, weight: 2 },
    { re: /\bfunc\s*\(/, weight: 1 },
    { re: /\bnil\b/, weight: 1 },
  ],
  java: [
    { re: /\bpublic\s+(class|interface|enum)\s+\w+/, weight: 3 },
    { re: /System\.out\.print/, weight: 3 },
    { re: /\bpublic\s+(static\s+)?void\s+\w+\s*\(/, weight: 3 },
    { re: /@Override|@Test|@Deprecated/, weight: 2 },
    { re: /\bprivate\s+(static\s+)?(final\s+)?\w+\s+\w+\s*[;=]/, weight: 2 },
    { re: /\bthrows\s+\w+/, weight: 1 },
    { re: /\bnew\s+\w+\s*\([^)]*\)\s*;/, weight: 1 },
    { re: /;\s*$/m, weight: 1 },
  ],
  shell: [
    { re: /^#!\s*\/(usr\/)?bin\/(env\s+)?(ba|z|k|da)?sh\b/m, weight: 5 },
    {
      re: /^\s*(cd|ls|cp|mv|rm|mkdir|echo|cat|grep|sed|awk|curl|git|docker|kubectl|npm|pnpm|make|chmod|tar)\s+[-\w]/m,
      weight: 2,
    },
    { re: /^\s*export\s+\w+=/m, weight: 2 },
    { re: /^\s*set\s+-[ex]/m, weight: 2 },
    { re: /^\s*for\s+\w+\s+in\s+/m, weight: 2 },
    { re: /\|\s*\w+|&&|\|\|/, weight: 1 },
    { re: /\$\{?\w+\}?/, weight: 1 },
  ],
  sql: [
    { re: /\bSELECT\b[\s\S]*\bFROM\b/i, weight: 4 },
    { re: /\bINSERT\s+INTO\b/i, weight: 3 },
    { re: /\bUPDATE\b[\s\S]+\bSET\b/i, weight: 3 },
    { re: /\bDELETE\s+FROM\b/i, weight: 3 },
    { re: /\bCREATE\s+(TABLE|INDEX|VIEW)\b/i, weight: 3 },
    { re: /\bWHERE\b|\bGROUP\s+BY\b|\bORDER\s+BY\b|\bJOIN\b/i, weight: 1 },
  ],
  html: [
    {
      re: /<\/?(html|head|body|div|span|p|ul|ol|li|table|tr|td|th|section|article|header|footer|nav|h[1-6]|a|img|br|pre|code|form|button|input|textarea)\b/i,
      weight: 2,
    },
    { re: /<\w+[^>]*>/, weight: 1 },
    { re: /<\/\w+>/, weight: 1 },
  ],
  css: [
    // Selector classes must never span newlines — a `\s`-bearing class
    // backtracks catastrophically on large pastes (found by the M40 bench).
    { re: /(^|\n)[ \t]*[.#]?[\w-][\w.#: \t*+>~,-]*\{[^{}]*[\w-]+[ \t]*:[^{}]*\}/, weight: 4 },
    { re: /@media|@import|@keyframes/, weight: 3 },
    { re: /(^|\n)[ \t]*[.#][\w-]+[ \t]*\{/, weight: 2 },
    { re: /[a-z-]+[ \t]*:[ \t]*[^;{}\n]+;/, weight: 1 },
  ],
}

/** Fence-tag → language (M40 reuses and extends the M39 map). */
const LANGUAGE_BY_FENCE: Readonly<Record<string, string>> = {
  python: 'python',
  py: 'python',
  javascript: 'javascript',
  js: 'javascript',
  node: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  rust: 'rust',
  rs: 'rust',
  go: 'go',
  golang: 'go',
  java: 'java',
  shell: 'shell',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  console: 'shell',
  sql: 'sql',
  html: 'html',
  xml: 'html',
  css: 'css',
  json: 'json',
}

/** One log-shaped line (timestamps, syslog stamps or level keywords). */
const LOG_LINE = [
  /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/,
  /\[\d{2}\/[A-Z][a-z]{2}\/\d{4}:\d{2}:\d{2}/,
  /^[A-Z][a-z]{2}\s+\d{1,2} \d{2}:\d{2}:\d{2}\b/,
  /(^|\s|\[)(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|FATAL|CRITICAL)(\]|\s|:)/,
] as const

// ---------------------------------------------------------------------------
// per-signal probes (each returns a detection or null)
// ---------------------------------------------------------------------------

function detectFence(content: string): PasteDetection | null {
  const fence = /^```([A-Za-z0-9+#.-]*)[ \t]*\n/.exec(content)
  if (!fence) return null
  const tag = (fence[1] ?? '').toLowerCase()
  if (tag === 'json') return { kind: 'json', language: null, confidence: 0.95, extension: '.json' }
  const language = LANGUAGE_BY_FENCE[tag] ?? null
  return {
    kind: 'code',
    language,
    confidence: language ? 0.95 : 0.7,
    extension: extensionFor('code', language),
  }
}

function detectJson(content: string): PasteDetection | null {
  const trimmed = content.trim()
  if (trimmed.length === 0) return null
  const shape =
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  if (!shape) return null
  try {
    JSON.parse(trimmed)
  } catch {
    return null
  }
  return { kind: 'json', language: null, confidence: 0.98, extension: '.json' }
}

/** "stack-trace patterns for JS/Python/Java/Rust/Go" (M40 scope line). */
function detectStackTrace(content: string): PasteDetection | null {
  if (/^Traceback \(most recent call last\):/m.test(content)) {
    return { kind: 'stack-trace', language: 'python', confidence: 0.95, extension: '.log' }
  }
  if (/\bat\s+[\w$.]+\([\w$.]+\.java:\d+\)/.test(content)) {
    return { kind: 'stack-trace', language: 'java', confidence: 0.9, extension: '.log' }
  }
  if (/panicked at [^\n]*:\d+:\d+/.test(content) || /^stack backtrace:/m.test(content)) {
    return { kind: 'stack-trace', language: 'rust', confidence: 0.9, extension: '.log' }
  }
  if (/goroutine \d+ \[[^\]]*\]:/.test(content)) {
    return { kind: 'stack-trace', language: 'go', confidence: 0.9, extension: '.log' }
  }
  // V8-style frames: two or more `at fn (file:line:col)` lines.
  const frames = content.match(/^\s*at\s+.+\(.+:\d+:\d+\)/gm)?.length ?? 0
  if (frames >= 2) {
    return { kind: 'stack-trace', language: 'javascript', confidence: 0.9, extension: '.log' }
  }
  return null
}

/** "unified diff headers" (M40 scope line) — git and plain forms. */
function detectDiff(content: string): PasteDetection | null {
  if (/^diff --git /m.test(content)) {
    return { kind: 'diff', language: null, confidence: 0.95, extension: '.diff' }
  }
  const hunk = /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m.test(content)
  const minus = /^--- +(a\/|\S)/m.test(content)
  const plus = /^\+\+\+ +(b\/|\S)/m.test(content)
  if (hunk && minus && plus) {
    return { kind: 'diff', language: null, confidence: 0.95, extension: '.diff' }
  }
  return null
}

function isLogLine(line: string): boolean {
  return LOG_LINE.some((re) => re.test(line))
}

function detectLog(content: string): PasteDetection | null {
  // Fast full-content reject: no timestamp shape and no level word
  // anywhere means no line can look like a log line (skips the per-line
  // pass on prose; the M40 bench pins the large-body cost).
  if (
    !/\d{2}:\d{2}:\d{2}/.test(content) &&
    !/\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|FATAL|CRITICAL)\b/.test(content)
  ) {
    return null
  }
  const lines = content.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length < 3) return null
  const shaped = lines.filter((line) => isLogLine(line)).length
  if (shaped / lines.length >= 0.5) {
    return { kind: 'log', language: null, confidence: 0.85, extension: '.log' }
  }
  return null
}

function detectUrlList(content: string): PasteDetection | null {
  // All lines must be bare URLs — the first line decides the cheap reject.
  if (!/^https?:\/\//.test(content) || !content.includes('\n')) return null
  const lines = content.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length < 3) return null
  const allUrls = lines.every((line) => /^https?:\/\/\S+$/.test(line.trim()))
  if (allUrls) {
    return { kind: 'url-list', language: null, confidence: 0.9, extension: '.txt' }
  }
  return null
}

function detectTable(content: string): PasteDetection | null {
  // Cheap full-content rejects before any per-line counting.
  const hasPipe = content.includes('|')
  const hasComma = content.includes(',')
  const hasTab = content.includes('\t')
  if (!hasPipe && !hasComma && !hasTab) return null
  const lines = content.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length < 3) return null
  // Markdown pipe table: three or more rows with a column separator each.
  if (hasPipe) {
    const pipeRows = lines.filter((line) => (line.match(/\|/g) ?? []).length >= 2).length
    if (pipeRows >= 3) {
      return { kind: 'table', language: 'markdown', confidence: 0.75, extension: '.md' }
    }
  }
  // Delimited table: equal comma (or tab) counts on every row.
  if (hasComma) {
    const commas = lines.map((line) => (line.match(/,/g) ?? []).length)
    if (commas[0] >= 2 && commas.every((count) => count === commas[0])) {
      return { kind: 'table', language: 'csv', confidence: 0.75, extension: '.csv' }
    }
  }
  if (hasTab) {
    const tabs = lines.map((line) => (line.match(/\t/g) ?? []).length)
    if (tabs[0] >= 1 && tabs.every((count) => count === tabs[0])) {
      return { kind: 'table', language: 'csv', confidence: 0.75, extension: '.csv' }
    }
  }
  return null
}

/**
 * Bare-code token scoring reads the whole body with ~60 regexes — beyond
 * this cap the main-thread cost outweighs the naming value, and the paste
 * falls back to the honest `.txt` label (fenced bodies keep their real
 * extension through the M39 inference hook in `buildPasteFileName`).
 */
const BARE_CODE_MAX_CHARS = 64_000

/** "language by tokens/heuristics" (M40 scope line) for fenceless code. */
function detectBareCode(content: string): PasteDetection | null {
  if (content.length > BARE_CODE_MAX_CHARS) return null
  let best: { language: string; score: number; distinct: number } | null = null
  for (const [language, signals] of Object.entries(CODE_SIGNALS)) {
    let score = 0
    let distinct = 0
    for (const signal of signals) {
      if (signal.re.test(content)) {
        score += signal.weight
        distinct++
      }
    }
    // Two distinct code signals minimum — a prose sentence mentioning one
    // keyword must never become a `.py` file.
    if (distinct >= 2 && score >= 4 && (!best || score > best.score)) {
      best = { language, score, distinct }
    }
  }
  if (!best) return null
  const confidence = Math.min(0.9, 0.6 + 0.06 * best.distinct)
  return {
    kind: 'code',
    language: best.language,
    confidence,
    extension: extensionFor('code', best.language),
  }
}

/**
 * The M40 detector pipeline: one pure read of the pasted text, first
 * confident signal wins. Never throws, never transforms the content — the
 * caller attaches the ORIGINAL string (pinned by the property test).
 */
export function detectPaste(content: string): PasteDetection {
  if (content.length === 0) {
    return { kind: 'prose', language: null, confidence: 0.4, extension: '.txt' }
  }
  const fence = detectFence(content)
  if (fence) return fence
  const json = detectJson(content)
  if (json) return json
  const trace = detectStackTrace(content)
  if (trace) return trace
  const diff = detectDiff(content)
  if (diff) return diff
  const log = detectLog(content)
  if (log) return log
  const urls = detectUrlList(content)
  if (urls) return urls
  const table = detectTable(content)
  if (table) return table
  const code = detectBareCode(content)
  if (code) return code
  return { kind: 'prose', language: null, confidence: 0.4, extension: '.txt' }
}

// ---------------------------------------------------------------------------
// the threshold decision — "Threshold per setting" (M40 scope line)
// ---------------------------------------------------------------------------

export interface PasteNamingPlan {
  /** The filename to attach with (smart or the M39 fallback). */
  readonly name: string
  /** True when the M40 `paste-<kind>-<shortid>.<ext>` name won. */
  readonly smart: boolean
  /** The detection behind the decision (diagnostics-facing). */
  readonly detection: PasteDetection | null
}

/**
 * The per-paste naming decision. `thresholdPercent` is the
 * `input.smartPasteConfidence` setting (0..100); 0 disables smart paste
 * entirely and keeps the M39 `paste-<8hex>.txt` scheme. At or above the
 * threshold the detection names the file; below it the `.txt` mitigation
 * applies (M40 risk: "wrong type labels mislead the model").
 */
export async function planPasteNaming(
  content: string,
  thresholdPercent: number,
  detection?: PasteDetection
): Promise<PasteNamingPlan> {
  const resolved = detection ?? detectPaste(content)
  const threshold = Math.min(100, Math.max(0, thresholdPercent)) / 100
  if (threshold > 0 && resolved.confidence >= threshold) {
    const name = await buildSmartPasteFileName(content, { detection: resolved })
    return { name, smart: true, detection: resolved }
  }
  const name = await buildPasteFileName(content)
  return { name, smart: false, detection: resolved }
}
