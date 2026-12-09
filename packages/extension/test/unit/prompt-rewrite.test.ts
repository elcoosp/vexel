/**
 * prompt-rewrite — the M113 pure rewrite-assist layer (unit tests).
 *
 *   M113 (milestones/M113.md): "Offer on-device suggestions to clarify and
 *   structure prompts, shown as a diff the user can accept or reject."
 *
 * Acceptance criteria pinned here (quoted verbatim from M113.md):
 *   - "No change applied without explicit accept." → the ONLY path from a
 *     suggestion to text is planRewriteDecision('accept'); 'reject' yields
 *     nothing and every planning function is pure (no composer state is
 *     touched by analysis, suggestion or the diff).
 *   - "Rewrites preserve code and attachments verbatim." → the scaffold
 *     engine keeps fenced code blocks, @file references and /skill tokens
 *     byte-identical (pinned char for char below), and the AI path's reply
 *     is verified with verifyVerbatimSegments — a reply that dropped a
 *     code block FAILS verification and degrades to the scaffold engine
 *     (the verbatim rule beats the AI tier).
 *   - "p95 latency < 2 s on reference hardware." → the AI deadline IS the
 *     budget: planRewriteRun clamps every request to REWRITE_MAX_TIMEOUT_MS
 *     = 2000; the scaffold engine's own latency is measured by
 *     prompt-rewrite.bench.ts (sub-millisecond).
 *
 * Scope tasks pinned here: clarity checks (missing goal/constraints/
 * expected output), the diff view (the M94 LCS diff reused), rationale
 * slugs, language-preserving behavior (FR/中文 prose passes through
 * byte-identical), the opt-in setting gate, and the local accept/reject
 * learning ledger (capped, fail-closed, codes only — never prompt text).
 */
import { describe, expect, it } from 'vitest'

import {
  REWRITE_FEEDBACK_SCHEMA,
  REWRITE_MAX_INPUT_CHARS,
  REWRITE_MAX_TIMEOUT_MS,
  analyzePromptClarity,
  emptyRewriteFeedback,
  parseRewriteFeedback,
  planRewriteDecision,
  planRewriteRun,
  recordFeedback,
  scaffoldRewrite,
  splitPromptSegments,
  buildScaffoldSuggestion,
  tuneFindings,
  verifyVerbatimSegments,
  type RewriteFindingCode,
} from '../../src/features/prompt-rewrite.ts'
import { AI_EGRESS_BLOCKED_PATTERNS } from '../../src/features/ai-capability.ts'

// ---------------------------------------------------------------------------
// Clarity checks (scope: "Clarity checks (missing goal, constraints,
// expected output)")
// ---------------------------------------------------------------------------

describe('analyzePromptClarity — the finding decision table', () => {
  it('a well-formed prompt yields no findings', () => {
    const prompt =
      'Rewrite the retry loop in TypeScript using AbortController, without changing the public API.\n' +
      'Expected output: the full function as a code block with a short explanation.'
    expect(analyzePromptClarity(prompt).findings).toEqual([])
  })

  it('a prompt with no explicit ask reports missing-goal', () => {
    const res = analyzePromptClarity('the retry loop of the service worker module and its history')
    expect(res.findings).toContainEqual({ code: 'missing-goal' })
    const vague = analyzePromptClarity('hmm?')
    expect(vague.findings).toContainEqual({ code: 'missing-goal' })
  })

  it('a prompt with no constraints cue and no code reports missing-constraints', () => {
    const res = analyzePromptClarity('How do I write a retry loop?')
    expect(res.findings).toContainEqual({ code: 'missing-constraints' })
  })

  it('a fenced code block counts as constraints context', () => {
    const res = analyzePromptClarity(
      'How do I write a retry loop?\n```\nwhile (true) { await fn() }\n```'
    )
    expect(res.findings).not.toContainEqual({ code: 'missing-constraints' })
    expect(res.findings).toContainEqual({ code: 'missing-output' })
  })

  it('a prompt with no output cue reports missing-output', () => {
    const res = analyzePromptClarity(
      'Fix my webpack config in TypeScript, must keep loaders intact'
    )
    expect(res.findings).toContainEqual({ code: 'missing-output' })
  })

  it('an empty draft yields nothing to analyze (no fabricated findings)', () => {
    expect(analyzePromptClarity('   ').findings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Acceptance 2 — "Rewrites preserve code and attachments verbatim."
// ---------------------------------------------------------------------------

describe('splitPromptSegments — the verbatim segmentation', () => {
  it('splits prose, fenced code and attachment tokens', () => {
    const text =
      'Explain the diff below and keep @src/retry.ts working.\n```\nwhile (true) {}\n```\nthen run /skill tests'
    const segments = splitPromptSegments(text)
    const code = segments.filter((s) => s.kind === 'code')
    const attachments = segments.filter((s) => s.kind === 'attachment')
    expect(code.length).toBe(1)
    expect(code[0]!.text).toBe('```\nwhile (true) {}\n```')
    expect(attachments.map((s) => s.text)).toEqual(['@src/retry.ts', '/skill'])
  })

  it('never treats and/or or https:// as an attachment token', () => {
    const segments = splitPromptSegments('compare and/or merge https://example.com/a paths')
    expect(segments.filter((s) => s.kind === 'attachment')).toEqual([])
  })
})

describe('scaffoldRewrite — the deterministic engine', () => {
  const original =
    'How do I write a retry loop?\n```\nwhile (true) { await fn() }\n```\nattach @src/retry.ts and use /skill tests'

  it('keeps the fenced code, the @file and the /skill token byte-identical', () => {
    const findings = analyzePromptClarity(original).findings
    const rewritten = scaffoldRewrite(original, findings, {})
    expect(rewritten).toBeTruthy()
    // Byte-identical verbatim segments (acceptance 2).
    expect(rewritten).toContain('```\nwhile (true) { await fn() }\n```')
    expect(rewritten).toContain('@src/retry.ts')
    expect(rewritten).toContain('/skill tests')
    // The user's prose is preserved verbatim (wrapped, never reworded).
    expect(rewritten).toContain('How do I write a retry loop?')
    // Sections follow the findings: the fence already carries constraints,
    // so only the missing-output scaffold is added.
    expect(rewritten).toContain('Expected output:')
    expect(rewritten).not.toContain('Constraints:')
  })

  it('a prompt missing both constraints and output gets both scaffold sections', () => {
    const plain = 'How do I write a retry loop?'
    const rewritten = scaffoldRewrite(plain, analyzePromptClarity(plain).findings, {})
    expect(rewritten).toContain('Constraints:')
    expect(rewritten).toContain('Expected output:')
    expect(rewritten).toContain(plain)
  })

  it('language-preserving: French and Chinese prose pass through byte-identical', () => {
    const fr = 'Réparer la boucle de réessai du module sans changer l’API publique'
    const findingsFr = analyzePromptClarity(fr).findings
    const rewrittenFr = scaffoldRewrite(fr, findingsFr, {})
    expect(rewrittenFr).toContain(
      'Réparer la boucle de réessai du module sans changer l’API publique'
    )
    const zh = '帮我把这个重试循环改成支持取消的版本'
    const rewrittenZh = scaffoldRewrite(zh, analyzePromptClarity(zh).findings, {})
    expect(rewrittenZh).toContain('帮我把这个重试循环改成支持取消的版本')
  })

  it('no findings → no suggestion (nothing fabricated)', () => {
    const good =
      'Rewrite the retry loop in TypeScript using AbortController.\nExpected output: the full function.'
    expect(buildScaffoldSuggestion(good, {})).toBe(null)
  })

  it('the suggestion carries findings, rationale slugs and the M94 LCS diff', () => {
    const suggestion = buildScaffoldSuggestion('How do I write a retry loop?', {})
    expect(suggestion).toBeTruthy()
    if (!suggestion) return
    expect(suggestion.findings.map((f) => f.code)).toContain('missing-constraints')
    expect(suggestion.rationale).toContain('missing-constraints')
    expect(suggestion.diff.length).toBeGreaterThan(0)
    expect(suggestion.diff.some((line) => line.kind === 'added')).toBe(true)
    expect(suggestion.changed).toBe(true)
    expect(suggestion.original).toBe('How do I write a retry loop?')
    expect(suggestion.rewritten).toContain('How do I write a retry loop?')
  })
})

describe('verifyVerbatimSegments — the AI reply guard', () => {
  const original = 'Explain and fix.\n```\nconst x = 1\n```\nkeep @src/a.ts'

  it('a reply that keeps every verbatim segment passes', () => {
    const reply = 'Rewritten prose.\n```\nconst x = 1\n```\nkeep @src/a.ts'
    expect(verifyVerbatimSegments(original, reply)).toEqual({ ok: true, missing: [] })
  })

  it('a reply that dropped a code block or an attachment FAILS', () => {
    const reply = 'Rewritten prose without the code.'
    expect(verifyVerbatimSegments(original, reply).ok).toBe(false)
    expect(verifyVerbatimSegments(original, reply).missing).toContain('```\nconst x = 1\n```')
    expect(verifyVerbatimSegments(original, '```\nconst x = 1\n``` only').missing).toContain(
      '@src/a.ts'
    )
  })
})

// ---------------------------------------------------------------------------
// Acceptance 3 — the latency budget IS the deadline
// ---------------------------------------------------------------------------

describe('planRewriteRun — the opt-in gate and the deadline', () => {
  const NATIVE = {
    rewriteEnabled: true,
    aiEnabled: true,
    rewriter: 'available' as const,
    promptApi: 'unavailable' as const,
  }

  it('a disabled opt-in degrades ("Opt-in setting")', () => {
    const res = planRewriteRun({ text: 'x' }, { ...NATIVE, rewriteEnabled: false })
    expect(res).toEqual({ kind: 'degraded', reason: 'disabled' })
  })

  it('the native rewriter wins when the AI tier is on and available', () => {
    const res = planRewriteRun({ text: 'How do I do this?' }, NATIVE)
    expect(res).toEqual({ kind: 'native', api: 'rewriter', timeoutMs: REWRITE_MAX_TIMEOUT_MS })
  })

  it('the prompt API is the second native choice, the scaffold the fallback', () => {
    const promptOnly = {
      ...NATIVE,
      rewriter: 'unavailable' as const,
      promptApi: 'available' as const,
    }
    expect(planRewriteRun({ text: 'x' }, promptOnly)).toEqual({
      kind: 'native',
      api: 'prompt',
      timeoutMs: REWRITE_MAX_TIMEOUT_MS,
    })
    const none = { ...NATIVE, rewriter: 'unavailable' as const, promptApi: 'unavailable' as const }
    expect(planRewriteRun({ text: 'x' }, none)).toEqual({
      kind: 'scaffold',
      timeoutMs: REWRITE_MAX_TIMEOUT_MS,
    })
    // The scaffold engine answers even with the AI tier off — offline.
    expect(planRewriteRun({ text: 'x' }, { ...none, aiEnabled: false })).toEqual({
      kind: 'scaffold',
      timeoutMs: REWRITE_MAX_TIMEOUT_MS,
    })
  })

  it('every request is deadline-capped at 2 s ("p95 latency < 2 s")', () => {
    const res = planRewriteRun({ text: 'x', timeoutMs: 10_000 }, NATIVE)
    expect(res.kind).toBe('native')
    if (res.kind !== 'native') return
    expect(res.timeoutMs).toBeLessThanOrEqual(REWRITE_MAX_TIMEOUT_MS)
    expect(REWRITE_MAX_TIMEOUT_MS).toBe(2000)
  })

  it('the input guard refuses empty and oversized prompts', () => {
    expect(planRewriteRun({ text: '   ' }, NATIVE)).toEqual({
      kind: 'degraded',
      reason: 'empty-input',
    })
    const big = 'x'.repeat(REWRITE_MAX_INPUT_CHARS + 1)
    expect(planRewriteRun({ text: big }, NATIVE)).toEqual({
      kind: 'degraded',
      reason: 'input-too-large',
    })
  })
})

// ---------------------------------------------------------------------------
// Acceptance 1 — "No change applied without explicit accept."
// ---------------------------------------------------------------------------

describe('planRewriteDecision — the accept/reject table', () => {
  const suggestion = {
    original: 'a',
    rewritten: 'a + scaffold',
    findings: [{ code: 'missing-goal' as RewriteFindingCode }],
    rationale: ['missing-goal'],
    diff: [],
    changed: true,
  }

  it("only 'accept' yields text — and exactly the suggested text", () => {
    const accepted = planRewriteDecision('accept', suggestion)
    expect(accepted).toEqual({ action: 'accept', text: 'a + scaffold' })
    const rejected = planRewriteDecision('reject', suggestion)
    expect(rejected).toEqual({ action: 'reject' })
    expect('text' in rejected).toBe(false)
  })

  it('the module is egress-clean ("Works offline" discipline)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../src/features/prompt-rewrite.ts'),
      'utf8'
    )
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
      .join('\n')
    for (const pattern of AI_EGRESS_BLOCKED_PATTERNS) {
      expect(stripped.includes(pattern)).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------
// Scope — "Learn from accept/reject locally to tune style."
// ---------------------------------------------------------------------------

describe('the feedback ledger — local learning, codes only', () => {
  it('records accept/reject per finding code with the schema tag', () => {
    let ledger = emptyRewriteFeedback()
    expect(ledger.schema).toBe(REWRITE_FEEDBACK_SCHEMA)
    ledger = recordFeedback(ledger, ['missing-goal', 'missing-output'], true, 1)
    ledger = recordFeedback(ledger, ['missing-goal'], false, 2)
    expect(ledger.entries).toEqual([
      { code: 'missing-goal', accepted: true, at: 1 },
      { code: 'missing-output', accepted: true, at: 1 },
      { code: 'missing-goal', accepted: false, at: 2 },
    ])
  })

  it('tuneFindings suppresses a code whose accept rate fell below 25% (≥ 5 samples)', () => {
    let ledger = emptyRewriteFeedback()
    // missing-goal: 1 accept, 4 rejects over 5 samples → 20% → suppressed.
    ledger = recordFeedback(ledger, ['missing-goal'], true, 1)
    for (let i = 2; i <= 5; i++) ledger = recordFeedback(ledger, ['missing-goal'], false, i)
    // missing-output: 5 accepts → 100% → kept.
    for (let i = 1; i <= 5; i++) ledger = recordFeedback(ledger, ['missing-output'], true, i)
    const tuned = tuneFindings(ledger, [{ code: 'missing-goal' }, { code: 'missing-output' }])
    expect(tuned.findings).toEqual([{ code: 'missing-output' }])
    expect(tuned.suppressed).toEqual(['missing-goal'])
    // Under the sample floor nothing is suppressed (no premature hiding).
    const young = tuneFindings(emptyRewriteFeedback(), [{ code: 'missing-goal' }])
    expect(young.findings).toEqual([{ code: 'missing-goal' }])
    expect(young.suppressed).toEqual([])
  })

  it('the ledger caps at the newest entries', () => {
    let ledger = emptyRewriteFeedback()
    for (let i = 0; i < 220; i++) ledger = recordFeedback(ledger, ['missing-goal'], true, i)
    expect(ledger.entries.length).toBeLessThanOrEqual(200)
    expect(ledger.entries[ledger.entries.length - 1]!.at).toBe(219)
  })

  it('the stored ledger parses fail-closed', () => {
    const good = recordFeedback(emptyRewriteFeedback(), ['missing-goal'], true, 5)
    expect(parseRewriteFeedback(JSON.parse(JSON.stringify(good)))).toEqual({
      ok: true,
      ledger: good,
    })
    expect(parseRewriteFeedback({ schema: 'other/v1', entries: [] })).toEqual({
      ok: false,
      reason: 'schema',
    })
    expect(
      parseRewriteFeedback({
        schema: REWRITE_FEEDBACK_SCHEMA,
        entries: [{ code: 'nope', accepted: 'yes', at: 1 }],
      })
    ).toEqual({ ok: false, reason: 'shape' })
  })
})
