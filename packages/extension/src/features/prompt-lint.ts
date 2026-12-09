/**
 * prompt-lint — the M114 pre-send linter (pure rule engine).
 *
 *   M114 (milestones/M114.md): "Run a pre-send linter flagging missing
 *   context, oversized attachments, secrets and personal data, with
 *   one-click fixes."
 *   Acceptance criteria pinned here:
 *   - "Blocking rules prevent send only when configured." → decidePromptSend
 *     answers 'blocked' with EMPTY content ONLY when a rule the user set to
 *     'block' has findings (the M18 applySecretPolicy structural precedent:
 *     a blocked send never carries text out); every default mode is 'warn',
 *     so the default is non-blocking by construction.
 *   - "Quick fixes applied atomically and undoable." → every fix is a WHOLE
 *     text pair (before/after): one composer write applies it, restoring
 *     `before` undoes it — no incremental patching, nothing partial.
 *   - "Lint latency < 100 ms." → LINT_MAX_PROMPT_CHARS bounds the input the
 *     engine accepts; the smoke bound lives in the unit suite, the measured
 *     gate in prompt-lint.bench.ts.
 *
 * Rule set (the M114 goal sentence, one rule each):
 * - `missing-context`     → the M113 clarity checks REUSED (ADR 0039's
 *   documented consequence: "M114 reuses the clarity finding vocabulary"),
 *   with the M113 scaffold engine as the structure quick fix.
 * - `oversized`           → a prompt over `maxPromptChars` or an attachment
 *   over the same cap. NO auto-fix: the engine never guesses what to cut —
 *   the finding links the docs (the attach-as-file path).
 * - `secrets`             → the M18 core scanner (`@vexel/core`), findings
 *   masked exactly as the bridge reports them (rule id = finding code).
 * - `pii`                 → the INJECTED detector seam: the wiring passes
 *   the M115 engine (M114 scope: "Integration with secret scanner and PII
 *   detector (M115)"). Without a detector the rule is SILENT — fail-open,
 *   never a stub, never a fabricated finding.
 *
 * Fail-open everywhere (M114 risk mitigation: "Risk: interfering with
 * sends. Mitigation: fail-open on errors."): a detector that throws skips
 * its rule; the send decision still answers. Findings carry masked
 * previews only — a raw secret or PII value never leaves this module
 * through a finding (the M18 discipline).
 *
 * Pure logic only (no chrome.*, no DOM — the prompt-rewrite.ts discipline):
 * the card, the bench and the tests share one seam.
 */
import { redactSecrets, scanSecrets } from '@vexel/core'
import { analyzePromptClarity, buildScaffoldSuggestion } from './prompt-rewrite.ts'

// ---------------------------------------------------------------------------
// Vocabulary + caps
// ---------------------------------------------------------------------------

/** The four M114 rules, in finding order (severest first). */
export type LintRuleId = 'secrets' | 'pii' | 'oversized' | 'missing-context'

/**
 * Per-rule mode: 'off' skips the rule, 'warn' reports findings and sends,
 * 'block' reports findings and prevents the send — "Blocking rules prevent
 * send only when configured."
 */
export type LintRuleMode = 'off' | 'warn' | 'block'

export const LINT_RULE_IDS: readonly LintRuleId[] = [
  'secrets',
  'pii',
  'oversized',
  'missing-context',
]

/** The M113 cap reused: the engine refuses inputs beyond it (32 kB). */
export const LINT_MAX_PROMPT_CHARS = 32_768

/** One finding: masked preview + stable slugs, never a raw sensitive value. */
export interface LintFinding {
  readonly ruleId: LintRuleId
  /** Stable code: M113 clarity code, secret rule id, PII kind or size slug. */
  readonly code: string
  /** 'block' only when the rule's configured mode is 'block'. */
  readonly severity: 'warn' | 'block'
  /** Locale-neutral locator: `line 12`, `huge.log`, `prompt`. */
  readonly where: string
  /** Masked preview (the M18 shape) — never the raw match. */
  readonly masked: string
  /** Docs anchor the card and docs/prompt-lint.md pin. */
  readonly docsSlug: string
  /** One-click fix, when one is honest to offer. */
  readonly fix?: { readonly kind: LintFixKind }
  /**
   * The source finding id for the per-item override (the M115 PII
   * detector's stable `kind:start:end` id); absent for the other rules.
   */
  readonly ref?: string
}

export type LintFixKind = 'redact-secrets' | 'redact-pii' | 'scaffold-structure'

/** An attachment as the pure engine sees it (descriptor only, no content). */
export interface LintAttachment {
  readonly name: string
  readonly chars: number
}

export interface LintConfig {
  /** Per-rule mode — the settings section `lint.*` maps 1:1 onto this. */
  readonly modes: Readonly<Record<LintRuleId, LintRuleMode>>
  /** The prompt/attachment size cap for the `oversized` rule. */
  readonly maxPromptChars: number
}

/**
 * The shipped defaults: every rule warns, nothing blocks — "Send-time
 * interception through adapter with non-blocking default."
 */
export const DEFAULT_LINT_CONFIG: LintConfig = {
  modes: { secrets: 'warn', pii: 'warn', oversized: 'warn', 'missing-context': 'warn' },
  maxPromptChars: LINT_MAX_PROMPT_CHARS,
}

// ---------------------------------------------------------------------------
// The detector seam (the M115 engine plugs in here)
// ---------------------------------------------------------------------------

/** One PII finding as the seam carries it: masked, identified, located. */
export interface PiiFindingLike {
  /** Stable per-finding id (the per-item override key). */
  readonly id: string
  /** The PII kind (`email`, `phone`, `iban`, `ip`, `national-id`, `name`, …). */
  readonly kind: string
  /** Masked preview — never the raw value. */
  readonly masked: string
  /** Locale-neutral locator (`line 3`). */
  readonly where: string
}

/**
 * The M115 detector seam. `redact` applies the thread-stable placeholders
 * to the WHOLE text (atomic) — `selected` narrows to specific finding ids
 * (the per-item override); `null` means "not applied" (fail-open).
 */
export interface LintPiiDetector {
  readonly detect: (text: string) => readonly PiiFindingLike[]
  readonly redact: (text: string, selected?: readonly string[]) => string | null
}

export interface LintDetectors {
  readonly pii?: LintPiiDetector
}

// ---------------------------------------------------------------------------
// The rule engine
// ---------------------------------------------------------------------------

function secretsFindings(text: string, mode: LintRuleMode): LintFinding[] {
  if (mode === 'off') return []
  const severity = mode === 'block' ? 'block' : 'warn'
  return scanSecrets(text).findings.map((finding) => ({
    ruleId: 'secrets' as const,
    code: finding.ruleId,
    severity,
    where: 'line ' + finding.line,
    masked: finding.preview,
    docsSlug: 'prompt-lint#secrets',
    fix: { kind: 'redact-secrets' as const },
  }))
}

function piiFindings(
  text: string,
  mode: LintRuleMode,
  detectors: LintDetectors | undefined
): LintFinding[] {
  if (mode === 'off' || !detectors?.pii) return []
  const severity = mode === 'block' ? 'block' : 'warn'
  try {
    return detectors.pii.detect(text).map((finding) => ({
      ruleId: 'pii' as const,
      code: finding.kind,
      severity,
      where: finding.where,
      masked: finding.masked,
      docsSlug: 'prompt-lint#pii',
      fix: { kind: 'redact-pii' as const },
      ref: finding.id,
    }))
  } catch {
    // Fail-open (M114 risk mitigation): a broken detector never blocks a send.
    return []
  }
}

function oversizedFindings(
  text: string,
  mode: LintRuleMode,
  config: LintConfig,
  attachments: readonly LintAttachment[] | undefined
): LintFinding[] {
  if (mode === 'off') return []
  const severity = mode === 'block' ? 'block' : 'warn'
  const findings: LintFinding[] = []
  if (text.length > config.maxPromptChars) {
    findings.push({
      ruleId: 'oversized',
      code: 'oversized-prompt',
      severity,
      where: 'prompt',
      masked: text.length.toLocaleString('en-US') + ' chars',
      docsSlug: 'prompt-lint#oversized',
    })
  }
  for (const attachment of attachments ?? []) {
    if (attachment.chars <= config.maxPromptChars) continue
    findings.push({
      ruleId: 'oversized',
      code: 'oversized-attachment',
      severity,
      where: attachment.name,
      masked: attachment.chars.toLocaleString('en-US') + ' chars',
      docsSlug: 'prompt-lint#oversized',
    })
  }
  return findings
}

function missingContextFindings(text: string, mode: LintRuleMode): LintFinding[] {
  if (mode === 'off') return []
  const severity = mode === 'block' ? 'block' : 'warn'
  return analyzePromptClarity(text).findings.map((finding) => ({
    ruleId: 'missing-context' as const,
    code: finding.code,
    severity,
    where: 'prompt',
    masked: '',
    docsSlug: 'prompt-lint#missing-context',
    fix: { kind: 'scaffold-structure' as const },
  }))
}

export interface LintResult {
  readonly findings: readonly LintFinding[]
}

/**
 * Run the enabled rules over a prompt. Rule order is fixed (severest
 * first); within a rule findings keep the engine's order. A prompt over
 * LINT_MAX_PROMPT_CHARS is refused with the oversized finding only — the
 * engine never scans unbounded input (the latency budget).
 */
export function lintPrompt(
  text: string,
  config: LintConfig,
  detectors?: LintDetectors,
  attachments?: readonly LintAttachment[]
): LintResult {
  const findings: LintFinding[] = []
  const tooBig = text.length > LINT_MAX_PROMPT_CHARS
  findings.push(
    ...secretsFindings(tooBig ? '' : text, config.modes.secrets),
    ...piiFindings(tooBig ? '' : text, config.modes.pii, detectors),
    ...oversizedFindings(text, config.modes.oversized, config, attachments)
  )
  if (!tooBig) findings.push(...missingContextFindings(text, config.modes['missing-context']))
  return { findings }
}

// ---------------------------------------------------------------------------
// Acceptance: "Blocking rules prevent send only when configured."
// ---------------------------------------------------------------------------

export type PromptSendAction = 'send' | 'blocked'

export interface PromptSendDecision {
  readonly action: PromptSendAction
  /**
   * The text that may leave the page: the input unchanged on 'send', EMPTY
   * on 'blocked' — the structural form of "nothing leaves" (M18).
   */
  readonly content: string
  readonly findings: readonly LintFinding[]
}

/** The single send decision every interception point calls. */
export function decidePromptSend(
  text: string,
  config: LintConfig,
  detectors?: LintDetectors,
  attachments?: readonly LintAttachment[]
): PromptSendDecision {
  const { findings } = lintPrompt(text, config, detectors, attachments)
  const blocked = findings.some((finding) => finding.severity === 'block')
  if (blocked) return { action: 'blocked', content: '', findings }
  return { action: 'send', content: text, findings }
}

// ---------------------------------------------------------------------------
// Acceptance: "Quick fixes applied atomically and undoable."
// ---------------------------------------------------------------------------

/** One fix result: whole texts only — apply `after`, undo with `before`. */
export interface LintFixResult {
  readonly kind: LintFixKind
  readonly before: string
  readonly after: string
}

/**
 * Build the one-click fix for a finding kind. Every result is a WHOLE text
 * pair produced in one pass (atomic); the caller keeps `before` for undo.
 * A fix that would change nothing answers null — the linter never applies
 * a no-op nor fabricates a fix for a prompt it cannot honestly improve.
 * `selectedIds` narrows the M115 redaction to the per-item override's
 * chosen findings (the card's checkboxes); absent = every PII finding.
 */
export function planLintFix(
  kind: LintFixKind,
  text: string,
  detectors?: LintDetectors,
  selectedIds?: readonly string[]
): LintFixResult | null {
  if (kind === 'redact-secrets') {
    const redacted = redactSecrets(text)
    if (redacted.count === 0) return null
    return { kind, before: text, after: redacted.content }
  }
  if (kind === 'redact-pii') {
    if (!detectors?.pii) return null
    let after: string | null = null
    try {
      after = detectors.pii.redact(text, selectedIds)
    } catch {
      return null // fail-open: a broken detector offers no fix
    }
    if (after === null || after === text) return null
    return { kind, before: text, after }
  }
  if (kind === 'scaffold-structure') {
    if (text.length > LINT_MAX_PROMPT_CHARS) return null
    const suggestion = buildScaffoldSuggestion(text, {})
    if (!suggestion || !suggestion.changed) return null
    return { kind, before: text, after: suggestion.rewritten }
  }
  return null
}
