/**
 * M114 example — the pre-send prompt linter without a browser.
 *
 * Drives the pure tables the interception listeners and the findings card
 * share: the four-rule engine (missing context via the M113 clarity
 * checks, oversized via the size cap, secrets via the M18 core scanner,
 * personal data via the injected detector seam), the send decision table
 * ("Blocking rules prevent send only when configured." — the default modes
 * are warn, so the non-blocking default is a property of the defaults),
 * the per-rule mode configuration, the one-click fixes (atomic whole-text
 * before/after pairs — apply `after`, undo with `before`), and the
 * fail-open behavior a broken detector must show.
 *
 * A real deployment runs the same decision inside the send-time
 * interception (the M94 capture seam over the adapter's submit
 * affordances); this example runs the identical pure path offline.
 *
 * Run: node examples/prompt-lint.mts
 */
import { scanSecrets } from '../packages/core/src/secrets.ts'
import {
  DEFAULT_LINT_CONFIG,
  LINT_MAX_PROMPT_CHARS,
  decidePromptSend,
  lintPrompt,
  planLintFix,
  type LintPiiDetector,
} from '../packages/extension/src/features/prompt-lint.ts'

// The M115-shaped detector the extension wiring will install (M115 lands
// the real engine; the seam is the same shape).
const piiDetector: LintPiiDetector = {
  detect: (text: string) => {
    const out: { id: string; kind: string; masked: string; where: string }[] = []
    const re = /[\w.+-]+@[\w-]+\.[\w.]+/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const at = m.index
      out.push({
        id: 'pii-email-' + out.length,
        kind: 'email',
        masked: 'j•••@example.com',
        where: 'line ' + text.slice(0, at).split('\n').length,
      })
    }
    return out
  },
  redact: (text: string) => text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<EMAIL_1>') || null,
}

const DRAFT = [
  'Deploy the staging worker and check why the retry loop fails.',
  'The staging credential is AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 — rotate it after.',
  'Contact jane@example.com if the deploy window moves.',
].join('\n')

// 1. The engine: four rules, findings masked.
const { findings } = lintPrompt(DRAFT, DEFAULT_LINT_CONFIG, { pii: piiDetector })
console.log('findings:')
for (const f of findings) {
  console.log(
    ' ',
    f.ruleId.padEnd(16),
    f.code.padEnd(20),
    f.severity.padEnd(5),
    f.where.padEnd(8),
    f.masked || '—',
    f.fix ? '(fix: ' + f.fix.kind + ')' : '(no auto-fix — ' + f.docsSlug + ')'
  )
}

// 2. Cross-check: the secrets rule IS the M18 engine.
console.log(
  '\nM18 scanSecrets sees the same span:',
  scanSecrets(DRAFT).findings.map((f) => f.ruleId)
)

// 3. The non-blocking default: findings ride along, the send proceeds.
const warnDecision = decidePromptSend(DRAFT, DEFAULT_LINT_CONFIG, { pii: piiDetector })
console.log(
  '\ndefault modes  :',
  warnDecision.action,
  '— draft unchanged?',
  warnDecision.content === DRAFT
)

// 4. "Blocking rules prevent send only when configured."
const blockConfig = {
  ...DEFAULT_LINT_CONFIG,
  modes: { ...DEFAULT_LINT_CONFIG.modes, secrets: 'block' as const },
}
const blocked = decidePromptSend(DRAFT, blockConfig, { pii: piiDetector })
console.log(
  'secrets=block  :',
  blocked.action,
  '— content emptied?',
  JSON.stringify(blocked.content)
)

// 5. Per-rule disable: the mode table is the enable/disable + blocking config.
const offConfig = {
  ...DEFAULT_LINT_CONFIG,
  modes: { ...DEFAULT_LINT_CONFIG.modes, secrets: 'off' as const, pii: 'off' as const },
}
console.log(
  'secrets+pii off:',
  decidePromptSend(DRAFT, offConfig).findings.map((f) => f.ruleId)
)

// 6. Fail-open: a detector that throws never blocks a send. (The pii rule
// is set to block here and the draft carries NO secret, so ONLY the broken
// pii rule could block — it stays silent and the send proceeds.)
const broken: LintPiiDetector = {
  detect: () => {
    throw new Error('boom')
  },
  redact: () => null,
}
const failOpen = decidePromptSend(
  'Review the retry loop in the attached plan, please.',
  {
    ...DEFAULT_LINT_CONFIG,
    modes: { ...DEFAULT_LINT_CONFIG.modes, pii: 'block' as const },
  },
  { pii: broken }
)
console.log(
  'broken detector:',
  failOpen.action,
  '(fail-open — only the broken pii rule could block)'
)

// 7. One-click fixes: atomic whole-text pairs — apply `after`, undo `before`.
const secretFix = planLintFix('redact-secrets', DRAFT)
console.log('\nredact-secrets :', secretFix?.after.split('\n')[1])
const piiFix = planLintFix('redact-pii', DRAFT, { pii: piiDetector })
console.log('redact-pii     :', piiFix?.after.split('\n')[2])
const structureFix = planLintFix(
  'scaffold-structure',
  'How do I write a retry loop?\n```\nwhile (true) {}\n```'
)
console.log(
  'scaffold fix preserves the fence verbatim:',
  structureFix?.after.includes('```\nwhile (true) {}\n```')
)
console.log('undo = restore `before` (the original draft):', secretFix?.before === DRAFT)

// 8. The engine cap: oversized drafts answer with the size finding only.
const oversized = lintPrompt('x'.repeat(LINT_MAX_PROMPT_CHARS + 1), DEFAULT_LINT_CONFIG)
console.log(
  '\noversized rule :',
  oversized.findings.map((f) => f.code)
)
