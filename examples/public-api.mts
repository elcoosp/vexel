/**
 * M146 example — the public API and CLI automation without a browser.
 *
 * Walks the milestone the plan scopes ("Provide a documented automation
 * surface: a `vexel` CLI controlling the browser session through the
 * companion (open thread, attach, insert prompt without sending) and a
 * restricted external messaging API."):
 *
 *   1. "CLI commands: vexel attach, vexel insert, vexel open, vexel
 *      pack." — the pure verb→wire plans, pack's two-step included.
 *   2. "Externally connectable messaging restricted to allowlisted
 *      extension IDs with permission prompt." — the caller decision:
 *      unknown rejected, unconsented prompted, consented allowed.
 *   3. "No send command (guardrails M96)." — the send guardrail refuses
 *      every send-shaped name.
 *   4. "Rate limits and auditing." — the per-caller sliding window and
 *      the audit targets.
 *
 * Run: node examples/public-api.mts
 */
import {
  AUTOMATION_METHODS,
  AutomationRateLimiter,
  automationAuditTarget,
  parseAutomationParams,
  planAutomationCli,
  planCallerConsent,
  planExternalCaller,
  resolveAutomationMethod,
  type AutomationCliError,
  type AutomationCliPlan,
} from '../packages/core/src/public-api.ts'

const CALLER = 'abcdefghijklmnopabcdefghijklmnop'

// 1. The CLI plans (the pure verb→wire table the CLI executes).
console.log('1. the CLI verbs — no send command exists')
for (const argv of [
  ['insert', '--text', 'please review the diff in src/index.ts'],
  ['attach', 'logs/run.txt', 'notes.md'],
  ['open', '--thread', 't-9'],
  ['pack', 'reports'],
]) {
  const plan = planAutomationCli(argv)
  if (plan.ok) {
    const call = (plan as AutomationCliPlan).call
    console.log(
      '   vexel ' +
        argv.join(' ') +
        '  →  ' +
        call.method +
        ' ' +
        JSON.stringify(call.params) +
        ((plan as AutomationCliPlan).then !== undefined
          ? '  then  ' + (plan as AutomationCliPlan).then!.method
          : '')
    )
  }
}
const sendAttempt = planAutomationCli(['send', 'everything']) as AutomationCliError
console.log('   vexel send everything  →  ' + sendAttempt.error)

// 2. The external caller decision (allowlist + consent + prompt).
console.log('2. the external messaging gate')
const state = { allowlist: [CALLER], consented: [] }
const unknown = planExternalCaller({
  callerId: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  allowlist: state.allowlist,
  consented: state.consented,
})
console.log('   spoofed caller  →', unknown.ok ? 'ALLOWED (bug!)' : unknown.reason)
const unconsented = planExternalCaller({
  callerId: CALLER,
  allowlist: state.allowlist,
  consented: state.consented,
})
if (!unconsented.ok && unconsented.reason === 'PERMISSION_REQUIRED') {
  console.log('   unconsented     → PERMISSION_REQUIRED')
  console.log('   prompt: ' + unconsented.prompt!.text)
}
const granted = planCallerConsent({ action: 'authorize', callerId: CALLER, consented: [] })
const consented = planExternalCaller({
  callerId: CALLER,
  allowlist: state.allowlist,
  consented: granted.ok ? granted.consented : [],
})
console.log('   after authorize →', consented.ok ? 'allowed (open/attach/insert only)' : consented)

// 3. The send guardrail (the vocabulary is the gate).
console.log('3. the send guardrail')
for (const hostile of ['automation.send', 'composer.send', 'automation.submit', 'send']) {
  const verdict = resolveAutomationMethod(hostile)
  console.log('   ' + hostile.padEnd(20) + '→ ' + (verdict.ok ? 'ALLOWED (bug!)' : verdict.reason))
}
const sendParam = parseAutomationParams('automation.insert', { text: 'x', send: true })
console.log('   insert with a send param →', sendParam.ok ? 'ALLOWED (bug!)' : sendParam.reason)

// 4. The rate limit and the audit targets.
console.log('4. rate limits and auditing')
const limiter = new AutomationRateLimiter()
let spent = 0
let refused: number | null = null
for (let i = 0; i < 35; i++) {
  const verdict = limiter.trySpend(CALLER, i)
  if (verdict.ok) spent++
  else refused = verdict.retryAfterMs
}
console.log(
  '   ' +
    String(spent) +
    ' calls accepted, then refused (retry in ' +
    String(refused) +
    ' ms) — cap ' +
    String(30) +
    '/min per caller'
)
console.log('   the audited methods:', AUTOMATION_METHODS.join(', '), '+ automation.authorize')
console.log(
  '   audit targets: open →',
  automationAuditTarget('automation.open', { threadId: 't-9' })
)
console.log(
  '                 attach →',
  automationAuditTarget('automation.attach', { paths: ['a', 'b'] })
)
console.log('                 insert →', automationAuditTarget('automation.insert', {}))
