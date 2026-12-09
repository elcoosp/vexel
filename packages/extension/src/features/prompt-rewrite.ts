/**
 * prompt-rewrite — the M113 pure rewrite-assist layer.
 *
 *   M113 (milestones/M113.md): "Offer on-device suggestions to clarify and
 *   structure prompts, shown as a diff the user can accept or reject."
 *   Scope: "Clarity checks (missing goal, constraints, expected output)." /
 *   "Rewrite suggestions with diff view and rationale." / "Language-
 *   preserving behavior." / "Opt-in setting and latency target." /
 *   "Learn from accept/reject locally to tune style."
 *   Acceptance criteria pinned here:
 *   - "No change applied without explicit accept." → the only path from a
 *     suggestion to text is planRewriteDecision('accept'); every planner
 *     here is pure and never touches composer state.
 *   - "Rewrites preserve code and attachments verbatim." → the scaffold
 *     engine keeps fenced code, @file references and /skill tokens
 *     byte-identical; the AI tier's reply must pass
 *     verifyVerbatimSegments or it is discarded (the verbatim rule beats
 *     the AI tier).
 *   - "p95 latency < 2 s on reference hardware." → REWRITE_MAX_TIMEOUT_MS
 *     = 2000 IS the deadline the manager enforces; the scaffold engine is
 *     sub-millisecond (prompt-rewrite.bench.ts).
 *
 * Pure logic only (no chrome.*, no DOM — the thread-library.ts
 * discipline): the background route, the panel and the tests share one
 * seam. The diff reuses the M94 LCS (diffPromptVersions). The feedback
 * ledger stores FINDING CODES only — never prompt text — in the sealed
 * `vexel:rewrite-feedback:v1` envelope (the M20 discipline).
 */
import { diffPromptVersions, type DiffLine } from './prompt-history.ts'

// ---------------------------------------------------------------------------
// Vocabulary + caps
// ---------------------------------------------------------------------------

export type RewriteFindingCode = 'missing-goal' | 'missing-constraints' | 'missing-output'

export interface RewriteFinding {
  code: RewriteFindingCode
}

/** Inputs beyond the M94 prompt cap are refused (the estimator guards). */
export const REWRITE_MAX_INPUT_CHARS = 32_768
/**
 * The latency budget IS the deadline ("p95 latency < 2 s on reference
 * hardware"): the AI path never waits longer than this, the scaffold path
 * answers in microseconds.
 */
export const REWRITE_MAX_TIMEOUT_MS = 2_000
export const REWRITE_MIN_TIMEOUT_MS = 500

// ---------------------------------------------------------------------------
// Segmentation: prose vs the verbatim segments (code fences, attachments)
// ---------------------------------------------------------------------------

export type PromptSegmentKind = 'prose' | 'code' | 'attachment'

export interface PromptSegment {
  kind: PromptSegmentKind
  text: string
}

const FENCE_MARKERS = ['```', '~~~'] as const

/**
 * Split a prompt into prose and verbatim segments. Fenced blocks (```
 * / ~~~ at line start) are one verbatim segment each, fences included;
 * @file references and /skill-style tokens inside prose are verbatim
 * attachment segments (conservative: a token starts at a word boundary —
 * `and/or`, `https://…` and paths inside words never match).
 */
export function splitPromptSegments(text: string): PromptSegment[] {
  if (text === '') return []
  const lines = text.split('\n')
  const out: PromptSegment[] = []
  let i = 0
  while (i < lines.length) {
    const lead = lines[i]!.match(/^ {0,3}/)![0].length
    const rest = lines[i]!.slice(lead)
    const marker = FENCE_MARKERS.find((m) => rest.startsWith(m))
    if (marker) {
      // The fence runs from the opening line through the closing line.
      let j = i + 1
      while (j < lines.length) {
        const leadClose = lines[j]!.match(/^ {0,3}/)![0].length
        if (lines[j]!.slice(leadClose).startsWith(marker)) {
          j += 1
          break
        }
        j += 1
      }
      // Unterminated fence: the tail stays one verbatim code segment.
      out.push({ kind: 'code', text: lines.slice(i, j).join('\n') })
      i = j
      continue
    }
    const nl = i < lines.length - 1 ? '\n' : ''
    out.push({ kind: 'prose', text: lines[i]! + nl })
    i += 1
  }
  // Extract attachment tokens from the prose segments (they stay inline in
  // the output — inline references, not attached blobs — so the scaffold
  // keeps them byte-identical inside the preserved prose).
  const withTokens: PromptSegment[] = []
  for (const segment of out) {
    if (segment.kind !== 'prose') {
      withTokens.push(segment)
      continue
    }
    for (const piece of splitProseAttachments(segment.text)) withTokens.push(piece)
  }
  return withTokens
}

const ATTACHMENT_RE =
  /(^|[\s(])(@[\p{L}\p{N}][\p{L}\p{N}._/-]*|\/[\p{L}\p{N}][\p{L}\p{N}-]*)(?=$|[\s.,;:)!])/gu

/** Split one prose segment into prose/attachment pieces (token text kept). */
function splitProseAttachments(text: string): PromptSegment[] {
  const pieces: PromptSegment[] = []
  let last = 0
  for (const match of text.matchAll(ATTACHMENT_RE)) {
    const lead = match[1] ?? ''
    const token = match[2]
    if (!token) continue
    const start = (match.index ?? 0) + lead.length
    if (start > last) pieces.push({ kind: 'prose', text: text.slice(last, start) })
    pieces.push({ kind: 'attachment', text: token })
    last = start + token.length
  }
  if (last < text.length) pieces.push({ kind: 'prose', text: text.slice(last) })
  if (pieces.length === 0) pieces.push({ kind: 'prose', text })
  return pieces
}

// ---------------------------------------------------------------------------
// Clarity checks (scope: "Clarity checks (missing goal, constraints,
// expected output)")
// ---------------------------------------------------------------------------

const GOAL_CUES = [
  'how',
  'why',
  'what',
  'help',
  'write',
  'rewrite',
  'explain',
  'fix',
  'add',
  'create',
  'generate',
  'implement',
  'refactor',
  'review',
  'debug',
  'convert',
  'translate',
  'summarize',
  'please',
  'can you',
  'could you',
  'need',
  'want',
  'make',
  'build',
  'show',
  'list',
  'find',
  'update',
  'remove',
  'delete',
  'migrate',
  'optimize',
  'test',
]

const CONSTRAINT_CUES = [
  'python',
  'javascript',
  'typescript',
  'rust',
  'golang',
  'java',
  'c++',
  'c#',
  'php',
  'ruby',
  'kotlin',
  'swift',
  'sql',
  'bash',
  'shell',
  'powershell',
  'html',
  'css',
  'scala',
  'haskell',
  'elixir',
  'dart',
  'lua',
  'perl',
  'version',
  'without',
  'using',
  'must',
  "don't",
  'do not',
  'avoid',
  'only',
  'never',
  'constraint',
  'requirement',
  'compat',
  'environment',
  'framework',
  'browser',
  'node',
  'chrome',
  'firefox',
  'safari',
  'windows',
  'macos',
  'linux',
  'strict',
  'deprecated',
  'legacy',
]

const OUTPUT_CUES = [
  'should',
  'expect',
  'output',
  'return',
  'result',
  'format',
  'as a',
  'as an',
  'list of',
  'table',
  'json',
  'yaml',
  'csv',
  'markdown',
  'example',
  'snippet',
  'diff',
  'step',
  'explanation',
  'one-liner',
  'regex',
  'exact',
  'in the style',
]

const VAGUE_PROMPT_CHARS = 8

function hasWordCue(lowered: string, cues: readonly string[]): boolean {
  return cues.some((cue) =>
    cue.includes(' ')
      ? lowered.includes(cue)
      : new RegExp(
          '(^|[^\\p{L}\\p{N}])' +
            cue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
            '($|[^\\p{L}\\p{N}])',
          'u'
        ).test(lowered)
  )
}

/**
 * The clarity decision table: deterministic, honest heuristics over the
 * prompt's own text. An empty draft yields nothing (no fabricated
 * findings); a too-short draft is one `missing-goal` finding (the other
 * checks would be noise on 4 characters).
 */
export function analyzePromptClarity(text: string): { findings: RewriteFinding[] } {
  const trimmed = text.trim()
  if (trimmed === '') return { findings: [] }
  const lowered = trimmed.toLowerCase()
  const hasFence = FENCE_MARKERS.some((m) => trimmed.includes(m))
  if (trimmed.length < VAGUE_PROMPT_CHARS) {
    return { findings: [{ code: 'missing-goal' }] }
  }
  const findings: RewriteFinding[] = []
  const ask = trimmed.includes('?') || hasWordCue(lowered, GOAL_CUES)
  if (!ask) findings.push({ code: 'missing-goal' })
  if (!hasFence && !hasWordCue(lowered, CONSTRAINT_CUES)) {
    findings.push({ code: 'missing-constraints' })
  }
  if (!hasWordCue(lowered, OUTPUT_CUES)) findings.push({ code: 'missing-output' })
  return { findings }
}

// ---------------------------------------------------------------------------
// The scaffold engine (the deterministic, offline rewrite)
// ---------------------------------------------------------------------------

export interface RewriteLabels {
  goal: string
  constraints: string
  constraintsHint: string
  output: string
  outputHint: string
  context: string
}

export const REWRITE_LABELS_EN: RewriteLabels = {
  goal: 'Goal',
  constraints: 'Constraints',
  constraintsHint: 'Language/runtime, versions, environment, and anything that must NOT change',
  output: 'Expected output',
  outputHint: 'The exact shape of the answer: code, list, table, or steps',
  context: 'Attached context',
}

/**
 * The deterministic rewrite: the user's prose VERBATIM under a Goal
 * header, a fill-in section for each missing piece, and the verbatim code
 * fences under Attached context. The attachment tokens stay inline in the
 * preserved prose — byte-identical, never reworded, never translated
 * (language-preserving by construction: only the localized section
 * headers are added, the content is the user's own).
 */
export function scaffoldRewrite(
  text: string,
  findings: readonly RewriteFinding[],
  labels: Partial<RewriteLabels> | undefined
): string {
  const L: RewriteLabels = { ...REWRITE_LABELS_EN, ...labels }
  const segments = splitPromptSegments(text)
  // The prose keeps the attachment tokens INLINE (they are part of the
  // user's sentence) — every non-code segment lands in the Goal section
  // byte-identical, in the original order.
  const prose = segments
    .filter((s) => s.kind !== 'code')
    .map((s) => s.text)
    .join('')
    .replace(/[ \t]+/g, ' ')
    .trim()
  const code = segments.filter((s) => s.kind === 'code').map((s) => s.text)
  const sections: string[] = []
  if (prose !== '') sections.push(L.goal + ':\n' + prose)
  const codes = new Set(findings.map((f) => f.code))
  if (codes.has('missing-constraints')) sections.push(L.constraints + ':\n- ' + L.constraintsHint)
  if (codes.has('missing-output')) sections.push(L.output + ':\n- ' + L.outputHint)
  if (code.length > 0) sections.push(L.context + ':\n' + code.join('\n\n'))
  return sections.join('\n\n')
}

/** The AI path's instruction template (language-preserving, verbatim-ruled). */
export function buildRewritePrompt(text: string, locale?: string): string {
  const lang = locale ?? 'en'
  return (
    'Rewrite the saved prompt below so it has an explicit goal, constraints ' +
    'and expected output. HARD RULES: keep every code block, @file reference ' +
    "and /command token VERBATIM; write the rewrite in the prompt's own " +
    'language (' +
    lang +
    '); reply with the rewritten prompt only — no explanation.\n\n<prompt>\n' +
    text +
    '\n</prompt>'
  )
}

// ---------------------------------------------------------------------------
// The verbatim guard (acceptance 2 applies to the AI tier too)
// ---------------------------------------------------------------------------

export interface VerbatimVerdict {
  ok: boolean
  /** The verbatim segments the reply dropped (for the degradation reason). */
  missing: string[]
}

/**
 * Every verbatim segment of the ORIGINAL prompt must appear byte-identical
 * in the rewritten one. The scaffold engine satisfies this by
 * construction; the AI reply is verified — a dropped code block or
 * attachment fails the guard and the caller falls back to the scaffold.
 */
export function verifyVerbatimSegments(original: string, rewritten: string): VerbatimVerdict {
  const segments = splitPromptSegments(original).filter(
    (s) => s.kind === 'code' || s.kind === 'attachment'
  )
  const missing = segments.filter((s) => !rewritten.includes(s.text)).map((s) => s.text)
  return { ok: missing.length === 0, missing }
}

// ---------------------------------------------------------------------------
// The suggestion (diff + rationale) — the M94 LCS diff reused
// ---------------------------------------------------------------------------

export interface RewriteSuggestion {
  original: string
  rewritten: string
  findings: RewriteFinding[]
  /** Stable slugs the panel maps to localized rationale lines. */
  rationale: RewriteFindingCode[]
  diff: DiffLine[]
  changed: boolean
}

/**
 * The scaffold suggestion: analyze → rewrite → diff. A prompt with no
 * findings answers null — the assist never fabricates a "fix" for a
 * prompt it cannot honestly improve.
 */
export function buildScaffoldSuggestion(
  text: string,
  opts: { labels?: Partial<RewriteLabels> } = {}
): RewriteSuggestion | null {
  const { findings } = analyzePromptClarity(text)
  if (findings.length === 0) return null
  const rewritten = scaffoldRewrite(text, findings, opts.labels)
  return {
    original: text,
    rewritten,
    findings,
    rationale: findings.map((f) => f.code),
    diff: diffPromptVersions(text, rewritten),
    changed: rewritten !== text,
  }
}

// ---------------------------------------------------------------------------
// The run plan (opt-in gate + the 2 s deadline)
// ---------------------------------------------------------------------------

export type RewriteAvailability = 'available' | 'downloadable' | 'unavailable'

export interface RewriteRunEnv {
  /** `ai.rewriteAssist` — the feature opt-in (default off). */
  rewriteEnabled: boolean
  /** `ai.enabled` — the AI tier's own opt-in; the scaffold ignores it. */
  aiEnabled: boolean
  rewriter: RewriteAvailability
  promptApi: RewriteAvailability
}

export interface RewriteRunRequest {
  text: string
  timeoutMs?: number
}

export type RewriteRunPlan =
  | { kind: 'native'; api: 'rewriter' | 'prompt'; timeoutMs: number }
  | { kind: 'scaffold'; timeoutMs: number }
  | { kind: 'degraded'; reason: 'disabled' | 'empty-input' | 'input-too-large' }

/**
 * The run decision table, in evaluation order: the feature opt-in, the
 * input guard, the deadline clamp (≤ REWRITE_MAX_TIMEOUT_MS — the p95
 * budget), the native rewriter, the native prompt API, and the scaffold
 * engine as the always-available offline fallback.
 */
export function planRewriteRun(req: RewriteRunRequest, env: RewriteRunEnv): RewriteRunPlan {
  if (!env.rewriteEnabled) return { kind: 'degraded', reason: 'disabled' }
  const text = req.text.trim()
  if (text === '') return { kind: 'degraded', reason: 'empty-input' }
  if (text.length > REWRITE_MAX_INPUT_CHARS) return { kind: 'degraded', reason: 'input-too-large' }
  const timeoutMs = Math.max(
    REWRITE_MIN_TIMEOUT_MS,
    Math.min(REWRITE_MAX_TIMEOUT_MS, Math.floor(req.timeoutMs ?? REWRITE_MAX_TIMEOUT_MS))
  )
  if (env.aiEnabled && env.rewriter === 'available')
    return { kind: 'native', api: 'rewriter', timeoutMs }
  if (env.aiEnabled && env.promptApi === 'available')
    return { kind: 'native', api: 'prompt', timeoutMs }
  return { kind: 'scaffold', timeoutMs }
}

// ---------------------------------------------------------------------------
// Acceptance 1 — the explicit accept
// ---------------------------------------------------------------------------

export type RewriteDecision = { action: 'accept'; text: string } | { action: 'reject' }

/**
 * The ONLY path from a suggestion to composer text: an explicit accept
 * yields exactly the suggested text; a reject yields nothing (and nothing
 * was ever applied — the suggestion is pure data).
 */
export function planRewriteDecision(
  action: 'accept' | 'reject',
  suggestion: Pick<RewriteSuggestion, 'rewritten'>
): RewriteDecision {
  if (action !== 'accept') return { action: 'reject' }
  return { action: 'accept', text: suggestion.rewritten }
}

// ---------------------------------------------------------------------------
// The feedback ledger (scope: "Learn from accept/reject locally to tune
// style") — finding CODES only, capped, sealed at rest
// ---------------------------------------------------------------------------

export const REWRITE_FEEDBACK_SCHEMA = 'vexel.rewrite-feedback/v1'
export const REWRITE_FEEDBACK_MAX = 200
/** A code needs this many samples before the tuner may suppress it. */
export const REWRITE_FEEDBACK_MIN_SAMPLES = 5
/** Below this accept rate (with enough samples) the code is suppressed. */
export const REWRITE_FEEDBACK_SUPPRESS_RATE = 0.25

export interface RewriteFeedbackEntry {
  code: RewriteFindingCode
  accepted: boolean
  at: number
}

export interface RewriteFeedbackLedgerV1 {
  schema: typeof REWRITE_FEEDBACK_SCHEMA
  entries: RewriteFeedbackEntry[]
}

export function emptyRewriteFeedback(): RewriteFeedbackLedgerV1 {
  return { schema: REWRITE_FEEDBACK_SCHEMA, entries: [] }
}

/** Append one entry per finding code; the cap keeps the NEWEST entries. */
export function recordFeedback(
  ledger: RewriteFeedbackLedgerV1,
  codes: readonly RewriteFindingCode[],
  accepted: boolean,
  at: number
): RewriteFeedbackLedgerV1 {
  const appended = codes.map((code) => ({ code, accepted, at }))
  const entries = [...ledger.entries, ...appended]
  return { schema: ledger.schema, entries: entries.slice(-REWRITE_FEEDBACK_MAX) }
}

export interface TunedFindings {
  findings: RewriteFinding[]
  /** Codes the tuner suppressed (accept rate under the floor). */
  suppressed: RewriteFindingCode[]
}

/**
 * The local style tuner: a finding code with ≥ REWRITE_FEEDBACK_MIN_SAMPLES
 * recorded outcomes and an accept rate below REWRITE_FEEDBACK_SUPPRESS_RATE
 * stops being suggested (the user keeps rejecting it — stop offering it).
 * Codes without enough samples are never suppressed.
 */
export function tuneFindings(
  ledger: RewriteFeedbackLedgerV1,
  findings: readonly RewriteFinding[]
): TunedFindings {
  const stats = new Map<RewriteFindingCode, { total: number; accepted: number }>()
  for (const entry of ledger.entries) {
    const stat = stats.get(entry.code) ?? { total: 0, accepted: 0 }
    stat.total += 1
    if (entry.accepted) stat.accepted += 1
    stats.set(entry.code, stat)
  }
  const kept: RewriteFinding[] = []
  const suppressed: RewriteFindingCode[] = []
  for (const finding of findings) {
    const stat = stats.get(finding.code)
    if (
      stat &&
      stat.total >= REWRITE_FEEDBACK_MIN_SAMPLES &&
      stat.accepted / stat.total < REWRITE_FEEDBACK_SUPPRESS_RATE
    ) {
      suppressed.push(finding.code)
      continue
    }
    kept.push(finding)
  }
  return { findings: kept, suppressed }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const FINDING_CODES: readonly RewriteFindingCode[] = [
  'missing-goal',
  'missing-constraints',
  'missing-output',
]

export type RewriteFeedbackParseResult =
  | { ok: true; ledger: RewriteFeedbackLedgerV1 }
  | { ok: false; reason: 'schema' | 'shape' }

/** Fail-closed parse of the stored ledger (the M108 parse discipline). */
export function parseRewriteFeedback(raw: unknown): RewriteFeedbackParseResult {
  if (!isRecord(raw) || raw.schema !== REWRITE_FEEDBACK_SCHEMA)
    return { ok: false, reason: 'schema' }
  if (!Array.isArray(raw.entries)) return { ok: false, reason: 'shape' }
  for (const entry of raw.entries) {
    if (!isRecord(entry)) return { ok: false, reason: 'shape' }
    if (!FINDING_CODES.includes(entry.code as RewriteFindingCode))
      return { ok: false, reason: 'shape' }
    if (typeof entry.accepted !== 'boolean') return { ok: false, reason: 'shape' }
    if (typeof entry.at !== 'number') return { ok: false, reason: 'shape' }
  }
  return {
    ok: true,
    ledger: { schema: REWRITE_FEEDBACK_SCHEMA, entries: raw.entries as RewriteFeedbackEntry[] },
  }
}
