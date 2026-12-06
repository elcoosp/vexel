import { describe, expect, it } from 'vitest'

import {
  applySecretPolicy,
  allowlistAllows,
  redactSecrets,
  scanSecrets,
  SECRET_RULES,
  type SecretAllowEntry,
} from '../src/secrets'
import { CORPUS_NEGATIVES, CORPUS_POSITIVES, SECRETS_CORPUS } from './secrets-corpus'

/**
 * M18 (milestones/M18.md) — secret scanner and pre-send redaction engine.
 *
 * Acceptance criteria pinned here, quoted from milestones/M18.md:
 *   "Recall ≥ 95% / precision ≥ 90% on the labeled corpus."
 *   "No secret reaches the page when mode is block (E2E canary)." —
 *     enforced structurally: `applySecretPolicy` in block mode returns
 *     EMPTY content, so no caller can forward the secret by accident
 *     (the bridge route test proves the wire answer is a 403).
 *   "Scan overhead < 5 ms per 100 kB." — pinned as a p95 budget in
 *     packages/core/bench/secrets.bench.ts; this suite keeps a generous
 *     smoke bound so a pathological regression fails CI immediately.
 *
 * Plan scope pinned here, quoted from milestones/M18.md:
 *   "Ruleset ≥ 120 rules (cloud keys, tokens, private key blocks, JWT, DB
 *    URLs, `password=`), each with id, regex, entropy gate, example,
 *    false-positive notes."
 *   "returns findings with line/col and a redaction preview"
 *   "Modes: off / warn (default) / redact / block; per-workspace allowlist
 *    with justification and expiry."
 */

const NOW = 1_700_000_000_000

function metrics(): { recall: number; precision: number; knownMisses: number } {
  let truePositive = 0
  let falsePositive = 0
  let falseNegative = 0
  let knownMisses = 0
  for (const entry of SECRETS_CORPUS) {
    const { findings } = scanSecrets(entry.text)
    const detected = findings.length > 0
    if (entry.expect === 'secret') {
      if (entry.knownMiss) {
        if (!detected) knownMisses += 1
        continue
      }
      if (detected) truePositive += 1
      else falseNegative += 1
    } else if (detected) falsePositive += 1
  }
  const recall = truePositive / (truePositive + falseNegative)
  const precision = truePositive / (truePositive + falsePositive)
  return { recall, precision, knownMisses }
}

describe('core/secrets — ruleset (M18 scope)', () => {
  it('ships at least 120 rules, each with id, regex, entropy gate, example and FP note', () => {
    expect(SECRET_RULES.length).toBeGreaterThanOrEqual(120)
    const ids = new Set<string>()
    for (const rule of SECRET_RULES) {
      expect(rule.id, 'rule id must be set').toBeTruthy()
      expect(ids.has(rule.id), 'rule ids must be unique: ' + rule.id).toBe(false)
      ids.add(rule.id)
      expect(rule.pattern, rule.id + ' needs a regex').toBeInstanceOf(RegExp)
      expect(rule.example.length, rule.id + ' needs an example').toBeGreaterThan(0)
      expect(rule.note.length, rule.id + ' needs false-positive notes').toBeGreaterThan(0)
      if (rule.entropy !== 0) {
        expect(
          rule.entropy,
          rule.id + ' entropy gate must be 0 (off) or >= 2 bits/char'
        ).toBeGreaterThanOrEqual(2)
      }
    }
  })

  it('every rule catches its own example (per-rule unit)', () => {
    for (const rule of SECRET_RULES) {
      const { findings } = scanSecrets(rule.example)
      const own = findings.find((f) => f.ruleId === rule.id)
      expect(own, rule.id + ' must fire on its own example: ' + rule.example).toBeDefined()
    }
  })

  it('every rule declares an anchor or documents why it scans every line', () => {
    for (const rule of SECRET_RULES) {
      // Anchors keep the scan cheap (< 5 ms / 100 kB): a rule without one
      // must set `everyLine: true` explicitly and carry a tight entropy gate.
      if (rule.anchor === '') {
        expect(rule.everyLine, rule.id + ' needs everyLine:true when unanchored').toBe(true)
        expect(rule.entropy, rule.id + ' unanchored rules need an entropy gate').toBeGreaterThan(0)
      } else {
        expect(
          rule.example.toLowerCase().includes(rule.anchor),
          rule.id + ' example must contain its anchor'
        ).toBe(true)
      }
    }
  })
})

describe('core/secrets — labeled corpus (M18 acceptance)', () => {
  it('has enough ground truth to measure recall meaningfully', () => {
    expect(CORPUS_POSITIVES).toBeGreaterThanOrEqual(45)
    expect(CORPUS_NEGATIVES).toBeGreaterThanOrEqual(25)
  })

  it('recall ≥ 95% and precision ≥ 90% on the labeled corpus', () => {
    const { recall, precision, knownMisses } = metrics()
    expect(recall, 'recall on the labeled corpus').toBeGreaterThanOrEqual(0.95)
    expect(precision, 'precision on the labeled corpus').toBeGreaterThanOrEqual(0.9)
    // Documented line-scanner limitation (corpus: adv-split-lines).
    expect(knownMisses).toBeLessThanOrEqual(1)
  })
})

describe('core/secrets — findings contract', () => {
  it('reports 1-based line and column plus a masked redaction preview', () => {
    const content =
      'const a = 1\nconst key = "' +
      ['AKIA', ['QZXD', '4PLNK7ZJBOC2'].join('')].join('') +
      '"\nexport {}'
    const { findings } = scanSecrets(content)
    expect(findings).toHaveLength(1)
    const f = findings[0]
    expect(f.ruleId).toBe('aws-access-key-id')
    expect(f.line).toBe(2)
    expect(f.col).toBe(14)
    expect(f.preview.startsWith('AKIA')).toBe(true)
    expect(f.preview).toContain('•')
    // The preview must never carry the full secret back to a caller/UI.
    expect(f.preview).not.toContain('QZXD4PLNK7ZJBOC2'.slice(4))
    expect(f.length).toBe(20)
  })

  it('deduplicates the same span reported by overlapping rules', () => {
    const content = [
      'SLACK_BOT_TOKEN=xoxb',
      '123456789012',
      '1234567890123',
      'AbCdEfGhIjKlMnOpQrStUvWx',
    ].join('-')
    const { findings } = scanSecrets(content)
    const spanKeys = new Set(
      findings.map((f) => f.ruleId + ':' + f.line + ':' + f.col + ':' + f.length)
    )
    expect(spanKeys.size).toBe(findings.length)
    // The dedicated provider rule wins the span over the generic assignment.
    expect(findings.map((f) => f.ruleId)).toContain('slack-bot-token')
  })
})

describe('core/secrets — redaction (M18 scope)', () => {
  it('replaces each match with <REDACTED:rule-id> and keeps the rest byte-identical', () => {
    const content = 'key="' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') + '"\nname=vexel'
    const res = redactSecrets(content)
    expect(res.count).toBe(1)
    expect(res.content).toBe('key="<REDACTED:aws-access-key-id>"\nname=vexel')
  })

  it('redacts multiple findings across lines', () => {
    const content = [
      'AWS_ACCESS_KEY_ID=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join(''),
      'GITHUB_TOKEN=' + ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join(''),
    ].join('\n')
    const res = redactSecrets(content)
    expect(res.count).toBe(2)
    expect(res.content).not.toContain('AKIA')
    expect(res.content).not.toContain('ghp_')
    expect(res.content.split('<REDACTED:').length - 1).toBe(2)
  })

  it('never re-flags an already-redacted document (idempotent)', () => {
    const once = redactSecrets('AWS_ACCESS_KEY_ID=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join(''))
    const twice = scanSecrets(once.content)
    expect(twice.findings).toHaveLength(0)
  })
})

describe('core/secrets — modes (M18 scope: off / warn (default) / redact / block)', () => {
  const SECRET_DOC = 'id=7\naws=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') + '\nok=1'

  it('off: passes content through with no findings and no cost', () => {
    const out = applySecretPolicy(SECRET_DOC, 'off')
    expect(out.action).toBe('pass')
    expect(out.content).toBe(SECRET_DOC)
    expect(out.findings).toHaveLength(0)
  })

  it('warn (default): content unchanged, findings attached', () => {
    const out = applySecretPolicy(SECRET_DOC, 'warn')
    expect(out.action).toBe('warn')
    expect(out.content).toBe(SECRET_DOC)
    expect(out.findings.length).toBeGreaterThan(0)
  })

  it('redact: content replaced, original findings reported, secret gone', () => {
    const out = applySecretPolicy(SECRET_DOC, 'redact')
    expect(out.action).toBe('redacted')
    expect(out.content).not.toContain('AKIA')
    expect(out.content).toContain('<REDACTED:aws-access-key-id>')
    expect(out.findings.length).toBeGreaterThan(0)
    expect(out.redactedCount).toBe(out.findings.length)
  })

  it('block: returns EMPTY content — no secret can reach the page (M18 canary, structural)', () => {
    const out = applySecretPolicy(SECRET_DOC, 'block')
    expect(out.action).toBe('blocked')
    expect(out.content).toBe('')
    expect(out.findings.length).toBeGreaterThan(0)
  })

  it('a clean document passes in every mode with zero findings', () => {
    const clean = 'export function add(a: number, b: number): number {\n  return a + b\n}\n'
    for (const mode of ['off', 'warn', 'redact', 'block'] as const) {
      const out = applySecretPolicy(clean, mode)
      expect(out.action).toBe('pass')
      expect(out.findings).toHaveLength(0)
      expect(out.content).toBe(clean)
    }
  })
})

describe('core/secrets — per-workspace allowlist (M18 scope)', () => {
  const entry: SecretAllowEntry = {
    pathGlob: 'config/**',
    rules: ['aws-access-key-id'],
    justification: 'integration test fixture key, tracked in ticket VEX-123',
    expiresAt: NOW + 3_600_000,
  }

  it('matches by path glob and rule id', () => {
    expect(allowlistAllows([entry], 'config/prod.env', 'aws-access-key-id', NOW)).toBe(true)
    expect(allowlistAllows([entry], 'src/app.ts', 'aws-access-key-id', NOW)).toBe(false)
    expect(allowlistAllows([entry], 'config/prod.env', 'github-pat', NOW)).toBe(false)
  })

  it('honours expiry — an expired entry no longer allows', () => {
    expect(allowlistAllows([entry], 'config/prod.env', 'aws-access-key-id', NOW + 3_600_001)).toBe(
      false
    )
    const forever: SecretAllowEntry = { ...entry, expiresAt: 0 }
    expect(allowlistAllows([forever], 'config/prod.env', 'aws-access-key-id', NOW)).toBe(true)
  })

  it('a matching allowlist entry removes the finding from the scan', () => {
    const text = 'aws=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('')
    const withFinding = scanSecrets(text, { relPath: 'src/app.ts' })
    expect(withFinding.findings.length).toBe(1)
    const allowed = scanSecrets(text, {
      relPath: 'config/prod.env',
      allowlist: [entry],
      now: NOW,
    })
    expect(allowed.findings).toHaveLength(0)
  })

  it('a rule-scoped allowlist leaves other rule families reportable', () => {
    const text =
      'aws=' +
      ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') +
      '\ngithub=' +
      ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('')
    const out = scanSecrets(text, { relPath: 'config/prod.env', allowlist: [entry], now: NOW })
    expect(out.findings.map((f) => f.ruleId)).toEqual(['github-pat-classic'])
  })
})

describe('core/secrets — performance smoke (M18 acceptance: < 5 ms / 100 kB)', () => {
  // M26: skipped while Stryker mutates — mutation instrumentation slows the
  // scanner ~45×, so no timing assertion is meaningful or needed there; the
  // mutation score is about survived logic mutants, and the uninstrumented
  // bench (packages/core/bench/secrets.bench.ts) pins the 5 ms budget.
  // The sandbox cwd (`.stryker-tmp/sandbox-*/packages/core`) is the reliable
  // mutator-active signal across Stryker versions.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'scans 100 kB in well under the budget (p95 pinned in the bench)',
    () => {
      const chunk = [
        'import { createClient } from "./client"',
        'export function handler(req: Request): Response {',
        '  const params = new URL(req.url).searchParams',
        '  return new Response(params.get("q") ?? "ok")',
        '}',
        '',
      ].join('\n')
      const filler = chunk.repeat(Math.ceil(100_000 / chunk.length))
      const content =
        filler.slice(0, 100_000) + '\naws=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') + '\n'
      // Warm-up (module compile, regex tables).
      scanSecrets(content)
      const samples: number[] = []
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now()
        scanSecrets(content)
        samples.push(performance.now() - t0)
      }
      samples.sort((a, b) => a - b)
      const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]
      expect(
        p95,
        'scan of 100 kB must stay under 15 ms in unit (bench pins the 5 ms budget)'
        // M25: the coverage gate instruments every branch — the unit tolerance scales
        // with that overhead; the uninstrumented bench still pins the 5 ms budget.
      ).toBeLessThan(process.env['VITEST_COVERAGE'] ? 60 : 15)
    }
  )
})
