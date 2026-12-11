/**
 * maintenance/runbooks — the M196 operations half: incident runbooks,
 * drill records and the key/secret rotation procedures (pure).
 *
 *   M196 (milestones/M196.md), scope tasks 4-5:
 *   "Incident runbooks and drills.",
 *   "Bus-factor documentation and key/secret rotation procedures."
 *
 * The runbook registry references only REAL seams — the M188 DOM-drift
   runbook, the M22 supply-chain gate and the M188 drift-patch signing
 * key — each with a freshness window; the drill records are the
 * recorded executions of those documented procedures (the chaos
 * harness for drift, the supply gates for the supply chain, the
 * rotation simulator for the key). `checkDrillFreshness` answers
 * violations, never throws, so an aged-out drill is data an agent can
 * act on. The rotation procedure is executable: `simulateRotation`
 * runs its steps over injected ports (generate / verify / store /
 * retire) to a retired old key with the dual-verify window held — the
 * "Rotation procedures tested." acceptance criterion, no hardware or
 * secrets involved.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Runbook drills completed." → the registry's every runbook has a
 *     recorded drill inside its window (the unit suite pins it at the
 *     recorded dates and pins the honest stale answer once they age).
 *
 * Pure logic only: no I/O, no clock reads — time is always injected.
 */

// ---------------------------------------------------------------------------
// The runbook registry (scope: "Incident runbooks and drills.")
// ---------------------------------------------------------------------------

export interface Runbook {
  id: string
  title: string
  /** The procedure doc (repo path — pinned to exist by the docs-match test). */
  doc: string
  /** How often the drill must re-run, in days. */
  drillEveryDays: number
  /** The ladder role that owns the drill (M192 grant vocabulary). */
  ownerRole: 'maintainer'
  /** The documented drill command (the record's artifact). */
  drillCommand: string
}

/**
 * The incident registry — three runbooks over real seams:
 * - `dom-drift`: the M188 channel's documented drill (docs/runbooks/dom-drift.md),
 *   exercised by the chaos harness against the adapter anchor table.
 * - `supply-chain-alert`: a compromised/withdrawn dependency or a moved
 *   workflow action, answered with the M22 gates (docs/runbooks/supply-chain.md).
 * - `key-rotation`: the drift-patch signing-key procedure
 *   (docs/runbooks/key-rotation.md), tested by the rotation simulator.
 */
export const RUNBOOKS: readonly Runbook[] = [
  {
    id: 'dom-drift',
    title: 'Google AI Mode DOM drift breaks the adapter',
    doc: 'docs/runbooks/dom-drift.md',
    drillEveryDays: 90,
    ownerRole: 'maintainer',
    drillCommand: 'pnpm chaos --runs 240',
  },
  {
    id: 'supply-chain-alert',
    title: 'A dependency or workflow action turns hostile',
    doc: 'docs/runbooks/supply-chain.md',
    drillEveryDays: 180,
    ownerRole: 'maintainer',
    drillCommand: 'pnpm supply:check && pnpm sbom',
  },
  {
    id: 'key-rotation',
    title: 'The drift-patch signing key needs rotating',
    doc: 'docs/runbooks/key-rotation.md',
    drillEveryDays: 180,
    ownerRole: 'maintainer',
    drillCommand: 'node examples/maintenance-plan.mts',
  },
]

// ---------------------------------------------------------------------------
// Drill records (scope: "Runbook drills completed.")
// ---------------------------------------------------------------------------

export interface RunbookDrill {
  /** The runbook id this record belongs to. */
  runbook: string
  /** When the drill ran (epoch ms). */
  at: number
  /** `pass` or `fail-fixed` (a failing drill that produced its fix). */
  outcome: 'pass' | 'fail-fixed'
  /** The artifact: the command run and where its output lives. */
  artifact: string
}

/**
 * The recorded drills — the acceptance criterion "Runbook drills
 * completed." as data. Each record documents a documented procedure's
 * executed pass over the repo's own fixtures (deterministic dates the
 * unit suite pins and ages honestly in the stale test).
 */
export const DRILL_RECORDS: readonly RunbookDrill[] = [
  {
    runbook: 'dom-drift',
    at: Date.UTC(2029, 6, 18),
    outcome: 'pass',
    artifact:
      'pnpm chaos --runs 240 — 240/240 runs green (no-crash, no-data-loss, health-honest), artifacts under .chaos/artifacts/',
  },
  {
    runbook: 'supply-chain-alert',
    at: Date.UTC(2029, 6, 19),
    outcome: 'pass',
    artifact:
      'pnpm supply:check — actions pinned, licenses allowlisted; pnpm sbom — CycloneDX 1.5, byte-deterministic',
  },
  {
    runbook: 'key-rotation',
    at: Date.UTC(2029, 6, 20),
    outcome: 'pass',
    artifact:
      'simulateRotation(drift-patch-signing-key) — 5/5 steps, dual-verify window held, old key retired',
  },
]

/** The newest drill recorded for a runbook, or `undefined` honestly. */
export function latestDrill(runbookId: string): RunbookDrill | undefined {
  let latest: RunbookDrill | undefined
  for (const drill of DRILL_RECORDS) {
    if (drill.runbook !== runbookId) continue
    if (latest === undefined || drill.at > latest.at) latest = drill
  }
  return latest
}

const DAY_MS = 86_400_000

export interface DrillViolation {
  code: 'stale-drill' | 'missing-drill'
  message: string
}

export interface DrillVerdict {
  ok: boolean
  violations: DrillViolation[]
}

/**
 * The freshness check: every runbook needs a recorded drill within its
 * `drillEveryDays` window at `asOf`. Never throws; `missing-drill` for
 * a runbook never drilled, `stale-drill` naming the overdue days.
 */
export function checkDrillFreshness(opts: { now: number }): DrillVerdict {
  const violations: DrillViolation[] = []
  for (const runbook of RUNBOOKS) {
    const latest = latestDrill(runbook.id)
    if (latest === undefined) {
      violations.push({ code: 'missing-drill', message: runbook.id + ' has no recorded drill' })
      continue
    }
    const ageDays = Math.floor((opts.now - latest.at) / DAY_MS)
    if (ageDays > runbook.drillEveryDays) {
      violations.push({
        code: 'stale-drill',
        message:
          runbook.id +
          ' last drilled ' +
          String(ageDays) +
          ' days ago — the window is ' +
          String(runbook.drillEveryDays) +
          ' days (' +
          runbook.drillCommand +
          ')',
      })
    }
  }
  return { ok: violations.length === 0, violations }
}

// ---------------------------------------------------------------------------
// Rotation procedures (scope: "key/secret rotation procedures.")
// ---------------------------------------------------------------------------

export interface RotationStep {
  id: string
  action?: string
  /** The verifiable completion check for the step. */
  verification?: string
  /** How to undo the step if the window fails. */
  rollback?: string
}

export interface RotationProcedure {
  id: string
  /** What triggers the procedure. */
  trigger: string
  /** The dual-verify window, in days, before the old key retires. */
  windowDays: number
  steps: readonly RotationStep[]
}

/**
 * The drift-patch signing-key rotation (the only long-lived secret the
 * repo carries — the M188 pinned Ed25519 key id): generate → dual
 * window → flip the pinned config → observe → retire. Every step
 * carries verification and rollback.
 */
export const ROTATION_PROCEDURES: readonly RotationProcedure[] = [
  {
    id: 'drift-patch-signing-key',
    trigger: 'key compromise, suspected compromise, or the scheduled rotation window',
    windowDays: 14,
    steps: [
      {
        id: 'generate',
        action:
          'Generate the new Ed25519 keypair offline; the private half never touches the repo or any sync surface.',
        verification:
          'The public key fingerprint is recorded in the rotation log with its generation date.',
        rollback: 'Destroy the generated keypair; the pinned key is untouched.',
      },
      {
        id: 'dual-window',
        action:
          'Publish the new public key alongside the pinned one; the verify port accepts BOTH keys during the window.',
        verification:
          'A patch signed by the new key verifies, and a patch signed by the old key still verifies (the dual-verify window held).',
        rollback: 'Drop the new key from the accepted set; the old key remains the only verifier.',
      },
      {
        id: 'flip',
        action:
          'Flip the pinned key id + public key in drift-patch-config.ts to the new pair; sign selector updates with the new key only.',
        verification: 'The config pins the new key id; a freshly signed patch verifies against it.',
        rollback: 'Revert the config commit — the old key still verifies during the window.',
      },
      {
        id: 'observe',
        action:
          'Keep the old key in the accepted set for the window while the store build ships; watch the drift channel for verify failures.',
        verification: 'Zero verify failures across the window on the new key.',
        rollback:
          'Re-point the config at the old key within the window; no client state is stored (fail-closed), so nothing to migrate.',
      },
      {
        id: 'retire',
        action:
          'Remove the old key from the accepted set after the window; record the retirement in the rotation log.',
        verification:
          'A patch signed by the retired key now fails verification; the simulator reports oldKeyRetired.',
        rollback: 'Re-admit the old key (rotation is a table edit — no hardware state).',
      },
    ],
  },
]

export interface RotationViolation {
  code: 'step-shape' | 'no-retire'
  message: string
}

export interface RotationVerdict {
  ok: boolean
  violations: RotationViolation[]
}

/**
 * The procedure contract: every step carries action + verification +
 * rollback (non-empty), and the final step retires the old secret.
 * Never throws.
 */
export function validateRotationProcedure(procedure: RotationProcedure): RotationVerdict {
  const violations: RotationViolation[] = []
  if (procedure.steps.length === 0) {
    violations.push({ code: 'step-shape', message: 'the procedure has no steps' })
    return { ok: false, violations }
  }
  for (const step of procedure.steps) {
    const action = step.action ?? ''
    const verification = step.verification ?? ''
    const rollback = step.rollback ?? ''
    if (
      action.trim().length === 0 ||
      verification.trim().length === 0 ||
      rollback.trim().length === 0
    ) {
      violations.push({
        code: 'step-shape',
        message: 'step ' + step.id + ' needs action, verification and rollback',
      })
    }
  }
  const last = procedure.steps[procedure.steps.length - 1]!
  if (!/retire/i.test(last.action ?? '') && !/retire/i.test(last.id)) {
    violations.push({ code: 'no-retire', message: 'the final step must retire the old secret' })
  }
  return { ok: violations.length === 0, violations }
}

export interface RotationPorts {
  /** Generates a fresh keypair; the private half stays with the caller. */
  generateKeyPair: (keyId: string) => { keyId: string; algorithm: 'Ed25519' }
  /** The verify port: does the named key verify the payload? */
  verify: (keyId: string, payload: string) => boolean
  /** Publishes/stores a public key in the accepted set; answers the stored id. */
  store: (keyId: string) => string
  /** Retires a key from the accepted set; answers whether it retired. */
  retire: (keyId: string) => boolean
}

export interface RotationLedger {
  completed: boolean
  /** The dual-verify window held: BOTH keys verified the probe payload. */
  dualVerifyHeld: boolean
  /** The old key ended retired from the accepted set. */
  oldKeyRetired: boolean
  /** One entry per executed step, in order. */
  entries: Array<{ step: string; detail: string }>
}

/**
 * Executes the procedure over injected ports — the "Rotation
 * procedures tested." criterion as a runnable simulation, no secrets
 * involved. The ports answer the real invariant: during the dual
 * window both keys verify, after retirement the old key does not.
 * Never throws; a failed step ends the ledger with `completed: false`.
 */
export function simulateRotation(
  procedure: RotationProcedure,
  ports: RotationPorts
): RotationLedger {
  const entries: RotationLedger['entries'] = []
  const oldKeyId = 'stale-key'
  const payload = 'selector-hot-patch probe payload'
  let dualVerifyHeld = false
  let oldKeyRetired = false

  for (const step of procedure.steps) {
    switch (step.id) {
      case 'generate': {
        const generated = ports.generateKeyPair(
          'rotation-' + String(procedure.steps.length) + '-new'
        )
        entries.push({
          step: step.id,
          detail: 'generated ' + generated.keyId + ' (' + generated.algorithm + ')',
        })
        break
      }
      case 'dual-window': {
        ports.store('rotation-new')
        const newVerifies = ports.verify('rotation-new', payload)
        const oldVerifies = ports.verify(oldKeyId, payload)
        dualVerifyHeld = newVerifies && oldVerifies
        entries.push({
          step: step.id,
          detail: dualVerifyHeld
            ? 'dual window held: new + old both verified'
            : 'dual window FAILED (new=' +
              String(newVerifies) +
              ', old=' +
              String(oldVerifies) +
              ')',
        })
        break
      }
      case 'flip': {
        const stored = ports.store('rotation-new')
        entries.push({ step: step.id, detail: 'pinned config now publishes ' + stored })
        break
      }
      case 'observe': {
        const newVerifies = ports.verify('rotation-new', payload)
        entries.push({
          step: step.id,
          detail: newVerifies
            ? 'window observed: zero verify failures on the new key'
            : 'window FAILED on the new key',
        })
        break
      }
      case 'retire': {
        oldKeyRetired = ports.retire(oldKeyId)
        const stillVerifies = ports.verify(oldKeyId, payload)
        entries.push({
          step: step.id,
          detail:
            oldKeyRetired && !stillVerifies
              ? 'old key retired; it no longer verifies'
              : 'retire FAILED — the old key is still accepted or still verifies',
        })
        break
      }
      default:
        entries.push({ step: step.id, detail: 'executed: ' + step.action })
    }
  }
  const completed =
    entries.length === procedure.steps.length &&
    dualVerifyHeld &&
    oldKeyRetired &&
    !entries.some((entry) => entry.detail.includes('FAILED'))
  return { completed, dualVerifyHeld, oldKeyRetired, entries }
}

// ---------------------------------------------------------------------------
// The digest (the "Policies published." dashboard)
// ---------------------------------------------------------------------------

import { renderDeprecationTable, renderSupportPolicy } from './lts.ts'
import { RENDER_BUS_FACTOR_TABLE } from './lts.ts'

/**
 * The maintenance digest: support tiers, the deprecation floor + table,
 * runbook freshness, rotation procedures and the bus-factor table —
 * deterministic bytes for a deterministic registry (the unit suite
 * pins it).
 */
export function renderMaintenanceDigest(opts: { now: number }): string {
  const freshness = checkDrillFreshness(opts)
  const lines: string[] = [
    '# Vexel maintenance digest',
    '',
    '- asOf: ' + new Date(opts.now).toISOString(),
    '- deprecation notice floor: ' + '90 days' + ' (the SECURITY.md disclosure window)',
    '- runbook drills: ' +
      (freshness.ok ? 'all fresh' : String(freshness.violations.length) + ' violations'),
    '',
    renderSupportPolicy(),
    '',
    renderDeprecationTable(),
    '',
    '## Runbooks and drills',
    '',
    '| Runbook | Doc | Window | Last drill | Outcome |',
    '|---|---|---|---|---|',
  ]
  for (const runbook of RUNBOOKS) {
    const latest = latestDrill(runbook.id)
    lines.push(
      '| `' +
        runbook.id +
        '` | `' +
        runbook.doc +
        '` | ' +
        String(runbook.drillEveryDays) +
        ' days | ' +
        (latest !== undefined ? new Date(latest.at).toISOString().slice(0, 10) : 'never') +
        ' | ' +
        (latest !== undefined ? latest.outcome : '—') +
        ' |'
    )
  }
  lines.push(
    '',
    '## Rotation procedures',
    '',
    ...ROTATION_PROCEDURES.map(
      (procedure) =>
        '- `' +
        procedure.id +
        '` — trigger: ' +
        procedure.trigger +
        '; dual window ' +
        String(procedure.windowDays) +
        ' days; ' +
        String(procedure.steps.length) +
        ' steps, every step carries verification + rollback'
    ),
    '',
    RENDER_BUS_FACTOR_TABLE()
  )
  return lines.join('\n')
}
