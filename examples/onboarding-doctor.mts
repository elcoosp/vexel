/**
 * M38 example — onboarding v2: verifiable tour steps, contextual tips and
 * the Doctor page engine.
 *
 * Walks the three pure seams the milestone added, with NO DOM and NO
 * extension runtime:
 * 1. the sandbox-composer skill verifier — the tour's step-1 completion
 *    check that can only ever accept the real built-in skills (the BUG-30
 *    honesty rule); the extension binds the same factory to BUILTIN_SKILLS,
 * 2. the contextual-tips controller — max 1 per session, dismissible,
 *    never in streaming (the pill itself rides the M33 notification centre),
 * 3. the doctor check engine — the options-page checks with fake ports so
 *    every failure mode and its fix action is visible headless.
 *
 * Run: node examples/onboarding-doctor.mts
 */
import { createSkillVerifier } from '../packages/extension/src/features/sandbox-skill.ts'
import { createTipController } from '../packages/extension/src/features/tips.ts'
import {
  runDoctorChecks,
  doctorSummary,
  type DoctorPorts,
} from '../packages/extension/src/doctor/doctor.ts'

// 1. The sandbox verifier, bound to the real builtin skill names exactly
// the way features/onboarding-steps.ts binds it for the tour.
const verify = createSkillVerifier([
  'review-pr',
  'debug-root-cause',
  'architect',
  'refactor-clean',
  'test-suite',
  'sql-perf',
])
for (const text of ['/review-pr check the retry loop', '/fix-bug', 'plain text', '/']) {
  console.log(`1. verify(${JSON.stringify(text)}) →`, JSON.stringify(verify(text)))
}

// 2. Contextual tips: the first decision spends the session cap, a
// streaming sample defers without spending it.
let streaming = true
const tips = createTipController({ isStreaming: () => streaming })
console.log('2. tip while streaming →', tips.maybeTip('save-code'), '(cap untouched)')
streaming = false
console.log('2. tip after streaming →', tips.maybeTip('save-code'), '(now shown)')
console.log('2. tip again →', tips.maybeTip('palette-open'), '(max 1 per session)')
console.log('2. dismiss →', tips.dismiss(), '; active =', String(tips.active))

// 3. The doctor engine over fake ports: two failure modes, each with its
// fix action; the options page binds the real ports and localizes.
const ports: DoctorPorts = {
  probeBridge: async () => ({ reachable: false, endpoint: null }),
  loadPairing: async () => ({ paired: false, expired: false }),
  folderStatus: async () => ({ connected: true, permission: 'lost' }),
  storageUsage: async () => ({ ok: true, ratio: 0.95 }),
  browserSupport: () => ({ supported: true }),
  degradedFeatures: () => ['palette'],
}
const findings = await runDoctorChecks(ports)
for (const f of findings) {
  if (f.status === 'ok') continue
  console.log(`3. ${f.id} [${f.status}] fix=${f.fix} — ${f.reason}`)
}
console.log('3. summary →', JSON.stringify(doctorSummary(findings)))
