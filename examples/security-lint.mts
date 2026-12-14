/**
 * M120 example — the security lint engine without a browser.
 *
 * Drives the pure tables the card footer and the Apply gate share: the
 * bundled rule set for common CWE classes (the simple pattern DSL — one
 * line matcher + a structural exemption per rule, no flow analysis and
 * no parsing), the language scoping (fence token / path detection,
 * universal rules for unknown languages), the honest findings (severity,
 * CWE id, line, why, fix hint), the per-block suppressions keyed by the
 * stable content hash ("Suppressions persisted." — the extension store
 * uses exactly these keys), and the quality eval over the seeded
 * vulnerable/safe corpus ("Detects ≥ 85% of seeded vulnerable samples
 * with ≤ 15% false positives.").
 *
 * A real deployment runs the identical scan in the page (or a Worker,
 * or the companion — the module is pure) and renders the footer under
 * the code card; the save drawer warns on unsuppressed findings and
 * never blocks.
 *
 * Run: node examples/security-lint.mts
 */
import {
  SECURITY_LINT_EVAL_TARGETS,
  SECURITY_LINT_RULES,
  detectSecurityLintLanguage,
  planSecurityLint,
  runSecurityLintEval,
  securityLintBlockKey,
} from '../packages/core/src/security-lint.ts'

// 1. The bundled rule set: CWE classes × languages, severity, fix hint.
console.log('[rules]', SECURITY_LINT_RULES.length, 'bundled rules')
const bySeverity = { high: 0, medium: 0, low: 0 }
for (const rule of SECURITY_LINT_RULES) {
  bySeverity[rule.severity]++
}
console.log('  severity mix:', JSON.stringify(bySeverity))
const cwes = [...new Set(SECURITY_LINT_RULES.map((r) => r.cwe))].sort((a, b) => a - b)
console.log('  CWE classes:', cwes.map((c) => 'CWE-' + String(c)).join(' '))

// 2. Language scoping: fence tokens and paths resolve; unknown → the
// universal rules still ride (secrets, weak hash, PRNG tokens).
console.log('\n[language scoping]')
for (const token of ['language-python', 'src/agent.rs', 'lib/main.go', 'makefile']) {
  console.log(' ', token.padEnd(16), '→', detectSecurityLintLanguage(token) ?? 'universal only')
}

// 3. A vulnerable block linted: severity + line + why + fix per finding.
console.log('\n[lint] a vulnerable TS block')
const report = planSecurityLint({
  language: 'ts',
  code: [
    'const apiKey = "sk-live-0123456789abcdef"',
    'const q = "SELECT * FROM users WHERE id = " + userId',
    'const token = Math.random().toString(36).slice(2)',
  ].join('\n'),
})
if (report.ok) {
  for (const finding of report.findings) {
    console.log(
      '  ',
      finding.severity.padEnd(6),
      finding.ruleId,
      'L' + String(finding.line),
      '· ' + finding.title,
      '(CWE-' + String(finding.cwe) + ')'
    )
    console.log('    why:', finding.why.slice(0, 80) + '…')
    console.log('    fix:', finding.fix)
  }
}

// 4. Suppress per block: the stable content hash keys the persistence.
const blockKey = securityLintBlockKey({ language: 'ts', code: 'const out = eval(x)\n' })
const suppressed = planSecurityLint({
  language: 'ts',
  code: 'const out = eval(x)\n',
  suppressedRules: ['sec-lint/ts-eval'],
})
console.log('\n[suppress per block]')
console.log('  block key:', blockKey, '(the store key — the same hash on every turn)')
console.log(
  '  with sec-lint/ts-eval suppressed:',
  suppressed.ok && suppressed.findings.length === 0,
  '· suppressed:',
  JSON.stringify(suppressed.ok ? suppressed.suppressedRules : [])
)

// 5. The quality eval over the seeded corpus (the plan gate).
const evalReport = runSecurityLintEval()
console.log('\n[eval] "Detects ≥ 85% of seeded vulnerable samples with ≤ 15% false positives."')
console.log(
  '  samples:',
  evalReport.samples,
  '· vulnerable:',
  evalReport.vulnerable,
  '· detected:',
  evalReport.detected,
  '· false positives:',
  evalReport.falsePositives.length
)
console.log(
  '  detection rate:',
  (evalReport.detectionRate * 100).toFixed(1) + '%',
  '(target ≥ ' + String(SECURITY_LINT_EVAL_TARGETS.minDetectionRate * 100) + '%)'
)
console.log(
  '  false-positive rate:',
  (evalReport.falsePositiveRate * 100).toFixed(1) + '%',
  '(target ≤ ' + String(SECURITY_LINT_EVAL_TARGETS.maxFalsePositiveRate * 100) + '%)'
)
console.log('  gate:', evalReport.passed ? 'PASS' : 'FAIL')
if (evalReport.missed.length > 0) console.log('  missed:', evalReport.missed.join(', '))
