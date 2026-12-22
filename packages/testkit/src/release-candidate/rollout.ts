/**
 * M199 (milestones/M199.md) — the staged rollout simulation:
 * "Staged rollout simulation (1% → 100%)."
 *
 * M64 rehearsed the coarse ladder (5% → 25% → 100%) through the real
 * controller; M199 widens it to the plan-pinned five-stage ladder and
 * makes the two hard rules of a staged rollout explicit:
 *
 * 1. The ladder never starts without its emergency brake: an unarmed
 *    kill switch ABORTS the rollout (the drills' kill-switch legs are the
 *    evidence the brake works).
 * 2. No stage promotes while a gate is red: the soak and the drills gate
 *    every promotion, and the first stage is held with the failing gate
 *    named (never a silent hold).
 *
 * Pure decision over the gate verdicts the orchestrator measured — the
 * M64 drill carries the real wiring, this module carries the ladder math.
 */
import type { RcSoakReport } from './soak.ts'
import type { DrillReport } from './drills.ts'

/** The plan-pinned simulation ladder ("Staged rollout simulation (1% → 100%)."). */
export const ROLLOUT_SIMULATION_STAGES = [1, 5, 25, 50, 100] as const

export type RolloutSimStagePercent = (typeof ROLLOUT_SIMULATION_STAGES)[number]

export interface RolloutGateInputs {
  /** The soak report's verdict ("no crash-loop or data-loss"). */
  readonly soakPassed: boolean
  /** The rollback + kill-switch drill verdict. */
  readonly drillsPassed: boolean
  /** The drills' kill-switch legs green — the brake is proven armed. */
  readonly killSwitchArmed: boolean
}

export interface RolloutSimStage {
  readonly percent: RolloutSimStagePercent
  readonly entered: boolean
  readonly detail: string
}

export interface RolloutSimulationReport {
  readonly stages: readonly RolloutSimStage[]
  readonly abortTriggered: boolean
  readonly passed: boolean
}

/** The hold detail names the gate that stopped the ladder — never silent. */
function holdDetail(gates: RolloutGateInputs): string {
  if (!gates.killSwitchArmed) {
    return 'held — the kill switch is not armed (the drills must prove the brake before the ladder starts)'
  }
  if (!gates.soakPassed) {
    return 'held — the soak gate is red (crash-loop or data-loss detected)'
  }
  return 'held — the rollback/kill-switch drills are red'
}

/**
 * Simulate the staged rollout: every stage enters only while every gate
 * is green; an unarmed kill switch aborts before the first stage.
 */
export function runRolloutSimulation(gates: RolloutGateInputs): RolloutSimulationReport {
  const abortTriggered = !gates.killSwitchArmed
  const allGreen = gates.soakPassed && gates.drillsPassed && gates.killSwitchArmed
  const held = holdDetail(gates)
  const stages: RolloutSimStage[] = ROLLOUT_SIMULATION_STAGES.map((percent, index) => {
    if (!allGreen) {
      return { percent, entered: false, detail: held }
    }
    return {
      percent,
      entered: true,
      detail:
        index === 0
          ? 'entered — soak green, drills green, kill switch armed'
          : `promoted from ${ROLLOUT_SIMULATION_STAGES[index - 1]}% — every gate still green`,
    }
  })
  return {
    stages,
    abortTriggered,
    passed: allGreen && !abortTriggered && stages.every((s) => s.entered),
  }
}

/** Convenience for the orchestrator: the gate inputs from the real reports. */
export function gatesFromReports(soak: RcSoakReport, drills: DrillReport): RolloutGateInputs {
  return {
    soakPassed: soak.passed,
    drillsPassed: drills.passed,
    killSwitchArmed: drills.killSwitchArmed,
  }
}
