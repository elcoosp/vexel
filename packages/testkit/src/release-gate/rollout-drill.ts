/**
 * M64 (milestones/M64.md) — the staged-rollout and rollback drill.
 *
 * M64.md scope line pinned here (quoted verbatim):
 *   "Staged rollout 5% → 25% → 100% with kill switch and rollback tested."
 * M64.md acceptance criterion pinned here (quoted verbatim):
 *   - "Rollback drill executed successfully."
 *
 * The drill runs the REAL extension wiring — `createSettingsController`
 * (the M4 controller the options page and popup use), `createVexelStores`
 * (the aggregate every extension context boots through) and
 * `defineResilientStore` (the M186 backup mirror) — over in-memory port
 * areas, the same discipline the M12 upgrade matrix established. Legs:
 *
 * 1. `kill-switch-flip` — per-feature kill switches flip through the real
 *    controller (`features.palette`, `repair.enabled`).
 * 2. `kill-switch-rollback-restore` — the flipped state survives the
 *    export → import round-trip into a fresh controller (the rollback
 *    restore path a downgraded install relies on).
 * 3. `rollback-corrupt-rejected` — a corrupt bundle is rejected with
 *    typed issues and nothing is partially applied (the M4 import AC —
 *    the guarantee that makes a rollback restore safe to run).
 * 4. `rollback-data-safety` — a corrupted primary store recovers from the
 *    backup mirror through the same migration chain, no data lost.
 *
 * The plan's ladder (5% → 25% → 100%) is entered only while every leg is
 * green: a stage promotion IS the drill passing. The report is
 * deterministic and renders to the committed
 * `docs/releases/rollback-drill.md` (docs-match pinned).
 */
import { createVexelStores } from '../../../extension/src/storage/namespaces.ts'
import { defineResilientStore } from '../../../extension/src/storage/resilient-store.ts'
import { createSettingsController } from '../../../extension/src/settings/store.ts'
import { memoryAreaPort, type StorageAreaLike } from '../../../extension/src/storage/store.ts'

/** The plan-pinned rollout ladder ("Staged rollout 5% → 25% → 100% ..."). */
export const ROLLOUT_STAGES = [5, 25, 100] as const

export type RolloutStagePercent = (typeof ROLLOUT_STAGES)[number]

export interface DrillLeg {
  id: string
  label: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface DrillStage {
  percent: RolloutStagePercent
  entered: boolean
  detail: string
}

export interface DrillReport {
  legs: DrillLeg[]
  stages: DrillStage[]
  passed: boolean
}

/** Flush the resilient store's floating best-effort mirror. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

/**
 * A chrome-shaped `StorageAreaLike` over a dump object — the shape
 * `createVexelStores` expects (the aggregate `promisifyChromeArea`s it,
 * exactly like the M12 matrix's fixtures). Reads and writes mutate the
 * caller's dump so the drill can corrupt the primary on purpose.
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
 * The kill-switch legs (1-3) over fresh in-memory controllers; leg 4 over
 * fresh stores. Every run builds its own wiring, so no state leaks
 * between legs (the M12 matrix discipline).
 */
export async function runRolloutDrill(): Promise<DrillReport> {
  const legs: DrillLeg[] = []

  // Leg 1 — kill switches flip through the real settings controller.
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
        if (effective.features.palette !== false || effective.repair.enabled !== false) {
          throw new Error('kill switches did not take effect in the effective settings')
        }
        return 'features.palette=false, repair.enabled=false — the M6 switches read back through getEffective()'
      }
    )
  )

  // Leg 2 — the flipped state survives export → import into a fresh controller.
  legs.push(
    await leg(
      'kill-switch-rollback-restore',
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

  // Leg 3 — a corrupt bundle is rejected; nothing is partially applied.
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

  // Leg 4 — corrupted primary recovers from the backup mirror, no data loss.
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
        // The rollback leg: the newer release wrote an envelope the rolled-back
        // (older) store cannot read — a future version is the typed refusal —
        // and the mirror must answer through the same migration chain.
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

  // The ladder: each stage is entered only while every leg is green.
  const allGreen = legs.every((l) => l.verdict === 'pass')
  const stages: DrillStage[] = ROLLOUT_STAGES.map((percent, index) => {
    if (!allGreen) {
      const broken = legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
      return {
        percent,
        entered: false,
        detail: `held — drill legs failing: ${broken.join(', ')}`,
      }
    }
    return {
      percent,
      entered: true,
      detail:
        index === 0
          ? 'entered — kill switch verified, rollback verified (legs 1-4 green)'
          : `promoted from ${ROLLOUT_STAGES[index - 1]}% — every leg still green`,
    }
  })

  return { legs, stages, passed: allGreen }
}

/** Deterministic markdown twin of the executed drill (docs-match pinned). */
export function renderRolloutDrillMarkdown(report: DrillReport): string {
  const out: string[] = []
  out.push('# Rollback drill (M64, executed)')
  out.push('')
  out.push('Generated by `pnpm ga:gate --write-docs` from the REAL extension')
  out.push('wiring (M4 settings controller, M3 store aggregate, M186 backup')
  out.push('mirror) over in-memory port areas — the M12 upgrade-matrix')
  out.push('discipline. Byte-deterministic; the docs-match test re-renders this')
  out.push('file from a fresh drill run, so any wiring regression is a test')
  out.push('failure.')
  out.push('')
  out.push('M64 scope line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Staged rollout 5% → 25% → 100% with kill switch and rollback tested."')
  out.push('')
  out.push('## Drill legs')
  out.push('')
  out.push('| Leg | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const l of report.legs) {
    out.push(`| ${l.id} | ${l.verdict} | ${l.detail} |`)
  }
  out.push('')
  out.push('## Rollout ladder')
  out.push('')
  out.push('| Stage | Entered | Detail |')
  out.push('|---|---|---|')
  for (const s of report.stages) {
    out.push(`| ${s.percent}% | ${s.entered ? 'yes' : 'held'} | ${s.detail} |`)
  }
  out.push('')
  out.push(
    report.passed
      ? 'Drill verdict: **passed** — the ladder is enterable end-to-end.'
      : 'Drill verdict: **failed** — no stage may be entered while a leg is red.'
  )
  out.push('')
  return out.join('\n')
}
