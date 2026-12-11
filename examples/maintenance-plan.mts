/**
 * M196 example — the maintenance plan without an incident: the support
 * tiers, the deprecation policy, the runbook drills and the key
 * rotation, all pure, headless.
 *
 * Walks the four seams the milestone added, with NO clock reads, NO
 * secrets and NO hardware:
 * 1. the support tiers — the relative-window verdicts (supported /
 *    eol-soon / eol) for a stable and an LTS line, with the
 *    security-only rule that outlives the LTS window,
 * 2. the deprecation policy — the 90-day floor, the registry (the
 *    scheduled bridge retirement citing M104, the deprecated
 *    ui-tokens constants) and the honest dueForRemoval answers,
 * 3. the runbooks and drills — the registry over real seams, the
 *    recorded drills fresh at their dates, and one deliberately aged
 *    clock so the stale-drill violation names itself,
 * 4. the rotation procedure — the drift-patch signing key rotated over
 *    injected ports to a retired old key with the dual-verify window
 *    held, then the full deterministic maintenance digest.
 *
 * Run: node examples/maintenance-plan.mts
 */
import {
  DEPRECATIONS,
  MIN_DEPRECATION_NOTICE_DAYS,
  dueForRemoval,
  supportStatus,
  validateDeprecation,
} from '../packages/testkit/src/maintenance/lts.ts'
import {
  RUNBOOKS,
  checkDrillFreshness,
  renderMaintenanceDigest,
  simulateRotation,
  ROTATION_PROCEDURES,
} from '../packages/testkit/src/maintenance/runbooks.ts'

const DAY = 86_400_000
const T0 = Date.UTC(2029, 6, 1)

// 1. The support tiers: relative windows, three verdicts.
console.log('1. the support tiers (line released ' + new Date(T0).toISOString().slice(0, 10) + '):')
for (const tier of ['stable', 'lts'] as const) {
  for (const [label, asOf] of [
    ['+10d', T0 + 10 * DAY],
    ['+180d', T0 + 180 * DAY],
    ['+400d', T0 + 400 * DAY],
  ] as const) {
    const status = supportStatus(T0, tier, asOf)
    console.log(
      '   ' +
        tier.padEnd(7) +
        label +
        ' → ' +
        status.status.padEnd(8) +
        ' securityPatchEligible=' +
        String(status.securityPatchEligible)
    )
  }
}

// 2. The deprecation policy: the floor and the registry.
console.log('\n2. the deprecation policy:')
console.log('   the notice floor: ' + String(MIN_DEPRECATION_NOTICE_DAYS) + ' days')
for (const record of DEPRECATIONS) {
  const verdict = validateDeprecation(record)
  console.log(
    '   ' +
      record.id +
      ' (' +
      record.kind +
      ') ok=' +
      String(verdict.ok) +
      ' dueForRemoval(now+400d)=' +
      String(dueForRemoval(record, T0 + 400 * DAY))
  )
}

// 3. The runbooks: fresh drills at the recorded dates, stale later.
console.log('\n3. the runbooks and drills:')
for (const runbook of RUNBOOKS) {
  console.log(
    '   ' +
      runbook.id.padEnd(20) +
      'window ' +
      String(runbook.drillEveryDays) +
      'd — ' +
      runbook.drillCommand
  )
}
const fresh = checkDrillFreshness({ now: Date.UTC(2029, 6, 20) })
const stale = checkDrillFreshness({ now: Date.UTC(2029, 6, 20) + 400 * DAY })
console.log('   fresh at the recorded dates: ok=' + String(fresh.ok))
console.log(
  '   400 days later: ok=' +
    String(stale.ok) +
    ' — ' +
    (stale.violations[0] ?? { message: '' }).message.slice(0, 60) +
    '…'
)

// 4. The rotation procedure: dual window held, old key retired.
console.log('\n4. the drift-patch signing-key rotation:')
const procedure = ROTATION_PROCEDURES.find((entry) => entry.id === 'drift-patch-signing-key')!
const accepted = new Set<string>(['stale-key'])
const ledger = simulateRotation(procedure, {
  generateKeyPair: (keyId) => ({ keyId, algorithm: 'Ed25519' as const }),
  verify: (keyId, payload) => accepted.has(keyId) && payload.length > 0,
  store: (keyId) => {
    accepted.add(keyId)
    return keyId
  },
  retire: (keyId) => accepted.delete(keyId),
})
for (const entry of ledger.entries) {
  console.log('   ' + entry.step.padEnd(12) + entry.detail)
}
console.log(
  '   completed=' +
    String(ledger.completed) +
    ' dualVerifyHeld=' +
    String(ledger.dualVerifyHeld) +
    ' oldKeyRetired=' +
    String(ledger.oldKeyRetired)
)

// 5. The digest: the whole plan, deterministically.
console.log('\n5. the maintenance digest:')
console.log(renderMaintenanceDigest({ now: Date.UTC(2029, 6, 20) }))
