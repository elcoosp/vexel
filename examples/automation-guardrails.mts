/**
 * M96 example — automation guardrails end to end, without the extension:
 * the deny table (kill switch → gesture freshness → send rate), the
 * trusted-gesture rule, the mutation path and the sliding-window
 * recovery.
 *
 * Run: node examples/automation-guardrails.mts
 */

import {
  AUTOMATION_GESTURE_MAX_AGE_MS,
  AUTOMATION_MAX_SENDS_PER_MINUTE,
  createAutomationGuardrails,
} from '../packages/core/src/automation-guardrails.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. "Send actions require recent trusted user gesture."
section('1. a send attempt with no human gesture is refused')
const guard = createAutomationGuardrails()
const noGesture = guard.planSend(1_000)
if (noGesture.ok) throw new Error('a no-gesture send must deny')
console.log('planSend(1000) →', noGesture.code, '—', noGesture.reason)

guard.noteGesture(1_000)
const fresh = guard.planSend(2_000)
if (!fresh.ok) throw new Error('a fresh-gesture send must allow')
guard.noteSend(2_000)
console.log('after noteGesture(1000): planSend(2000) → allowed, send recorded')

// ---------------------------------------------------------------------------
// 2. Staleness: the gesture must be RECENT, not just present.
section('2. a stale gesture refuses the send')
guard.noteGesture(0)
const stale = guard.planSend(AUTOMATION_GESTURE_MAX_AGE_MS + 1)
if (stale.ok) throw new Error('a stale-gesture send must deny')
console.log(
  'planSend(' + String(AUTOMATION_GESTURE_MAX_AGE_MS + 1) + ') →',
  stale.code,
  '— the gesture aged out of the ' + String(AUTOMATION_GESTURE_MAX_AGE_MS) + ' ms window'
)

// ---------------------------------------------------------------------------
// 3. "Max rate per minute." — a sliding window, not all time.
section('3. the per-minute send cap denies the (max+1)-th send')
const rate = createAutomationGuardrails()
rate.noteGesture(0)
for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE; i++) {
  if (!rate.planSend(1_000 + i).ok) throw new Error('send ' + String(i) + ' must allow')
  rate.noteSend(1_000 + i)
}
const capped = rate.planSend(2_000)
if (capped.ok) throw new Error('the send over the cap must deny')
console.log(
  'after ' + String(AUTOMATION_MAX_SENDS_PER_MINUTE) + ' sends: planSend(2000) →',
  capped.code
)
rate.noteGesture(1_000 + 60_000)
const drained = rate.planSend(1_100 + 60_000)
if (!drained.ok) throw new Error('the window must drain')
console.log('after the window drains: planSend → allowed again (sliding, not all-time)')

// ---------------------------------------------------------------------------
// 4. "Kill switch to disable automation globally."
section('4. the kill switch short-circuits everything')
const killed = createAutomationGuardrails({ killSwitch: true })
killed.noteGesture(1_000)
for (const plan of [killed.planSend(1_100), killed.planMutation(1_100)] as const) {
  if (plan.ok) throw new Error('the kill switch must deny')
  console.log('killSwitch=true:', plan.code, '(both sends and host mutations)')
}
killed.setKillSwitch(false)
if (!killed.planMutation(1_100).ok) throw new Error('releasing the switch must allow')
console.log('switch back on → planMutation allowed again')

// ---------------------------------------------------------------------------
// 5. The host-mutation path: gesture + kill switch, no rate spend.
section('5. host mutations ride the user intent, not the send budget')
const chips = createAutomationGuardrails()
chips.noteGesture(0)
for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE + 5; i++) {
  if (!chips.planMutation(i).ok) throw new Error('mutations never rate-limit')
}
console.log(
  String(AUTOMATION_MAX_SENDS_PER_MINUTE + 5) + ' mutations pass; send window untouched:',
  chips.snapshot().sendTimestamps.length === 0 ? 'empty' : 'SPENT (bug)'
)

console.log('\nM96 policy doc: docs/security/automation-policy.md')
console.log('ADR: docs/adr/0085-automation-guardrails.md')
