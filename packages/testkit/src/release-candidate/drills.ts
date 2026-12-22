/**
 * M199 (milestones/M199.md) — the release-candidate drills:
 * "Rollback and kill-switch drills." / "Rollback drill completes < 30 min."
 *
 * The M64 drill (release-gate/rollout-drill.ts) rehearsed four legs over
 * the real wiring; the RC drill extends it with the legs a v4.0 rollback
 * actually needs and TIMES the run against the plan's 30-minute budget:
 *
 * 1. `kill-switch-flip` — the M6 switches flip through the real M4
 *    controller and read back through getEffective().
 * 2. `kill-switch-restore` — the flipped state survives the export →
 *    import round-trip into a fresh controller (the restore path a
 *    downgraded install relies on).
 * 3. `rollback-restore-roundtrip` — a pristine controller's settings
 *    export re-imports into a fresh controller with an empty diff.
 * 4. `rollback-corrupt-rejected` — a corrupt bundle is rejected with
 *    typed issues; nothing is partially applied.
 * 5. `rollback-data-safety` — a future-version envelope heals from the
 *    M186 backup mirror through the same migration chain, byte-identical.
 * 6. `kill-switch-emergency-stop` — the mid-rollout emergency brake: the
 *    switch flips off (the rollout holds), then back on (restored).
 *
 * The elapsed time is measured with the injected clock (Date.now by
 * default) and checked against ROLLBACK_DRILL_BUDGET_MS. The rendered
 * report carries the budget VERDICT only — the raw duration lives in the
 * CI logs, keeping the committed report byte-deterministic (the M198
 * report discipline).
 */
import { createVexelStores } from '../../../extension/src/storage/namespaces.ts'
import { defineResilientStore } from '../../../extension/src/storage/resilient-store.ts'
import { createSettingsController } from '../../../extension/src/settings/store.ts'
import { memoryAreaPort, type StorageAreaLike } from '../../../extension/src/storage/store.ts'

/** The plan-pinned budget: "Rollback drill completes < 30 min." */
export const ROLLBACK_DRILL_BUDGET_MS = 30 * 60 * 1000

export interface DrillOptions {
  /**
   * The planted-bug control: invert the kill-switch expectation so the
   * flip leg fails — a drill that cannot fail is not a drill.
   */
  readonly sabotageKillSwitch?: boolean
  /** The clock for the elapsed measurement (default Date.now). */
  readonly now?: () => number
}

export interface DrillLeg {
  readonly id: string
  readonly label: string
  readonly verdict: 'pass' | 'fail'
  readonly detail: string
}

export interface DrillReport {
  readonly legs: readonly DrillLeg[]
  /** Real measured duration of the leg run (ms). */
  readonly elapsedMs: number
  readonly budgetMs: number
  readonly withinBudget: boolean
  /** The kill-switch brake is proven armed (flip + restore + stop green). */
  readonly killSwitchArmed: boolean
  readonly passed: boolean
}

/** Flush the resilient store's floating best-effort mirror. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

/**
 * A chrome-shaped `StorageAreaLike` over a dump object (the M64 drill's
 * fixture) so the data-safety leg can corrupt the primary on purpose.
 */
function chromeLikeAreaFromDump(dump: Record<string, unknown>): StorageAreaLike {
  return {
    get(keys, cb) {
      const names = Array.isArray(keys) ? keys : keys === null ? Object.keys(dump) : [keys]
      const items: Record<string, unknown> = {}
      for (const name of names) if (name in dump) items[name] = dump[name]
      cb(items)
    },
    set(items, cb) {
      Object.assign(dump, items)
      cb?.()
    },
    remove(keys, cb) {
      for (const name of Array.isArray(keys) ? keys : [keys]) delete dump[name]
      cb?.()
    },
  }
}

/** Run one leg, converting a throw into a typed fail row (never throws). */
async function leg(id: string, label: string, body: () => Promise<string>): Promise<DrillLeg> {
  try {
    const detail = await body()
    return { id, label, verdict: 'pass', detail }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { id, label, verdict: 'fail', detail: `threw: ${message}` }
  }
}

/**
 * The timed drill over fresh in-memory controllers per leg — no state
 * leaks between legs (the M12 matrix discipline).
 */
export async function runRollbackDrill(options: DrillOptions = {}): Promise<DrillReport> {
  const clock = options.now ?? (() => Date.now())
  const startedAt = clock()
  const legs: DrillLeg[] = []

  // Leg 1 — the M6 kill switches flip through the real M4 controller.
  legs.push(
    await leg(
      'kill-switch-flip',
      'Per-feature kill switches flip through the M4 controller',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        const flipped = await controller.applyPatch({
          features: { palette: false },
          repair: { enabled: false },
        })
        if (!flipped.ok) {
          throw new Error(`applyPatch rejected: ${flipped.issues.map((i) => i.path).join(', ')}`)
        }
        const effective = await controller.getEffective()
        if (options.sabotageKillSwitch === true) {
          // The sabotage control asserts the flip did NOT stick; with the real
          // controller it always sticks, so the leg fails (the drill can fail).
          if (effective.features.palette !== true || effective.repair.enabled !== true) {
            throw new Error(
              'sabotage control: the kill switches stuck despite the sabotage expectation'
            )
          }
        } else if (effective.features.palette !== false || effective.repair.enabled !== false) {
          throw new Error('kill switches did not take effect in the effective settings')
        }
        return 'features.palette=false, repair.enabled=false read back through getEffective()'
      }
    )
  )

  // Leg 2 — the flipped state survives export → import into a fresh controller.
  legs.push(
    await leg(
      'kill-switch-restore',
      'Rolled-back install restores the kill-switch state via export → import',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        await controller.applyPatch({ features: { palette: false } })
        const bundle = await controller.exportJson()
        const restored = createSettingsController({ area: memoryAreaPort() })
        await restored.ready()
        const imported = await restored.applyImport(JSON.parse(bundle))
        if (!imported.ok) {
          throw new Error(`import rejected: ${imported.issues.map((i) => i.path).join(', ')}`)
        }
        const effective = await restored.getEffective()
        if (effective.features.palette !== false) {
          throw new Error('kill-switch state lost across the export → import round-trip')
        }
        return 'exported bundle re-imported into a fresh controller; features.palette=false restored'
      }
    )
  )

  // Leg 3 — a pristine settings export re-imports with an empty diff.
  legs.push(
    await leg(
      'rollback-restore-roundtrip',
      'Pristine settings export re-imports into a fresh controller unchanged',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        const bundle = await controller.exportJson()
        const restored = createSettingsController({ area: memoryAreaPort() })
        await restored.ready()
        const imported = await restored.applyImport(JSON.parse(bundle))
        if (!imported.ok) {
          throw new Error(`import rejected: ${imported.issues.map((i) => i.path).join(', ')}`)
        }
        if (imported.diff.length !== 0) {
          throw new Error(
            `restore changed ${imported.diff.length} leaf(s) — the rollback is not a no-op`
          )
        }
        const before = JSON.stringify(await controller.getEffective())
        const after = JSON.stringify(await restored.getEffective())
        if (before !== after) {
          throw new Error('effective settings diverge across the restore round-trip')
        }
        return 'export → import is a no-op restore (empty diff, identical effective settings)'
      }
    )
  )

  // Leg 4 — a corrupt bundle is rejected; nothing is partially applied.
  legs.push(
    await leg(
      'rollback-corrupt-rejected',
      'Corrupt restore bundle rejected, current settings untouched',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        await controller.applyPatch({ features: { palette: false } })
        const rejected = await controller.applyImport({ not: 'a vexel settings document' })
        if (rejected.ok) {
          throw new Error('a corrupt bundle was accepted')
        }
        const effective = await controller.getEffective()
        if (effective.features.palette !== false) {
          throw new Error('the rejected import partially applied and lost the flipped switch')
        }
        return `corrupt bundle rejected with ${rejected.issues.length} typed issue(s); nothing partially applied`
      }
    )
  )

  // Leg 5 — corrupted primary recovers from the M186 backup mirror.
  legs.push(
    await leg(
      'rollback-data-safety',
      'Corrupted primary store recovers from the M186 backup mirror',
      async () => {
        const dump: Record<string, unknown> = {}
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const resilient = defineResilientStore(stores.recents.recentFiles, {
          area: stores.areas.local,
        })
        const entries = [
          { name: 'app.ts', relPath: 'src/app.ts', isDir: false },
          { name: 'README.md', relPath: 'README.md', isDir: false },
        ]
        const written = await resilient.set(entries)
        if (!written.ok) {
          throw new Error(`seed write failed: ${written.code}`)
        }
        await settle()
        dump[resilient.def.key] = { __vexelStore: 1, version: 99, updatedAt: 0, data: [] }
        const healed = await resilient.get()
        if (!healed.ok) {
          throw new Error(`healed read failed: ${healed.code}`)
        }
        if (resilient.healVerdict() !== 'recovered-from-backup') {
          throw new Error(
            `heal verdict was ${resilient.healVerdict()}, expected recovered-from-backup`
          )
        }
        if (JSON.stringify(healed.value) !== JSON.stringify(entries)) {
          throw new Error('recovered entries differ from what was written — data loss')
        }
        return `recovered-from-backup: future-version envelope refused (schema-mismatch), ${entries.length} recent-file entries restored through the migration chain, byte-identical`
      }
    )
  )

  // Leg 6 — the mid-rollout emergency brake: flip off (hold), flip on (go).
  legs.push(
    await leg(
      'kill-switch-emergency-stop',
      'The emergency brake flips off mid-rollout and restores',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        const held = await controller.applyPatch({ features: { palette: false } })
        if (!held.ok) {
          throw new Error(`emergency flip rejected: ${held.issues.map((i) => i.path).join(', ')}`)
        }
        const heldEffective = await controller.getEffective()
        if (heldEffective.features.palette !== false) {
          throw new Error('the emergency stop did not hold the feature')
        }
        const resumed = await controller.applyPatch({ features: { palette: true } })
        if (!resumed.ok) {
          throw new Error(`resume rejected: ${resumed.issues.map((i) => i.path).join(', ')}`)
        }
        const resumedEffective = await controller.getEffective()
        if (resumedEffective.features.palette !== true) {
          throw new Error('the brake did not restore after the drill')
        }
        return 'features.palette held=false then restored=true through the same controller'
      }
    )
  )

  const elapsedMs = clock() - startedAt
  const withinBudget = elapsedMs < ROLLBACK_DRILL_BUDGET_MS
  const killSwitchArmed =
    legs.filter((l) => l.id.startsWith('kill-switch')).every((l) => l.verdict === 'pass') &&
    options.sabotageKillSwitch !== true
  return {
    legs,
    elapsedMs,
    budgetMs: ROLLBACK_DRILL_BUDGET_MS,
    withinBudget,
    killSwitchArmed,
    passed: legs.every((l) => l.verdict === 'pass') && withinBudget,
  }
}
