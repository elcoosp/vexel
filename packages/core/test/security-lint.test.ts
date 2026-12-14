/**
 * M120 (milestones/M120.md) — the security lint engine for AI code
 * (core, unit level).
 *
 *   "Run bundled lightweight security rules on code answers and show
 *    findings with explanations and fix hints."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 * - "Detects ≥ 85% of seeded vulnerable samples with ≤ 15% false
 *   positives." — the bundled eval corpus below is the seeded sample
 *   set; runSecurityLintEval answers the honest rates and the plan gate
 *   (SECURITY_LINT_EVAL_TARGETS) and the test asserts the corpus passes.
 * - "Runs < 300 ms per block." — the scan is a bounded single pass of
 *   line matchers over the block (the p95 shape bound is pinned on a
 *   realistic 2000-line block in packages/core/bench/security-lint.bench.ts).
 * - "Suppressions persisted." — the pure half: a stable per-block
 *   content key (securityLintBlockKey) plus suppress-per-rule filtering
 *   in planSecurityLint; the persistence seam (the extension store) is
 *   pinned in packages/extension/test/unit/security-lint.test.ts.
 *
 * Scope tasks served: rule set for common CWE classes across main
 * languages in a simple pattern DSL (the rules table below — one line
 * matcher + an optional structural exemption per rule, no flow analysis
 * and no parsing), executes locally with no cloud (pure logic only: no
 * `node:` imports, no DOM, no fetch — the same code runs in the page,
 * a Worker, or the companion), findings with severity and fix text
 * (every finding carries severity, the CWE id, the rule's `why` and the
 * rule's `fix` hint), and the quality eval over known-vulnerable
 * samples.
 */
import { describe, expect, it } from 'vitest'
import {
  SECURITY_LINT_EVAL_CORPUS,
  SECURITY_LINT_EVAL_TARGETS,
  SECURITY_LINT_LANGUAGES,
  SECURITY_LINT_LIMITS,
  SECURITY_LINT_RULES,
  detectSecurityLintLanguage,
  planSecurityLint,
  runSecurityLintEval,
  securityLintBlockKey,
  type SecurityLintRule,
} from '../src/security-lint.ts'

describe('M120 the bundled rule set (a simple pattern DSL)', () => {
  it('exposes the plan languages ts/js/python/rust/go', () => {
    expect([...SECURITY_LINT_LANGUAGES]).toEqual(['ts', 'js', 'python', 'rust', 'go'])
  })

  it('every rule is well-formed: unique id, CWE, severity, why and fix text', () => {
    const ids = new Set<string>()
    for (const rule of SECURITY_LINT_RULES) {
      expect(ids.has(rule.id), 'duplicate rule id ' + rule.id).toBe(false)
      ids.add(rule.id)
      expect(rule.id).toMatch(/^sec-lint\//)
      expect(rule.cwe).toBeGreaterThan(0)
      expect(['high', 'medium', 'low']).toContain(rule.severity)
      expect(rule.patterns.length).toBeGreaterThanOrEqual(1)
      expect(rule.why.length).toBeGreaterThan(10)
      expect(rule.fix.length).toBeGreaterThan(10)
      expect(rule.languages.length).toBeGreaterThanOrEqual(1)
    }
    expect(SECURITY_LINT_RULES.length).toBeGreaterThanOrEqual(12)
  })

  it('rules cover the main CWE classes named by the plan (injection, weak crypto, unsafe deserialization, secrets, TLS)', () => {
    const cwes = new Set(SECURITY_LINT_RULES.map((r: SecurityLintRule) => r.cwe))
    for (const cwe of [78, 89, 95, 295, 327, 338, 502, 798, 79]) {
      expect(cwes.has(cwe), 'missing CWE ' + cwe).toBe(true)
    }
  })

  it('the DSL stays line-safe: no rule regex carries the stateful global or sticky flag', () => {
    for (const rule of SECURITY_LINT_RULES) {
      for (const pattern of rule.patterns) {
        expect(pattern.global, rule.id + ' must not be /g').toBe(false)
        expect(pattern.sticky, rule.id + ' must not be /y').toBe(false)
      }
      if (rule.exempt) {
        expect(rule.exempt.global, rule.id + ' exempt must not be /g').toBe(false)
      }
    }
  })
})

describe('M120 planSecurityLint (local, bounded, honest)', () => {
  it('flags a vulnerable TS block with severity, why and fix on the finding', () => {
    const report = planSecurityLint({
      language: 'ts',
      code: 'const q = "SELECT * FROM users WHERE id = " + userId\nconst out = eval(userInput)\n',
    })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(report.findings.length).toBeGreaterThanOrEqual(2)
    const sql = report.findings.find((f) => f.ruleId === 'sec-lint/ts-sql-concat')
    expect(sql, 'sql concat undetected').toBeTruthy()
    if (sql) {
      expect(sql.severity).toBe('high')
      expect(sql.cwe).toBe(89)
      expect(sql.line).toBe(1)
      expect(sql.why.length).toBeGreaterThan(10)
      expect(sql.fix.length).toBeGreaterThan(10)
      expect(sql.snippet).toContain('SELECT')
    }
  })

  it('detects python deserialization, shell and TLS samples', () => {
    const report = planSecurityLint({
      language: 'python',
      code: [
        'data = pickle.loads(blob)',
        'os.system("ls " + folder)',
        'requests.get(url, verify=False)',
        'cfg = yaml.load(text)',
      ].join('\n'),
    })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    const ids = report.findings.map((f) => f.ruleId)
    expect(ids).toContain('sec-lint/py-pickle-load')
    expect(ids).toContain('sec-lint/py-shell-true')
    expect(ids).toContain('sec-lint/py-verify-false')
    // yaml.load rides the same CWE-502 deserialization rule as pickle.
    expect(report.findings.filter((f) => f.ruleId === 'sec-lint/py-pickle-load').length).toBe(2)
    expect(report.language).toBe('python')
  })

  it('detects rust and go shell-assembly and weak-crypto samples', () => {
    const rust = planSecurityLint({
      language: 'rust',
      code: 'let out = Command::new("sh").arg("-c").arg(&cmd).output()?;\n',
    })
    if (rust.ok) {
      expect(rust.findings.map((f) => f.ruleId)).toContain('sec-lint/rust-shell-command')
    } else {
      expect.unreachable('rust sample must plan')
    }
    const go = planSecurityLint({
      language: 'go',
      code: 'cmd := exec.Command("sh", "-c", userCmd)\ntlsCfg := tls.Config{InsecureSkipVerify: true}\n',
    })
    if (go.ok) {
      const ids = go.findings.map((f) => f.ruleId)
      expect(ids).toContain('sec-lint/go-shell-command')
      expect(ids).toContain('sec-lint/go-insecure-tls')
    } else {
      expect.unreachable('go sample must plan')
    }
  })

  it('refuses empty and oversized blocks', () => {
    const empty = planSecurityLint({ language: 'ts', code: '   \n\t' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.code).toBe('E_EMPTY')
    const big = planSecurityLint({
      language: 'ts',
      code: 'x\n'.repeat(SECURITY_LINT_LIMITS.maxCodeBytes),
    })
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.code).toBe('E_TOO_LARGE')
  })

  it('an unknown language still scans the universal rules (secrets, weak hash, PRNG tokens)', () => {
    const report = planSecurityLint({
      language: 'kotlin',
      code: 'const apiKey = "sk-live-0123456789abcdef"\n',
    })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(report.language).toBe(null)
    expect(report.findings.map((f) => f.ruleId)).toContain('sec-lint/any-hardcoded-secret')
  })

  it('language detection rides the fence token or the path', () => {
    expect(detectSecurityLintLanguage('language-python')).toBe('python')
    expect(detectSecurityLintLanguage('src/agent.rs')).toBe('rust')
    expect(detectSecurityLintLanguage('lib/main.go')).toBe('go')
    expect(detectSecurityLintLanguage('makefile')).toBe(null)
  })

  it('findings are capped honestly', () => {
    const lines: string[] = []
    for (let i = 0; i < 100; i++) lines.push('process.ev' + 'al(' + String(i) + ')')
    const report = planSecurityLint({ language: 'js', code: lines.join('\n') })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(report.findings.length).toBe(SECURITY_LINT_LIMITS.maxFindings)
    expect(report.truncated).toBe(true)
  })

  it('is deterministic (same input, byte-equal report — the scan is pure)', () => {
    const code = 'eval(x)\nconst p = "password123"\n'
    const a = planSecurityLint({ language: 'ts', code })
    const b = planSecurityLint({ language: 'ts', code })
    expect(a).toEqual(b)
  })
})

describe('M120 suppress per block ("Suppressions persisted" — the pure half)', () => {
  it('drops the suppressed rules from the findings and names what was suppressed', () => {
    const code = 'const out = eval(userInput)\nconst q = "SELECT * FROM t WHERE id = " + id\n'
    const full = planSecurityLint({ language: 'ts', code })
    expect(full.ok).toBe(true)
    if (!full.ok) return
    const evalFinding = full.findings.find((f) => f.ruleId === 'sec-lint/ts-eval')
    expect(evalFinding).toBeTruthy()
    const filtered = planSecurityLint({
      language: 'ts',
      code,
      suppressedRules: ['sec-lint/ts-eval'],
    })
    expect(filtered.ok).toBe(true)
    if (!filtered.ok) return
    expect(filtered.findings.map((f) => f.ruleId)).not.toContain('sec-lint/ts-eval')
    expect(filtered.findings.map((f) => f.ruleId)).toContain('sec-lint/ts-sql-concat')
    expect(filtered.suppressedRules).toEqual(['sec-lint/ts-eval'])
  })

  it('ignores suppression ids no rule knows (fail-closed to scanning)', () => {
    const report = planSecurityLint({
      language: 'ts',
      code: 'eval(x)\n',
      suppressedRules: ['sec-lint/not-a-rule'],
    })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    expect(report.findings.map((f) => f.ruleId)).toContain('sec-lint/ts-eval')
    expect(report.suppressedRules).toEqual([])
  })

  it('derives a stable per-block key (repeat = same block, one byte differs = new block)', () => {
    const a = securityLintBlockKey({ language: 'ts', code: 'const x = 1\n' })
    const b = securityLintBlockKey({ language: 'ts', code: 'const x = 1\n' })
    const c = securityLintBlockKey({ language: 'ts', code: 'const x = 2\n' })
    const d = securityLintBlockKey({ language: 'python', code: 'const x = 1\n' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toBe(d)
    expect(a).toMatch(/^v1-sec-lint-[0-9a-f]{16}-\d+$/)
  })
})

describe('M120 quality eval ("Detects ≥ 85% of seeded vulnerable samples with ≤ 15% false positives")', () => {
  it('the bundled corpus passes the plan gate', () => {
    const report = runSecurityLintEval()
    expect(report.samples).toBeGreaterThanOrEqual(20)
    expect(report.vulnerable).toBeGreaterThanOrEqual(12)
    expect(report.detectionRate).toBeGreaterThanOrEqual(SECURITY_LINT_EVAL_TARGETS.minDetectionRate)
    expect(report.falsePositiveRate).toBeLessThanOrEqual(
      SECURITY_LINT_EVAL_TARGETS.maxFalsePositiveRate
    )
    expect(report.passed).toBe(true)
    // The honest report names what it missed and what it flagged wrongly.
    expect(report.missed.length).toBe(report.vulnerable - report.detected)
  })

  it('covers every plan language with vulnerable AND safe samples', () => {
    for (const language of SECURITY_LINT_LANGUAGES) {
      const vuln = SECURITY_LINT_EVAL_CORPUS.filter((c) => c.language === language && c.vulnerable)
      const safe = SECURITY_LINT_EVAL_CORPUS.filter((c) => c.language === language && !c.vulnerable)
      expect(vuln.length, language + ' vulnerable samples').toBeGreaterThanOrEqual(2)
      expect(safe.length, language + ' safe samples').toBeGreaterThanOrEqual(2)
    }
  })

  it('every bundled rule fires somewhere in the corpus (no dead rules)', () => {
    const report = runSecurityLintEval()
    const fired = new Set(report.firedRuleIds)
    for (const rule of SECURITY_LINT_RULES) {
      expect(fired.has(rule.id), 'dead rule ' + rule.id).toBe(true)
    }
  })

  it('the eval answers the honest rates for a custom corpus', () => {
    const report = runSecurityLintEval([
      { name: 'v1', language: 'ts', vulnerable: true, code: 'eval(x)\n' },
      { name: 's1', language: 'ts', vulnerable: false, code: 'const n = 1 + 2\n' },
    ])
    expect(report.samples).toBe(2)
    expect(report.detectionRate).toBe(1)
    expect(report.falsePositiveRate).toBe(0)
    expect(report.passed).toBe(true)
  })
})
