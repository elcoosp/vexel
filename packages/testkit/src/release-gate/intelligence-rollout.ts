/**
 * M140 (milestones/M140.md) — the intelligence-suite staged rollout.
 *
 * M140.md scope line pinned here (quoted verbatim):
 *   "Staged rollout."
 * M140.md acceptance criterion pinned here (quoted verbatim):
 *   - "No always-on background compute without opt-in."
 *
 * The M64 drill proved the release-train rollout legs over the settings
 * controller and the recents mirror; M140 runs the same discipline over
 * the REAL intelligence-suite wiring — the opt-in switches, the M105
 * resource governor, the on-device egress guard and the export → import
 * restore path — over in-memory port areas. Legs:
 *
 * 1. `suite-opt-in-flip` — the suite's compute switches
 *    (`ai.enabled`, `embeddings.enabled`, `features.notebook`) flip
 *    through the real controller and read back through `getEffective()`,
 *    then flip OFF again (the kill-switch path every stage keeps open).
 * 2. `governor-respects-limits` — `decideGovernor` refuses low battery
 *    and data-saver before compute starts; `shouldIdleUnload` unloads
 *    the idle engine at the shipped `ai.idleUnloadSeconds` default.
 * 3. `egress-guard` — the on-device rule, scanned live: the engine
 *    sources contain none of the network primitives the M105 guard
 *    blocks (the PRIV-04 static-scan discipline, executed by the drill).
 * 4. `suite-opt-in-restore` — the opted-in state survives the export →
 *    import round-trip into a fresh controller (the rollback restore a
 *    downgraded install relies on).
 * 5. `suite-corrupt-rejected` — a corrupt bundle is rejected with typed
 *    issues and the opt-ins are untouched.
 *
 * The plan's release-train ladder (5% → 25% → 100%, the M64-pinned
 * stages) is entered only while every leg is green. The report is
 * deterministic and renders to docs/releases/intelligence-rollout.md
 * (docs-match pinned).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AI_BATTERY_MIN_LEVEL,
  AI_EGRESS_BLOCKED_PATTERNS,
  decideGovernor,
  shouldIdleUnload,
} from '../../../extension/src/features/ai-capability.ts'
import { DEFAULT_SETTINGS } from '../../../extension/src/settings/schema.ts'
import { createSettingsController } from '../../../extension/src/settings/store.ts'
import { memoryAreaPort } from '../../../extension/src/storage/store.ts'

/** The release-train ladder (M64-pinned: 5% → 25% → 100%). */
export const INTELLIGENCE_ROLLOUT_STAGES = [5, 25, 100] as const

export interface RolloutLeg {
  id: string
  label: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface DrillStage {
  percent: (typeof INTELLIGENCE_ROLLOUT_STAGES)[number]
  entered: boolean
  detail: string
}

export interface IntelligenceRolloutReport {
  legs: RolloutLeg[]
  stages: DrillStage[]
  passed: boolean
}

export interface RolloutPorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realRolloutPorts(root: string): RolloutPorts {
  return {
    readFile(p: string): string | null {
      try {
        return readFileSync(path.join(root, p), 'utf8')
      } catch {
        return null
      }
    },
  }
}

const DEFAULT_PORTS_ROOT = path.resolve(import.meta.dirname, '../../../..')

/** Run one leg, converting a throw into a typed fail row (never throws). */
async function leg(id: string, label: string, body: () => Promise<string>): Promise<RolloutLeg> {
  try {
    const detail = await body()
    return { id, label, verdict: 'pass', detail }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { id, label, verdict: 'fail', detail: `threw: ${message}` }
  }
}

export async function runIntelligenceRollout(
  ports: RolloutPorts = realRolloutPorts(DEFAULT_PORTS_ROOT)
): Promise<IntelligenceRolloutReport> {
  const legs: RolloutLeg[] = []

  // Leg 1 — the suite's compute switches flip through the real controller.
  legs.push(
    await leg('suite-opt-in-flip', 'The suite opt-ins flip through the M4 controller', async () => {
      const controller = createSettingsController({ area: memoryAreaPort() })
      await controller.ready()
      const enabled = await controller.applyPatch({
        ai: { enabled: true },
        embeddings: { enabled: true },
        features: { notebook: true },
      })
      if (!enabled.ok) {
        throw new Error(`applyPatch rejected: ${enabled.issues.map((i) => i.path).join(', ')}`)
      }
      const effective = await controller.getEffective()
      if (
        effective.ai.enabled !== true ||
        effective.embeddings.enabled !== true ||
        effective.features.notebook !== true
      ) {
        throw new Error('the suite opt-ins did not take effect in the effective settings')
      }
      const disabled = await controller.applyPatch({ ai: { enabled: false } })
      if (!disabled.ok) {
        throw new Error('the kill-switch flip back to OFF was rejected')
      }
      const off = await controller.getEffective()
      if (off.ai.enabled !== false || off.embeddings.enabled !== true) {
        throw new Error('the partial kill switch did not leave embeddings opted in')
      }
      return 'ai.enabled=true, embeddings.enabled=true, features.notebook=true read back through getEffective(); ai.enabled=false alone flips back (per-feature kill switch), embeddings stay opted in'
    })
  )

  // Leg 2 — the governor refuses constrained devices before compute starts.
  legs.push(
    await leg(
      'governor-respects-limits',
      'The M105 governor refuses low battery and data-saver',
      async () => {
        const batteryLow = decideGovernor({
          battery: { level: AI_BATTERY_MIN_LEVEL - 0.05, charging: false },
          saveData: false,
        })
        if (batteryLow.ok || batteryLow.reason !== 'battery-low') {
          throw new Error('a low battery device was allowed to start compute')
        }
        const dataSaver = decideGovernor({ battery: null, saveData: true })
        if (dataSaver.ok || dataSaver.reason !== 'data-saver') {
          throw new Error('a data-saver device was allowed to start compute')
        }
        const idleMs = DEFAULT_SETTINGS.ai.idleUnloadSeconds * 1000
        if (!shouldIdleUnload({ lastUsedAt: 0, now: idleMs, idleUnloadMs: idleMs, busy: false })) {
          throw new Error('the idle engine was not unloaded at the shipped default')
        }
        if (
          shouldIdleUnload({ lastUsedAt: 0, now: idleMs * 10, idleUnloadMs: idleMs, busy: true })
        ) {
          throw new Error('a busy engine was unloaded mid-run')
        }
        return `battery-low and data-saver refused; the engine unloads after ${DEFAULT_SETTINGS.ai.idleUnloadSeconds} s idle and never mid-run — no always-on background compute`
      }
    )
  )

  // Leg 3 — the on-device rule, scanned live over the engine sources.
  legs.push(
    await leg(
      'egress-guard',
      'The engine sources contain no blocked network primitive',
      async () => {
        const files = [
          'packages/extension/src/features/ai-engine.ts',
          'packages/extension/src/features/ai-engine-worker.ts',
        ]
        const leaks: string[] = []
        for (const file of files) {
          const source = ports.readFile(file)
          if (source === null) {
            throw new Error(`${file} missing from the committed tree`)
          }
          for (const primitive of AI_EGRESS_BLOCKED_PATTERNS) {
            if (source.includes(primitive)) leaks.push(`${file}: ${primitive}`)
          }
        }
        if (leaks.length > 0) {
          throw new Error(`on-device rule regressed: ${leaks.join(', ')}`)
        }
        return `${files.length} engine sources scanned against ${AI_EGRESS_BLOCKED_PATTERNS.length} blocked primitives — zero cloud dependency (the PRIV-04 discipline, executed)`
      }
    )
  )

  // Leg 4 — the opted-in state survives the export → import restore.
  legs.push(
    await leg(
      'suite-opt-in-restore',
      'The opted-in state survives export → import into a fresh controller',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        await controller.applyPatch({ ai: { enabled: true }, embeddings: { enabled: true } })
        const bundle = await controller.exportJson()
        const restored = createSettingsController({ area: memoryAreaPort() })
        await restored.ready()
        const imported = await restored.applyImport(JSON.parse(bundle))
        if (!imported.ok) {
          throw new Error(`import rejected: ${imported.issues.map((i) => i.path).join(', ')}`)
        }
        const effective = await restored.getEffective()
        if (effective.ai.enabled !== true || effective.embeddings.enabled !== true) {
          throw new Error('the suite opt-ins were lost across the export → import round-trip')
        }
        return 'exported bundle re-imported into a fresh controller; ai.enabled=true and embeddings.enabled=true restored'
      }
    )
  )

  // Leg 5 — a corrupt bundle is rejected; the opt-ins are untouched.
  legs.push(
    await leg(
      'suite-corrupt-rejected',
      'A corrupt restore bundle is rejected, opt-ins untouched',
      async () => {
        const controller = createSettingsController({ area: memoryAreaPort() })
        await controller.ready()
        await controller.applyPatch({ ai: { enabled: true } })
        const rejected = await controller.applyImport({ not: 'a vexel settings document' })
        if (rejected.ok) {
          throw new Error('a corrupt bundle was accepted')
        }
        const effective = await controller.getEffective()
        if (effective.ai.enabled !== true) {
          throw new Error('the rejected import partially applied and lost the opt-in')
        }
        return `corrupt bundle rejected with ${rejected.issues.length} typed issue(s); ai.enabled=true untouched`
      }
    )
  )

  // The ladder: each stage is entered only while every leg is green.
  const allGreen = legs.every((l) => l.verdict === 'pass')
  const stages: DrillStage[] = INTELLIGENCE_ROLLOUT_STAGES.map((percent, index) => {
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
          ? 'entered — opt-ins, governor, egress guard and rollback verified (legs 1-5 green)'
          : `promoted from ${INTELLIGENCE_ROLLOUT_STAGES[index - 1]}% — every leg still green`,
    }
  })

  return { legs, stages, passed: allGreen }
}

/** Deterministic markdown twin of the executed drill (docs-match pinned). */
export function renderIntelligenceRolloutMarkdown(report: IntelligenceRolloutReport): string {
  const out: string[] = []
  out.push('# Intelligence-suite rollout drill (M140, executed)')
  out.push('')
  out.push('Generated by `pnpm intel:gate --write-docs` from the REAL suite')
  out.push('wiring (M4 settings controller, M105 governor and egress guard,')
  out.push('the export → import restore path) over in-memory port areas — the')
  out.push('M64 drill discipline. Byte-deterministic; the docs-match test')
  out.push('re-renders this file from a fresh drill run, so any wiring')
  out.push('regression is a test failure.')
  out.push('')
  out.push('M140 scope line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Staged rollout."')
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
