/**
 * prompt-lint — the M114 pre-send linter (unit tests).
 *
 *   M114 (milestones/M114.md): "Run a pre-send linter flagging missing
 *   context, oversized attachments, secrets and personal data, with
 *   one-click fixes."
 *
 * Acceptance criteria pinned here (quoted verbatim from M114.md):
 *   - "Blocking rules prevent send only when configured." → decidePromptSend
 *     returns action 'blocked' (with EMPTY content — the structural form of
 *     "nothing leaves", the M18 applySecretPolicy precedent) ONLY when a
 *     rule the user configured as 'block' has findings; the default modes
 *     ('warn') never block, and the same findings under 'warn' ride along
 *     with action 'send'.
 *   - "Quick fixes applied atomically and undoable." → every planLintFix
 *     result carries `before` and `after` as WHOLE texts: the caller applies
 *     `after` in one composer write (atomic) and undo is restoring `before`
 *     verbatim — nothing incremental, nothing partial.
 *   - "Lint latency < 100 ms." → the smoke bound below (32 kB worst case);
 *     the bench (prompt-lint.bench.ts) is the measured gate.
 *
 * Scope tasks pinned here: the rule engine with severities and quick fixes,
 * integration with the secret scanner (M18) and the PII detector seam (the
 * M115 detector is INJECTED — absent detector ⇒ the pii rule stays silent,
 * fail-open), send-time decision with the non-blocking default, per-rule
 * enable/disable and blocking configuration, and explanations carried as
 * stable doc slugs.
 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LINT_CONFIG,
  LINT_MAX_PROMPT_CHARS,
  decidePromptSend,
  lintPrompt,
  planLintFix,
  type LintPiiDetector,
} from '../../src/features/prompt-lint.ts'
import { scanSecrets } from '@vexel/core'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CLEAN_PROMPT =
  'Rewrite the retry loop in TypeScript using AbortController, without changing the public API.\n' +
  'Expected output: the full function as a code block with a short explanation.'

const SECRET_PROMPT =
  'Deploy this for me, the staging credential is AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 — check why the worker fails.'
const SECRET_RULE = 'aws-access-key-id'

/** The detector seam shape the M115 engine will plug in (injected here). */
function fakePiiDetector(findingKinds: readonly string[]): LintPiiDetector {
  return {
    detect: (_text: string) =>
      findingKinds.map((kind, i) => ({
        id: 'pii-' + kind + '-' + (i + 1),
        kind,
        masked: '••••',
        where: 'line 1',
      })),
    redact: (text: string) => text.replace(/JANE/g, '<NAME_1>') || null,
  }
}

// ---------------------------------------------------------------------------
// Acceptance: "Blocking rules prevent send only when configured."
// ---------------------------------------------------------------------------

describe('decidePromptSend — the send decision table', () => {
  it('a clean prompt sends with no findings', () => {
    const decision = decidePromptSend(CLEAN_PROMPT, DEFAULT_LINT_CONFIG)
    expect(decision.action).toBe('send')
    expect(decision.findings).toEqual([])
    expect(decision.content).toBe(CLEAN_PROMPT)
  })

  it('default modes never block — secrets under warn ride along with the send', () => {
    // Every default mode is 'warn': the linter is non-blocking BY DEFAULT.
    const decision = decidePromptSend(SECRET_PROMPT, DEFAULT_LINT_CONFIG)
    expect(decision.action).toBe('send')
    expect(decision.content).toBe(SECRET_PROMPT)
    expect(decision.findings.map((f) => f.ruleId)).toContain('secrets')
    // The masked preview never carries the raw secret.
    for (const finding of decision.findings) {
      expect(finding.masked).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    }
  })

  it("a rule configured 'block' blocks the send — with EMPTY content", () => {
    const config = {
      ...DEFAULT_LINT_CONFIG,
      modes: { ...DEFAULT_LINT_CONFIG.modes, secrets: 'block' as const },
    }
    const decision = decidePromptSend(SECRET_PROMPT, config)
    expect(decision.action).toBe('blocked')
    // The structural form of "nothing leaves" (the M18 block precedent):
    expect(decision.content).toBe('')
    expect(decision.findings.map((f) => f.ruleId)).toContain('secrets')
  })

  it("blocking fires ONLY for the configured rule — a 'block' pii rule with no detector never blocks", () => {
    const config = {
      ...DEFAULT_LINT_CONFIG,
      modes: { ...DEFAULT_LINT_CONFIG.modes, pii: 'block' as const },
    }
    // No detector injected: the pii rule is silent (fail-open), so nothing blocks.
    const decision = decidePromptSend(SECRET_PROMPT, config)
    expect(decision.action).toBe('send')
  })

  it("a rule configured 'off' is skipped entirely", () => {
    const config = {
      ...DEFAULT_LINT_CONFIG,
      modes: { ...DEFAULT_LINT_CONFIG.modes, secrets: 'off' as const },
    }
    const decision = decidePromptSend(SECRET_PROMPT, config)
    expect(decision.action).toBe('send')
    expect(decision.findings.map((f) => f.ruleId)).not.toContain('secrets')
  })

  it('blocking is per-rule: block on pii (with findings) does not silence warn findings', () => {
    const config = {
      ...DEFAULT_LINT_CONFIG,
      modes: { ...DEFAULT_LINT_CONFIG.modes, pii: 'block' as const, secrets: 'warn' as const },
    }
    const decision = decidePromptSend(SECRET_PROMPT + ' for JANE, she lost access.', config, {
      pii: fakePiiDetector(['name']),
    })
    expect(decision.action).toBe('blocked')
    expect(decision.findings.map((f) => f.ruleId)).toContain('secrets')
    expect(decision.findings.map((f) => f.ruleId)).toContain('pii')
  })

  it('a detector that throws fails OPEN — the send proceeds, the rule stays silent', () => {
    const throwing: LintPiiDetector = {
      detect: () => {
        throw new Error('detector exploded')
      },
      redact: () => null,
    }
    const config = {
      ...DEFAULT_LINT_CONFIG,
      modes: { ...DEFAULT_LINT_CONFIG.modes, pii: 'block' as const },
    }
    // CLEAN_PROMPT fires no other rule, so ONLY the pii rule could report.
    const decision = decidePromptSend(CLEAN_PROMPT, config, { pii: throwing })
    expect(decision.action).toBe('send')
    expect(decision.findings.map((f) => f.ruleId)).not.toContain('pii')
  })
})

// ---------------------------------------------------------------------------
// The rule engine (scope: "flagging missing context, oversized attachments,
// secrets and personal data")
// ---------------------------------------------------------------------------

describe('lintPrompt — the rule engine', () => {
  it('the missing-context rule reuses the M113 clarity vocabulary (ADR 0039)', () => {
    // No ask cue, no constraint cue, no output cue — all three checks fire.
    const { findings } = lintPrompt('the deployment pipeline', DEFAULT_LINT_CONFIG)
    const codes = findings.filter((f) => f.ruleId === 'missing-context').map((f) => f.code)
    expect(codes).toContain('missing-goal')
    expect(codes).toContain('missing-constraints')
    expect(codes).toContain('missing-output')
    for (const finding of findings.filter((f) => f.ruleId === 'missing-context')) {
      expect(finding.docsSlug).toBe('prompt-lint#missing-context')
      expect(finding.fix?.kind).toBe('scaffold-structure')
    }
  })

  it('a well-formed prompt gets no missing-context findings (nothing fabricated)', () => {
    const { findings } = lintPrompt(CLEAN_PROMPT, DEFAULT_LINT_CONFIG)
    expect(findings.filter((f) => f.ruleId === 'missing-context')).toEqual([])
  })

  it('the secrets rule carries the M18 rule id as the finding code', () => {
    const { findings } = lintPrompt(SECRET_PROMPT, DEFAULT_LINT_CONFIG)
    const secret = findings.find((f) => f.ruleId === 'secrets')
    expect(secret?.code).toBe(SECRET_RULE)
    expect(secret?.docsSlug).toBe('prompt-lint#secrets')
    expect(secret?.fix?.kind).toBe('redact-secrets')
    // Cross-checked against the core engine: the lint sees what M18 sees.
    expect(scanSecrets(SECRET_PROMPT).findings.length).toBeGreaterThan(0)
  })

  it('the pii rule reports the INJECTED detector findings, masked', () => {
    const { findings } = lintPrompt('contact JANE now', DEFAULT_LINT_CONFIG, {
      pii: fakePiiDetector(['name', 'email']),
    })
    const pii = findings.filter((f) => f.ruleId === 'pii')
    expect(pii.map((f) => f.code)).toEqual(['name', 'email'])
    expect(pii[0]?.docsSlug).toBe('prompt-lint#pii')
    expect(pii[0]?.fix?.kind).toBe('redact-pii')
    expect(pii[0]?.masked).not.toContain('JANE')
  })

  it('the oversized rule flags a prompt over the cap and oversized attachments', () => {
    const big = 'x'.repeat(LINT_MAX_PROMPT_CHARS + 1)
    const { findings } = lintPrompt(big, DEFAULT_LINT_CONFIG, undefined, [
      { name: 'small.txt', chars: 10 },
      { name: 'huge.log', chars: LINT_MAX_PROMPT_CHARS + 1 },
    ])
    const codes = findings.filter((f) => f.ruleId === 'oversized').map((f) => f.code)
    expect(codes).toContain('oversized-prompt')
    expect(codes).toContain('oversized-attachment')
    const attachmentFinding = findings.find((f) => f.code === 'oversized-attachment')
    expect(attachmentFinding?.where).toBe('huge.log')
    // Size findings are honest about NOT having an auto-fix — the caller
    // decides what to cut (the docs slug explains the attach-as-file path).
    expect(attachmentFinding?.fix).toBeUndefined()
  })

  it('findings never carry raw secret or PII values', () => {
    const { findings } = lintPrompt(SECRET_PROMPT + ' — ping JANE at once.', DEFAULT_LINT_CONFIG, {
      pii: fakePiiDetector(['name']),
    })
    for (const finding of findings) {
      expect(finding.masked).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
      expect(JSON.stringify(finding)).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    }
  })
})

// ---------------------------------------------------------------------------
// Acceptance: "Quick fixes applied atomically and undoable."
// ---------------------------------------------------------------------------

describe('planLintFix — atomic whole-text fixes with undo', () => {
  it('redact-secrets replaces every secret in ONE pass and keeps the undo text', () => {
    const text = SECRET_PROMPT + '\n\nfallback: AKIAQQQQQQQQQQQQQQQQ'
    const fix = planLintFix('redact-secrets', text)
    expect(fix).not.toBeNull()
    expect(fix!.before).toBe(text)
    expect(fix!.after).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    expect(fix!.after).toContain('<REDACTED:' + SECRET_RULE + '>')
    // Idempotent: fixing again finds nothing new to replace.
    const again = planLintFix('redact-secrets', fix!.after, DEFAULT_LINT_CONFIG)
    expect(again).toBeNull()
  })

  it('scaffold-structure rewrites through the M113 scaffold engine (verbatim-ruled)', () => {
    const draft = 'How do I write a retry loop?\n```\nwhile (true) {}\n```'
    const fix = planLintFix('scaffold-structure', draft)
    expect(fix).not.toBeNull()
    // The verbatim rule: the fenced code survives byte-identical.
    expect(fix!.after).toContain('```\nwhile (true) {}\n```')
    expect(fix!.after).not.toBe(fix!.before)
  })

  it('a clean prompt has no scaffold fix (never fabricate a fix)', () => {
    expect(planLintFix('scaffold-structure', CLEAN_PROMPT)).toBeNull()
  })

  it('redact-pii rides the injected detector; without one there is no fix (fail-open)', () => {
    const text = 'contact JANE now'
    const withDetector = planLintFix('redact-pii', text, {
      pii: fakePiiDetector(['name']),
    })
    expect(withDetector).not.toBeNull()
    expect(withDetector!.after).toContain('<NAME_1>')
    expect(withDetector!.before).toBe(text)
    expect(planLintFix('redact-pii', text)).toBeNull()
  })

  it('unknown fix kinds are refused (no silent no-op)', () => {
    expect(planLintFix('nonsense' as 'redact-secrets', CLEAN_PROMPT)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Acceptance: "Lint latency < 100 ms." (smoke bound; the bench is the gate)
// ---------------------------------------------------------------------------

describe('lintPrompt latency smoke bound', () => {
  it('a 32 kB worst-case prompt lints in < 100 ms', () => {
    const filler =
      'Check the worker logs and the retry loop, please. Expected output: a diff.\n'.repeat(450)
    const prompt = (filler + SECRET_PROMPT).slice(0, 32_768)
    const t0 = performance.now()
    const { findings } = lintPrompt(
      prompt,
      DEFAULT_LINT_CONFIG,
      { pii: fakePiiDetector(['name']) },
      [{ name: 'huge.log', chars: LINT_MAX_PROMPT_CHARS + 1 }]
    )
    const elapsed = performance.now() - t0
    expect(findings.length).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(100)
  })
})
